"use server";

import { createHash, randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext, type UserContext } from "@/lib/db/user-context";
import { archiveInteraction, archivePendingMessages, findCrmTarget } from "@/lib/mail/archive";
import {
  mailAttachmentKey,
  putMailAttachment,
  readMailAttachment,
} from "@/lib/mail/attachments";
import { normalizeMailText, sanitizeMailHtml, sanitizeRichMailHtml } from "@/lib/mail/sanitize";
import { recordSyncFailure, syncAccountMailboxes } from "@/lib/mail/sync-store";
import { notifyMailChange, notifyMailChangeForMessages } from "@/lib/mail/events";
import {
  acquireAccountLease,
  clearSyncRequested,
  mailLeaseTtlSeconds,
  markSyncBackoff,
  markSyncRequested,
  releaseAccountLease,
  syncBackoffMinutes,
} from "@/lib/mail/sync-lease";
import { loadMailSecret, loadSendAccount, sendMailCore } from "@/lib/mail/send";
import type { MailBackfillTaskItem, MailMessageDetail } from "@/lib/mail/types";
import { errorMessage, log } from "@/lib/logger";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";
import { decryptSecret } from "@/lib/settings/crypto";
import { assertContractFileKey, assertQuoteFileKey } from "@/lib/storage/layout";
import { deleteObject, getObject } from "@/lib/storage/local";

type ActionResult = { ok: true; message: string } | { ok: false; message: string };

const MAX_RECIPIENTS = 50;
const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 40 * 1024 * 1024;
const MAX_BODY_LENGTH = 200_000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOMAIN_PATTERN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
/** 公共邮箱域名不做历史补拉，避免把无关邮件灌入客户时间线 */
const PUBLIC_MAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "ymail.com",
  "icloud.com",
  "me.com",
  "aol.com",
  "gmx.com",
  "yandex.com",
  "protonmail.com",
  "proton.me",
  "qq.com",
  "foxmail.com",
  "163.com",
  "126.com",
  "yeah.net",
  "sina.com",
  "sina.cn",
  "sohu.com",
  "aliyun.com",
]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 单次同步每个邮箱处理的邮件数 */
const SYNC_BATCH_SIZE = 30;

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function refresh(): void {
  revalidatePath("/crm/mail");
  revalidatePath("/crm/mail/settings");
}

function parseRecipients(raw: string, field: string): string[] {
  const items = raw
    .split(/[;,\s]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  if (items.length > MAX_RECIPIENTS) {
    throw new Error(`${field}最多 ${MAX_RECIPIENTS} 个地址`);
  }
  for (const item of items) {
    if (item.length > 320 || !EMAIL_PATTERN.test(item)) {
      throw new Error(`${field}包含无效邮箱：${item}`);
    }
  }
  return [...new Set(items)];
}

function sanitizeSubject(raw: string): string {
  return raw.replace(/[\r\n]+/g, " ").trim().slice(0, 500);
}

/** 黑名单规则只接受「完整邮箱」或「域名」；域名前带 @ 也归一化为纯域名 */
function normalizeBlockPattern(raw: string): string {
  const value = raw.trim().toLowerCase();
  if (!value) {
    throw new Error("请填写要拉黑的邮箱或域名");
  }
  if (value.startsWith("@")) {
    const domain = value.slice(1);
    if (!DOMAIN_PATTERN.test(domain)) {
      throw new Error("域名格式不正确");
    }
    return domain;
  }
  if (value.includes("@")) {
    if (value.length > 320 || !EMAIL_PATTERN.test(value)) {
      throw new Error("邮箱格式不正确");
    }
    return value;
  }
  if (!DOMAIN_PATTERN.test(value)) {
    throw new Error("请填写完整邮箱或域名，例如 spam@example.com 或 example.com");
  }
  return value;
}

/** 黑名单联动的正文匹配阈值：过短正文（问候语、签名）不参与批量移动 */
const BLOCK_CONTENT_MATCH_MIN_CHARS = 80;

/** 正文比对前做 NFKC 与空白/换行归一化，避免排版差异导致漏匹配 */
function normalizeBodyForBlockMatch(raw: string | null): string {
  if (!raw) {
    return "";
  }
  return raw.normalize("NFKC").replace(/\s+/g, " ").trim();
}

function normalizeSenderAddress(raw: string | null): string {
  return (raw ?? "").trim().toLowerCase();
}

/** 从落库的原始头里读取指定头行；头行由收信同步按白名单保存 */
function readHeaderLine(rawHeaders: unknown, name: string): string {
  if (!Array.isArray(rawHeaders)) {
    return "";
  }
  const prefix = `${name.toLowerCase()}:`;
  for (const line of rawHeaders) {
    if (typeof line !== "string") {
      continue;
    }
    const normalized = line.trim();
    if (normalized.toLowerCase().startsWith(prefix)) {
      return normalized.slice(prefix.length).trim();
    }
  }
  return "";
}

/** 提取 From 头里的发件人显示名；没有显示名时返回空串，仅按邮箱匹配 */
function senderDisplayName(rawHeaders: unknown): string {
  const from = readHeaderLine(rawHeaders, "from");
  if (!from) {
    return "";
  }
  const match = /^(.*?)<[^>]*>\s*$/.exec(from);
  const name = (match?.[1] ?? "").trim().replace(/^"(.*)"$/, "$1").trim();
  return name.normalize("NFKC").replace(/\s+/g, " ").toLowerCase();
}

interface PreparedAttachment {
  filename: string;
  mime: string;
  bytes: Uint8Array;
  sha256: string;
  /** 复用草稿/定时邮件已落盘的存储 key，避免重复写文件 */
  storageKey?: string;
  sizeBytes?: number;
}

async function readAttachments(formData: FormData): Promise<PreparedAttachment[]> {
  const values = formData.getAll("attachments");
  const files = values.filter((value): value is File => typeof File !== "undefined" && value instanceof File);
  if (files.length > MAX_ATTACHMENTS) {
    throw new Error(`附件最多 ${MAX_ATTACHMENTS} 个`);
  }

  const prepared: PreparedAttachment[] = [];
  let total = 0;
  for (const file of files) {
    if (file.size <= 0) {
      continue;
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      throw new Error(`附件「${file.name}」超过单文件 25MB 限制`);
    }
    total += file.size;
    if (total > MAX_TOTAL_ATTACHMENT_BYTES) {
      throw new Error("附件总大小超过 40MB 限制");
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    prepared.push({
      filename: file.name.replace(/[\\/]/g, "_").slice(0, 200) || "attachment",
      mime: file.type || "application/octet-stream",
      bytes,
      sha256,
    });
  }
  return prepared;
}

/** 报价单已落盘导出的附件引用（前端只回传 storageKey / 名称，字节由服务端按归属读取） */
interface QuoteAttachmentRef {
  name: string;
  mime: string;
  sizeBytes: number;
  storageKey: string;
}

/** 解析前端回传的已落盘附件引用；label 只用于错误提示（报价单 / 合同） */
function parseStoredAttachments(raw: unknown, label: string): QuoteAttachmentRef[] {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`${label}附件参数格式不正确`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`${label}附件参数格式不正确`);
  }
  const items: QuoteAttachmentRef[] = [];
  for (const entry of parsed.slice(0, MAX_ATTACHMENTS)) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const source = entry as Record<string, unknown>;
    const storageKey = typeof source.storageKey === "string" ? source.storageKey.trim() : "";
    const name = typeof source.name === "string" ? source.name.trim() : "";
    if (!storageKey || !name) {
      continue;
    }
    items.push({
      name: name.slice(0, 200),
      storageKey,
      mime: typeof source.mime === "string" ? source.mime : "application/pdf",
      sizeBytes: Number(source.sizeBytes ?? 0) || 0,
    });
  }
  return items;
}

/** 草稿附件引用：只用于标识“保留哪些已保存附件”，真实元数据以数据库为准 */
interface DraftAttachmentRef {
  name: string;
  mime: string;
  sizeBytes: number;
  storageKey: string;
}

/**
 * 解析草稿附件保留列表。
 * - 未提供（null）：老版本客户端，保留草稿现有附件；
 * - 提供了空数组：用户把附件全部移除，保存时要删除；
 * - 提供了列表：只保留列表内的 storage_key。
 */
function parseDraftAttachments(raw: unknown): DraftAttachmentRef[] | null {
  if (typeof raw !== "string") {
    return null;
  }
  const value = raw.trim();
  if (!value) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("草稿附件参数格式不正确");
  }
  if (!Array.isArray(parsed)) {
    throw new Error("草稿附件参数格式不正确");
  }
  const items: DraftAttachmentRef[] = [];
  for (const entry of parsed.slice(0, MAX_ATTACHMENTS)) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const source = entry as Record<string, unknown>;
    const storageKey = typeof source.storageKey === "string" ? source.storageKey.trim() : "";
    const name = typeof source.name === "string" ? source.name.trim() : "";
    if (!storageKey || !name) {
      continue;
    }
    items.push({
      name: name.slice(0, 200),
      storageKey,
      mime: typeof source.mime === "string" ? source.mime : "application/octet-stream",
      sizeBytes: Number(source.sizeBytes ?? 0) || 0,
    });
  }
  return items;
}

/** 草稿附件目录：uploads/mail/<accountId>/<draftId>/，只允许在该目录下读写 */
function draftAttachmentPrefix(accountId: string, draftId: string): string {
  return `uploads/mail/${accountId}/${draftId}/`;
}

/** 发信：事务外 SMTP，成功后落邮件、附件元数据、联系记录与审计 */
export async function sendMail(formData: FormData): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(formData.get("accountId"));
    if (!accountId) {
      throw new Error("请选择发件邮箱");
    }
    const to = parseRecipients(text(formData.get("to")), "收件人");
    if (to.length === 0) {
      throw new Error("请填写收件人");
    }
    const cc = parseRecipients(text(formData.get("cc")), "抄送");
    const bcc = parseRecipients(text(formData.get("bcc")), "密送");
    const subject = sanitizeSubject(text(formData.get("subject")));
    if (!subject) {
      throw new Error("请填写主题");
    }
    const rawBody = typeof formData.get("body") === "string" ? String(formData.get("body")) : "";
    if (!rawBody.trim()) {
      throw new Error("请填写正文");
    }
    if (rawBody.length > MAX_BODY_LENGTH) {
      throw new Error("正文过长");
    }
    const body = rawBody.replace(/\r\n/g, "\n");
    // 富文本正文（群发页）：服务端白名单清洗后再发信与留档，避免注入
    const rawBodyHtml = typeof formData.get("bodyHtml") === "string" ? String(formData.get("bodyHtml")) : "";
    if (rawBodyHtml.length > MAX_BODY_LENGTH) {
      throw new Error("正文过长");
    }
    const bodyHtml = rawBodyHtml.trim() ? sanitizeRichMailHtml(rawBodyHtml).trim() : "";
    // 回复地址：留空时客户端默认用发件邮箱
    const replyTo = text(formData.get("replyTo"));
    if (replyTo && (replyTo.length > 320 || !EMAIL_PATTERN.test(replyTo))) {
      throw new Error("回复地址格式不正确");
    }
    const crmAccountId = text(formData.get("crmAccountId"));
    const crmContactId = text(formData.get("crmContactId"));
    const rawDraftId = text(formData.get("draftId"));
    const draftId = rawDraftId && UUID_PATTERN.test(rawDraftId) ? rawDraftId : "";
    const rawThreadKey = text(formData.get("threadKey"));
    const threadKey = rawThreadKey ? rawThreadKey.slice(0, 400) : null;
    // 送达回执为可选项：请求头能否生效取决于对方服务器是否支持 DSN
    const dsnRequested = text(formData.get("dsnRequested")) === "1";
    const mdnRequested = text(formData.get("mdnRequested")) === "1";
    // 定时发信：合法时落 outbox，由后台 runner 到点发送；缺省则立即发送
    const rawScheduled = text(formData.get("scheduledAt"));
    let scheduledAt: string | null = null;
    if (rawScheduled) {
      const when = new Date(rawScheduled);
      if (Number.isNaN(when.getTime())) {
        throw new Error("定时发送时间格式不正确");
      }
      const now = Date.now();
      if (when.getTime() < now + 60_000) {
        throw new Error("定时发送时间需晚于当前时间至少 1 分钟");
      }
      if (when.getTime() > now + 30 * 24 * 3600 * 1000) {
        throw new Error("定时发送时间不能超过 30 天");
      }
      scheduledAt = when.toISOString();
    }
    // 写邮件时插入过带图片的签名，才把这张图内嵌进正文
    const rawSignatureId = text(formData.get("signatureId"));
    const signatureId = rawSignatureId && UUID_PATTERN.test(rawSignatureId) ? rawSignatureId : "";
    const rawForwardId = text(formData.get("forwardMessageId"));
    const forwardMessageId = rawForwardId && UUID_PATTERN.test(rawForwardId) ? rawForwardId : "";
    const attachments = await readAttachments(formData);

    // 草稿附件：以数据库记录为准，只保留前端仍未移除的附件；发送成功后由 sendMailCore 重新挂到已发送邮件
    if (draftId) {
      const draftKeep = parseDraftAttachments(formData.get("draftAttachments"));
      const keepKeys = draftKeep ? new Set(draftKeep.map((item) => item.storageKey)) : null;
      const prefix = draftAttachmentPrefix(accountId, draftId);
      const rows = await withUserContext(context, async (client) => {
        const result = await client.query<{
          filename: string;
          mime: string | null;
          storage_key: string;
          size_bytes: string | number;
          sha256: string | null;
        }>(
          `select filename, mime, storage_key, size_bytes, sha256
             from mail_attachments
            where message_id = $1 and tenant_id = $2
            order by created_at`,
          [draftId, context.tenantId],
        );
        return result.rows;
      });
      let draftTotal = attachments.reduce((sum, item) => sum + item.bytes.byteLength, 0);
      for (const row of rows) {
        if (attachments.length >= MAX_ATTACHMENTS) {
          break;
        }
        if (!row.storage_key.startsWith(prefix)) {
          continue;
        }
        if (keepKeys && !keepKeys.has(row.storage_key)) {
          continue;
        }
        const size = Number(row.size_bytes ?? 0);
        if (size > MAX_ATTACHMENT_BYTES || draftTotal + size > MAX_TOTAL_ATTACHMENT_BYTES) {
          throw new Error("附件总大小超过 40MB 限制，请减少或压缩附件");
        }
        try {
          const object = await readMailAttachment(row.storage_key);
          attachments.push({
            filename: row.filename,
            mime: row.mime || object.contentType || "application/octet-stream",
            bytes: object.body,
            sha256: row.sha256 || createHash("sha256").update(object.body).digest("hex"),
            storageKey: row.storage_key,
            sizeBytes: object.body.byteLength,
          });
          draftTotal += object.body.byteLength;
        } catch {
          throw new Error(`草稿附件「${row.filename}」已被清理，请重新上传`);
        }
      }
    }

    // 转发：把原邮件附件读成字节，重新落盘到新邮件，避免与原邮件共用存储 key
    if (forwardMessageId) {
      const forwarded = await withUserContext(context, async (client) => {
        const { rows } = await client.query<{
          filename: string;
          mime: string | null;
          storage_key: string;
          size_bytes: string | number;
          sha256: string | null;
        }>(
          `select filename, mime, storage_key, size_bytes, sha256
             from mail_attachments
            where message_id = $1 and tenant_id = $2
            order by created_at`,
          [forwardMessageId, context.tenantId],
        );
        return rows;
      });
      let totalBytes = attachments.reduce((sum, item) => sum + item.bytes.byteLength, 0);
      for (const row of forwarded) {
        if (attachments.length >= MAX_ATTACHMENTS) {
          break;
        }
        const size = Number(row.size_bytes ?? 0);
        if (size > MAX_ATTACHMENT_BYTES || totalBytes + size > MAX_TOTAL_ATTACHMENT_BYTES) {
          continue;
        }
        try {
          const object = await readMailAttachment(row.storage_key);
          attachments.push({
            filename: row.filename,
            mime: row.mime || object.contentType || "application/octet-stream",
            bytes: object.body,
            sha256: row.sha256 || createHash("sha256").update(object.body).digest("hex"),
          });
          totalBytes += object.body.byteLength;
        } catch {
          // 单个附件读取失败时跳过，不阻塞发送
        }
      }
    }

    // 报价来源：前端可能绕过页面伪造，服务端只要带有 quoteId 就必须复核审批状态
    const rawQuoteId = text(formData.get("quoteId"));
    const quoteId = rawQuoteId && UUID_PATTERN.test(rawQuoteId) ? rawQuoteId : "";
    const quoteAttachments = quoteId ? parseStoredAttachments(formData.get("quoteAttachments"), "报价单") : [];
    if (quoteId) {
      await withUserContext(context, async (client) => {
        const { rows } = await client.query<{
          department_id: string;
          sales_user_id: string | null;
          approval_status: string | null;
        }>(
          `select department_id, sales_user_id, approval_status
             from quotes
            where id = $1 and tenant_id = $2`,
          [quoteId, context.tenantId],
        );
        const quote = rows[0];
        if (!quote) {
          throw new Error("报价单不存在或你无权发送");
        }
        await requireContextPermission(client, context, "trade:quote_read", {
          kind: "quote",
          id: quoteId,
          departmentId: quote.department_id,
          ownerUserId: quote.sales_user_id,
        });
        // 未审批不得对外发送；L1 例外（与报价页、发送接口口径一致）
        if (quote.approval_status !== "approved" && context.accessLevel !== "L1") {
          throw new Error("该报价单尚未审批通过，不能发送报价邮件（L1 除外）");
        }
      });
    }
    if (quoteId && quoteAttachments.length > 0) {
      const seenNames = new Set(attachments.map((item) => item.filename));
      const seenKeys = new Set<string>();
      for (const ref of quoteAttachments) {
        if (attachments.length >= MAX_ATTACHMENTS) {
          break;
        }
        if (seenKeys.has(ref.storageKey) || seenNames.has(ref.name)) {
          continue;
        }
        seenKeys.add(ref.storageKey);
        let object: { body: Uint8Array; contentType: string };
        try {
          const key = assertQuoteFileKey(ref.storageKey, context.tenantId, quoteId, "exports");
          object = await getObject(key);
        } catch {
          throw new Error("报价单附件不存在或已被清理，请从报价页面重新发起发送");
        }
        const totalBytes =
          attachments.reduce((sum, item) => sum + item.bytes.byteLength, 0) + object.body.byteLength;
        if (object.body.byteLength > MAX_ATTACHMENT_BYTES || totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
          throw new Error("报价单 PDF 附件超过大小限制，请压缩后再发送");
        }
        const filename = ref.name.replace(/[\\/]/g, "_").slice(0, 200) || "Quotation.pdf";
        attachments.push({
          filename,
          mime: ref.mime || object.contentType || "application/pdf",
          bytes: object.body,
          sha256: createHash("sha256").update(object.body).digest("hex"),
        });
        seenNames.add(filename);
      }
    }

    // 合同来源：与报价单同样口径，服务端复核状态与附件归属，防止前端伪造
    const rawContractId = text(formData.get("contractId"));
    const contractId = rawContractId && UUID_PATTERN.test(rawContractId) ? rawContractId : "";
    const contractAttachments = contractId
      ? parseStoredAttachments(formData.get("contractAttachments"), "合同")
      : [];
    const CONTRACT_SENDABLE = new Set(["approved", "approved_group", "signed", "shipping", "completed"]);
    if (contractId) {
      await withUserContext(context, async (client) => {
        const { rows } = await client.query<{
          department_id: string;
          sales_user_id: string | null;
          status: string;
        }>(
          `select department_id, sales_user_id, status
             from contracts
            where id = $1 and tenant_id = $2`,
          [contractId, context.tenantId],
        );
        const contract = rows[0];
        if (!contract) {
          throw new Error("合同不存在或你无权发送");
        }
        await requireContextPermission(client, context, "trade:contract_read", {
          kind: "contract",
          id: contractId,
          departmentId: contract.department_id,
          ownerUserId: contract.sales_user_id,
        });
        // 未审批不得对外发送；L1 例外（与合同页、发送入口口径一致）
        if (!CONTRACT_SENDABLE.has(contract.status) && context.accessLevel !== "L1") {
          throw new Error("该合同尚未审批通过，不能发送合同邮件（L1 除外）");
        }
      });
    }
    if (contractId && contractAttachments.length > 0) {
      const seenNames = new Set(attachments.map((item) => item.filename));
      const seenKeys = new Set<string>();
      for (const ref of contractAttachments) {
        if (attachments.length >= MAX_ATTACHMENTS) {
          break;
        }
        if (seenKeys.has(ref.storageKey) || seenNames.has(ref.name)) {
          continue;
        }
        seenKeys.add(ref.storageKey);
        let object: { body: Uint8Array; contentType: string };
        try {
          const key = assertContractFileKey(ref.storageKey, context.tenantId, contractId);
          object = await getObject(key);
        } catch {
          throw new Error("合同附件不存在或已被清理，请从合同页面重新发起发送");
        }
        const totalBytes =
          attachments.reduce((sum, item) => sum + item.bytes.byteLength, 0) + object.body.byteLength;
        if (object.body.byteLength > MAX_ATTACHMENT_BYTES || totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
          throw new Error("合同附件超过大小限制，请压缩后再发送");
        }
        const filename = ref.name.replace(/[\\/]/g, "_").slice(0, 200) || "Contract.pdf";
        attachments.push({
          filename,
          mime: ref.mime || object.contentType || "application/pdf",
          bytes: object.body,
          sha256: createHash("sha256").update(object.body).digest("hex"),
        });
        seenNames.add(filename);
      }
    }

    const loaded = await withUserContext(context, async (client) => {
      const account = await loadSendAccount(client, context, accountId);
      const secret = await loadMailSecret(client, accountId);
      let draft: { id: string; account_id: string } | null = null;
      if (draftId) {
        const { rows } = await client.query<{ id: string; account_id: string }>(
          `select id, account_id
             from mail_messages
            where id = $1 and tenant_id = $2 and folder in ('draft', 'outbox')`,
          [draftId, context.tenantId],
        );
        draft = rows[0] ?? null;
      }
      const signature = signatureId
        ? await client.query<{
            image_storage_key: string | null;
            image_mime: string | null;
            image_name: string | null;
            image_url: string | null;
          }>(
            `select image_storage_key, image_mime, image_name, image_url
               from mail_signatures
              where id = $1 and tenant_id = $2 and user_id = $3`,
            [signatureId, context.tenantId, context.userId],
          )
        : {
            rows: [] as {
              image_storage_key: string | null;
              image_mime: string | null;
              image_name: string | null;
              image_url: string | null;
            }[],
          };
      return { account, secret, draft, signature: signature.rows[0] ?? null };
    });

    // 定时发信：附件先落盘，邮件落 outbox（到点由后台 runner 复用同一行发送）
    if (scheduledAt) {
      const outboxId = loaded.draft?.id ?? randomUUID();
      const storedKeys: { key: string; item: PreparedAttachment }[] = [];
      try {
        for (const item of attachments) {
          const key = mailAttachmentKey({
            accountId,
            messageId: outboxId,
            filename: item.filename,
            sha256: item.sha256,
          });
          await putMailAttachment(key, item.bytes);
          storedKeys.push({ key, item });
        }
        const outboxAttachments = storedKeys.map(({ key, item }) => ({
          filename: item.filename,
          mime: item.mime,
          sha256: item.sha256,
          sizeBytes: item.bytes.byteLength,
          storageKey: key,
        }));

        await withUserContext(context, async (client) => {
          if (loaded.draft) {
            const updated = await client.query(
              `update mail_messages
                  set account_id = $1, from_addr = $2, to_addrs = $3::text[], cc_addrs = $4::text[],
                      bcc_addrs = $5::text[], subject = $6, body_text = $7, body_html = $8,
                      direction = 'out', folder = 'outbox', is_read = true, thread_key = $9,
                      dsn_requested = $10, mdn_requested = $11, scheduled_at = $12::timestamptz,
                      created_by = $13, signature_id = $14, outbox_attachments = $15::jsonb,
                      crm_account_id = $18, crm_contact_id = $19,
                      outbox_attempts = 0, outbox_error = null
                where id = $16 and tenant_id = $17 and folder in ('draft', 'outbox')`,
              [
                accountId,
                loaded.account.email,
                to,
                cc,
                bcc,
                subject,
                body,
                bodyHtml || null,
                threadKey,
                dsnRequested,
                mdnRequested,
                scheduledAt,
                context.userId,
                signatureId || null,
                JSON.stringify(outboxAttachments),
                outboxId,
                context.tenantId,
                crmAccountId || null,
                crmContactId || null,
              ],
            );
            if ((updated.rowCount ?? 0) === 0) {
              throw new Error("草稿状态已变化，请刷新后重新设置定时发信");
            }
          } else {
            await client.query(
              `insert into mail_messages
                 (id, tenant_id, account_id, message_id, thread_key, direction, folder, from_addr,
                  to_addrs, cc_addrs, bcc_addrs, subject, body_text, body_html, is_read,
                  has_attachments, dsn_requested, mdn_requested, scheduled_at, created_by,
                  signature_id, outbox_attachments, crm_account_id, crm_contact_id)
               values ($1, $2, $3, $4, $5, 'out', 'outbox', $6, $7::text[], $8::text[], $9::text[],
                       $10, $11, $12, true, $13, $14, $15, $16::timestamptz, $17, $18, $19::jsonb,
                       $20, $21)`,
              [
                outboxId,
                context.tenantId,
                accountId,
                `outbox-${outboxId}@local`,
                threadKey,
                loaded.account.email,
                to,
                cc,
                bcc,
                subject,
                body,
                bodyHtml || null,
                outboxAttachments.length > 0,
                dsnRequested,
                mdnRequested,
                scheduledAt,
                context.userId,
                signatureId || null,
                JSON.stringify(outboxAttachments),
                crmAccountId || null,
                crmContactId || null,
              ],
            );
          }

          // 计划阶段的附件以 outbox_attachments 为准：清掉草稿阶段挂的行，发送时由 sendMailCore 重建
          await client.query(
            "delete from mail_attachments where message_id = $1 and tenant_id = $2",
            [outboxId, context.tenantId],
          );

          await auditInTx(client, context, {
            actorUserId: context.userId,
            departmentId: loaded.account.department_id,
            action: "mail.scheduled",
            targetType: "mail_message",
            targetId: outboxId,
            payload: {
              accountEmail: loaded.account.email,
              subject,
              to: to.length,
              attachments: outboxAttachments.length,
              scheduledAt,
            },
          });
        });
      } catch (error) {
        for (const stored of storedKeys) {
          await deleteObject(stored.key).catch(() => undefined);
        }
        throw error;
      }

      refresh();
      return {
        ok: true,
        message: `已加入定时发信，将于 ${new Date(scheduledAt).toLocaleString("zh-CN")} 由后台发送`,
      };
    }

    const result = await sendMailCore({
      context,
      account: loaded.account,
      secret: loaded.secret,
      to,
      cc,
      bcc,
      subject,
      body,
      bodyHtml,
      replyTo,
      signature: loaded.signature,
      signatureId,
      attachments: attachments.map((item) => ({
        filename: item.filename,
        mime: item.mime,
        sha256: item.sha256,
        bytes: item.bytes,
        storageKey: item.storageKey,
        sizeBytes: item.sizeBytes ?? item.bytes.byteLength,
      })),
      dsnRequested,
      mdnRequested,
      threadKey,
      draft: loaded.draft,
      crmAccountId,
      crmContactId,
    });

    refresh();
    return { ok: true, message: result.message };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 保存草稿结果：返回草稿 ID 与保存后的附件，便于前端继续编辑时直接回显 */
export interface SaveDraftResult {
  ok: boolean;
  message: string;
  draftId: string;
  attachments: { name: string; mime: string; sizeBytes: number; storageKey: string }[];
  updated: boolean;
}

/**
 * 保存草稿：不经过 SMTP，只落本地草稿；带 draftId 时原地更新。
 * 附件随草稿一起保存：新文件落盘并写入 mail_attachments，已移除的附件同步删除。
 */
export async function saveMailDraft(formData: FormData): Promise<SaveDraftResult> {
  const storedKeys: string[] = [];
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(formData.get("accountId"));
    if (!accountId) {
      throw new Error("请选择发件邮箱");
    }
    const to = parseRecipients(text(formData.get("to")), "收件人");
    const cc = parseRecipients(text(formData.get("cc")), "抄送");
    const bcc = parseRecipients(text(formData.get("bcc")), "密送");
    const subject = sanitizeSubject(text(formData.get("subject")));
    const rawBody = typeof formData.get("body") === "string" ? String(formData.get("body")) : "";
    if (rawBody.length > MAX_BODY_LENGTH) {
      throw new Error("正文过长");
    }
    const body = rawBody.replace(/\r\n/g, "\n");
    // 草稿同样保留富文本正文，打开后仍能还原排版
    const rawDraftHtml = typeof formData.get("bodyHtml") === "string" ? String(formData.get("bodyHtml")) : "";
    const bodyHtml = rawDraftHtml.trim() ? sanitizeRichMailHtml(rawDraftHtml).trim() : "";
    const rawDraftId = text(formData.get("draftId"));
    const draftId = rawDraftId && UUID_PATTERN.test(rawDraftId) ? rawDraftId : "";
    const rawThreadKey = text(formData.get("threadKey"));
    const threadKey = rawThreadKey ? rawThreadKey.slice(0, 400) : null;
    const dsnRequested = text(formData.get("dsnRequested")) === "1";
    const mdnRequested = text(formData.get("mdnRequested")) === "1";
    // 本次新选的附件文件；已保存附件通过 draftAttachments 保留列表回传
    const preparedAttachments = await readAttachments(formData);
    const draftKeep = parseDraftAttachments(formData.get("draftAttachments"));

    let updated = false;
    let savedId = draftId;
    let savedAttachments: SaveDraftResult["attachments"] = [];
    const removedKeys: string[] = [];

    await withUserContext(context, async (client) => {
      const account = await loadSendAccount(client, context, accountId);

      if (draftId) {
        const result = await client.query(
          `update mail_messages
              set account_id = $1, from_addr = $2, to_addrs = $3::text[], cc_addrs = $4::text[],
                  bcc_addrs = $5::text[], subject = $6, body_text = $7, folder = 'draft', is_read = true,
                  thread_key = $10, dsn_requested = $11, mdn_requested = $12, body_html = $13
            where id = $8 and tenant_id = $9 and folder in ('draft', 'outbox')`,
          [accountId, account.email, to, cc, bcc, subject, body, draftId, context.tenantId, threadKey, dsnRequested, mdnRequested, bodyHtml || null],
        );
        updated = (result.rowCount ?? 0) > 0;
      }

      if (!updated) {
        savedId = randomUUID();
        await client.query(
          `insert into mail_messages
             (id, tenant_id, account_id, message_id, thread_key, direction, folder, from_addr,
              to_addrs, cc_addrs, bcc_addrs, subject, body_text, body_html, is_read, has_attachments,
              dsn_requested, mdn_requested)
           values ($1, $2, $3, $4, $5, 'out', 'draft', $6, $7::text[], $8::text[], $9::text[],
                   $10, $11, $14, true, false, $12, $13)`,
          [
            savedId,
            context.tenantId,
            accountId,
            `draft-${savedId}@local`,
            threadKey,
            account.email,
            to,
            cc,
            bcc,
            subject,
            body,
            dsnRequested,
            mdnRequested,
            bodyHtml || null,
          ],
        );
      }

      // 现有草稿附件：按保留列表清理，未列出的（或不在本草稿目录的）一律删除
      const existing = await client.query<{
        id: string;
        filename: string;
        mime: string | null;
        storage_key: string;
        size_bytes: string | number;
      }>(
        `select id, filename, mime, storage_key, size_bytes
           from mail_attachments
          where message_id = $1 and tenant_id = $2
          order by created_at`,
        [savedId, context.tenantId],
      );
      const prefix = draftAttachmentPrefix(accountId, savedId);
      const keepKeys = draftKeep === null ? null : new Set(draftKeep.map((item) => item.storageKey));
      for (const row of existing.rows) {
        const keep = row.storage_key.startsWith(prefix) && (keepKeys === null || keepKeys.has(row.storage_key));
        if (keep) {
          savedAttachments.push({
            name: row.filename,
            mime: row.mime ?? "application/octet-stream",
            sizeBytes: Number(row.size_bytes ?? 0) || 0,
            storageKey: row.storage_key,
          });
          continue;
        }
        removedKeys.push(row.storage_key);
        await client.query(
          "delete from mail_attachments where id = $1 and tenant_id = $2",
          [row.id, context.tenantId],
        );
      }

      let totalBytes = savedAttachments.reduce((sum, item) => sum + item.sizeBytes, 0);
      for (const item of preparedAttachments) {
        if (savedAttachments.length >= MAX_ATTACHMENTS) {
          throw new Error(`附件最多 ${MAX_ATTACHMENTS} 个`);
        }
        if (totalBytes + item.bytes.byteLength > MAX_TOTAL_ATTACHMENT_BYTES) {
          throw new Error("附件总大小超过 40MB 限制");
        }
        const key = mailAttachmentKey({
          accountId,
          messageId: savedId,
          filename: item.filename,
          sha256: item.sha256,
        });
        await putMailAttachment(key, item.bytes);
        storedKeys.push(key);
        await client.query(
          `insert into mail_attachments
             (tenant_id, message_id, filename, storage_key, mime, size_bytes, sha256)
           values ($1, $2, $3, $4, $5, $6, $7)`,
          [
            context.tenantId,
            savedId,
            item.filename,
            key,
            item.mime,
            item.bytes.byteLength,
            item.sha256,
          ],
        );
        savedAttachments.push({
          name: item.filename,
          mime: item.mime,
          sizeBytes: item.bytes.byteLength,
          storageKey: key,
        });
        totalBytes += item.bytes.byteLength;
      }

      await client.query(
        "update mail_messages set has_attachments = $1 where id = $2 and tenant_id = $3",
        [savedAttachments.length > 0, savedId, context.tenantId],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: account.department_id,
        action: "mail.draft_saved",
        targetType: "mail_message",
        targetId: savedId,
        payload: { accountEmail: account.email, subject, updated, attachments: savedAttachments.length },
      });
    });

    // 被移除的附件在提交后清理文件，避免占用存储
    for (const key of removedKeys) {
      await deleteObject(key).catch(() => undefined);
    }

    refresh();
    return {
      ok: true,
      message: updated ? "草稿已更新" : "草稿已保存",
      draftId: savedId,
      attachments: savedAttachments,
      updated,
    };
  } catch (error) {
    // 事务失败时清掉本次已落盘的文件，避免残留
    for (const key of storedKeys) {
      await deleteObject(key).catch(() => undefined);
    }
    return {
      ok: false,
      message: toPermissionMessage(error),
      draftId: "",
      attachments: [],
      updated: false,
    };
  }
}

/** 批量标记已读/未读：走 SECURITY DEFINER，被只读共享的人也可操作 */
export async function setMailRead(input: {
  ids: string[];
  read: boolean;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const ids = Array.isArray(input.ids) ? input.ids.filter(Boolean).slice(0, 200) : [];
    if (ids.length === 0) {
      throw new Error("请选择邮件");
    }

    let affected = 0;
    await withUserContext(context, async (client) => {
      const { rows } = await client.query<{ affected: number }>(
        "select app.mail_messages_set_read($1::uuid[], $2) as affected",
        [ids, Boolean(input.read)],
      );
      affected = rows[0]?.affected ?? 0;
      if (affected > 0) {
        // 让其它标签页/窗口同步未读状态（只带账号与类型）
        await notifyMailChangeForMessages(client, context.tenantId, ids, "read");
      }
    });

    refresh();
    return affected > 0
      ? { ok: true, message: input.read ? `已标记 ${affected} 封为已读` : `已标记 ${affected} 封为未读` }
      : { ok: false, message: "没有可更新的邮件（可能无权限）" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

const MOVABLE_FOLDERS = new Set(["inbox", "sent", "draft", "trash"]);

/** 批量移动/删除：删除统一进垃圾箱，恢复移回收件箱 */
export async function moveMailMessages(input: {
  ids: string[];
  folder: "inbox" | "sent" | "draft" | "trash";
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const ids = Array.isArray(input.ids) ? input.ids.filter(Boolean).slice(0, 100) : [];
    if (ids.length === 0) {
      throw new Error("请选择邮件");
    }
    if (!MOVABLE_FOLDERS.has(input.folder)) {
      throw new Error("目标文件夹不正确");
    }

    let affected = 0;
    await withUserContext(context, async (client) => {
      const updated = await client.query(
        `update mail_messages
            set folder = $1
          where id = any ($2::uuid[])
            and tenant_id = $3
            and ($1 in ('inbox', 'trash') or direction = 'out')
            and app.can_manage_mail_account(account_id)`,
        [input.folder, ids, context.tenantId],
      );
      affected = updated.rowCount ?? 0;
      if (affected > 0) {
        await notifyMailChangeForMessages(client, context.tenantId, ids, "move");
        await auditInTx(client, context, {
          actorUserId: context.userId,
          departmentId: context.activeDepartmentId,
          action: "mail.moved",
          targetType: "mail_message",
          payload: { count: affected, folder: input.folder },
        });
      }
    });

    refresh();
    return affected > 0
      ? { ok: true, message: `已移动 ${affected} 封邮件` }
      : { ok: false, message: "没有可移动的邮件（可能无权限）" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 彻底删除：只允许删除垃圾箱中的邮件，且必须是邮箱管理者；附件文件在事务外清理 */
export async function deleteMailMessages(input: { ids: string[] }): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const ids = Array.isArray(input.ids) ? input.ids.filter(Boolean).slice(0, 50) : [];
    if (ids.length === 0) {
      throw new Error("请选择要删除的邮件");
    }

    let deleted = 0;
    let storageKeys: string[] = [];

    await withUserContext(context, async (client) => {
      // 与删除策略同口径：只看垃圾箱且本人可管理的邮件所属附件
      const attachments = await client.query<{ storage_key: string }>(
        `select at.storage_key
           from mail_attachments at
           join mail_messages m on m.id = at.message_id
          where m.id = any ($1::uuid[])
            and m.tenant_id = $2
            and m.folder = 'trash'
            and app.can_manage_mail_account(m.account_id)`,
        [ids, context.tenantId],
      );

      // 删除后邮件已不存在，先记下所属邮箱用于广播变更事件
      const deletedAccounts = await client.query<{ account_id: string }>(
        `select distinct account_id
           from mail_messages
          where id = any ($1::uuid[])
            and tenant_id = $2
            and folder = 'trash'`,
        [ids, context.tenantId],
      );

      const removed = await client.query(
        `delete from mail_messages
          where id = any ($1::uuid[])
            and tenant_id = $2
            and folder = 'trash'`,
        [ids, context.tenantId],
      );
      deleted = removed.rowCount ?? 0;
      if (deleted > 0) {
        for (const row of deletedAccounts.rows) {
          await notifyMailChange(client, {
            tenantId: context.tenantId,
            accountId: row.account_id,
            kind: "delete",
            inserted: deleted,
          });
        }
        // 群发批次附件按批次共享 storage_key，删单封邮件不能删文件；
        // 批次文件由任务长期持有，重试与复核都要用。
        storageKeys = attachments.rows
          .map((row) => row.storage_key)
          .filter((key) => !key.startsWith("uploads/mail/campaign/"));
        await auditInTx(client, context, {
          actorUserId: context.userId,
          departmentId: context.activeDepartmentId,
          action: "mail.deleted",
          targetType: "mail_message",
          payload: { count: deleted, attachmentCount: storageKeys.length },
        });
      }
    });

    // 数据库删除已提交，文件清理失败只留下孤儿文件，不回滚
    for (const key of storageKeys) {
      try {
        await deleteObject(key);
      } catch {
        // 文件缺失或清理失败不阻塞结果
      }
    }

    refresh();
    return deleted > 0
      ? { ok: true, message: `已彻底删除 ${deleted} 封邮件` }
      : { ok: false, message: "只能彻底删除垃圾箱中的邮件（或你无权删除）" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 新增黑名单规则：完整邮箱或域名；命中在收信同步时生效 */
export async function addMailBlocklist(input: {
  pattern: string;
  note?: string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const pattern = normalizeBlockPattern(text(input.pattern));
    const note = text(input.note).slice(0, 200) || null;
    const departmentId = context.activeDepartmentId;
    if (!departmentId) {
      throw new Error("当前账号没有有效任用，无法维护黑名单");
    }

    let inserted = false;
    await withUserContext(context, async (client) => {
      // 黑名单是全租户生效的配置，按 mail:suppression_manage 显式守卫
      await requireContextPermission(client, context, "mail:suppression_manage", {
        kind: "department",
        id: departmentId,
        departmentId,
      });
      const result = await client.query<{ id: string }>(
        `insert into mail_blocklist (tenant_id, department_id, pattern, note, created_by)
         values ($1, $2, $3, $4, $5)
         on conflict (tenant_id, (lower(pattern))) do nothing
         returning id`,
        [context.tenantId, departmentId, pattern, note, context.userId],
      );
      inserted = (result.rowCount ?? 0) > 0;
      if (inserted) {
        await auditInTx(client, context, {
          actorUserId: context.userId,
          departmentId,
          action: "mail.blocklist_added",
          targetType: "mail_blocklist",
          payload: { pattern },
        });
      }
    });

    if (!inserted) {
      return { ok: false, message: "该邮箱或域名已在黑名单中" };
    }
    refresh();
    return { ok: true, message: `已拉黑 ${pattern}，之后同步的来信会直接进入垃圾箱` };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 移除黑名单规则 */
export async function removeMailBlocklist(input: { id: string }): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(input.id);
    if (!id || !UUID_PATTERN.test(id)) {
      throw new Error("黑名单参数不正确");
    }

    let removed = 0;
    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "mail:suppression_manage", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });
      const result = await client.query<{ pattern: string }>(
        "delete from mail_blocklist where id = $1 and tenant_id = $2 returning pattern",
        [id, context.tenantId],
      );
      removed = result.rowCount ?? 0;
      if (removed > 0) {
        await auditInTx(client, context, {
          actorUserId: context.userId,
          departmentId: context.activeDepartmentId,
          action: "mail.blocklist_removed",
          targetType: "mail_blocklist",
          payload: { pattern: result.rows[0]?.pattern ?? "" },
        });
      }
    });

    refresh();
    return removed > 0
      ? { ok: true, message: "已移出黑名单" }
      : { ok: false, message: "黑名单规则不存在或你无权修改" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/**
 * 详情页「加入黑名单」：加入黑名单，并只在当前邮箱的收件箱内检索同类邮件：
 * 发件人姓名相同、发件人邮箱相同（忽略大小写/首尾空格）、或正文归一化后相同。
 * 明确避开垃圾箱、已发送、草稿等目录，避免误移动。
 */
export async function blockMailSender(input: {
  address: string;
  messageId?: string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const address = normalizeBlockPattern(text(input.address));
    if (!address.includes("@")) {
      throw new Error("请填写完整发件邮箱");
    }
    const messageId = text(input.messageId);
    const departmentId = context.activeDepartmentId;
    if (!departmentId) {
      throw new Error("当前账号没有有效任用，无法维护黑名单");
    }

    let inserted = false;
    let matchedCount = 0;
    let movedCount = 0;
    let permissionLimited = false;
    let triggerMissing = false;

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "mail:suppression_manage", {
        kind: "department",
        id: departmentId,
        departmentId,
      });

      let accountId: string | null = null;
      let senderName = "";
      let normalizedBody = "";
      let contentMatchEnabled = false;
      const normalizedAddress = normalizeSenderAddress(address);

      if (messageId && UUID_PATTERN.test(messageId)) {
        const trigger = await client.query<{
          account_id: string;
          from_addr: string | null;
          body_text: string | null;
          raw_headers: unknown;
        }>(
          `select account_id, from_addr, body_text, raw_headers
             from mail_messages
            where id = $1 and tenant_id = $2`,
          [messageId, context.tenantId],
        );
        const row = trigger.rows[0];
        if (!row) {
          triggerMissing = true;
        } else {
          accountId = row.account_id;
          senderName = senderDisplayName(row.raw_headers);
          normalizedBody = normalizeBodyForBlockMatch(row.body_text);
          contentMatchEnabled = normalizedBody.length >= BLOCK_CONTENT_MATCH_MIN_CHARS;
        }
      }

      let canMove = false;
      if (accountId) {
        const manage = await client.query<{ allowed: boolean }>(
          "select app.can_manage_mail_account($1) as allowed",
          [accountId],
        );
        canMove = Boolean(manage.rows[0]?.allowed);

        const ids: string[] = [];
        let cursor: string | null = null;
        // 分页扫描当前邮箱收件箱，避免大邮箱一次性把全部正文读进内存
        while (true) {
          const pageRows: Array<{
            id: string;
            from_addr: string | null;
            body_text: string | null;
            raw_headers: unknown;
          }> = (
            await client.query<{
              id: string;
              from_addr: string | null;
              body_text: string | null;
              raw_headers: unknown;
            }>(
              `select id, from_addr, body_text, raw_headers
                 from mail_messages
                where tenant_id = $1
                  and account_id = $2
                  and direction = 'in'
                  and folder = 'inbox'
                  and ($3::uuid is null or id > $3::uuid)
                order by id
                limit 1000`,
              [context.tenantId, accountId, cursor],
            )
          ).rows;

          for (const row of pageRows) {
            const addressMatch = normalizeSenderAddress(row.from_addr) === normalizedAddress;
            const nameMatch = Boolean(senderName) && senderDisplayName(row.raw_headers) === senderName;
            const contentMatch =
              contentMatchEnabled && normalizeBodyForBlockMatch(row.body_text) === normalizedBody;
            // 当前邮件本身也纳入移动范围；其余只在收件箱内按三类条件匹配
            if (row.id === messageId || addressMatch || nameMatch || contentMatch) {
              ids.push(row.id);
            }
          }

          if (pageRows.length < 1000) {
            break;
          }
          cursor = pageRows[pageRows.length - 1]?.id ?? null;
        }
        matchedCount = ids.length;

        if (!canMove) {
          permissionLimited = matchedCount > 0;
        } else if (ids.length > 0) {
          const updated = await client.query(
            `update mail_messages
                set folder = 'trash', is_read = true
              where tenant_id = $1
                and account_id = $2
                and direction = 'in'
                and folder = 'inbox'
                and id = any($3::uuid[])`,
            [context.tenantId, accountId, ids],
          );
          movedCount = updated.rowCount ?? 0;
        }
      }

      const result = await client.query<{ id: string }>(
        `insert into mail_blocklist (tenant_id, department_id, pattern, note, created_by)
         values ($1, $2, $3, $4, $5)
         on conflict (tenant_id, (lower(pattern))) do nothing
         returning id`,
        [context.tenantId, departmentId, address, "从邮件详情拉黑", context.userId],
      );
      inserted = (result.rowCount ?? 0) > 0;

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: "mail.blocklist_added",
        targetType: "mail_blocklist",
        payload: {
          pattern: address,
          messageId: messageId || null,
          inserted,
          matched: matchedCount,
          moved: movedCount,
          permissionLimited,
        },
      });
    });

    refresh();
    const prefix = inserted ? `已将 ${address} 加入黑名单` : `${address} 已在黑名单中`;
    if (permissionLimited) {
      return {
        ok: true,
        message: `${prefix}；当前账号无权移动该邮箱的邮件，未移动相关邮件`,
      };
    }
    if (triggerMissing) {
      return { ok: true, message: `${prefix}；未找到当前邮件，未移动相关邮件` };
    }
    if (movedCount > 0) {
      return { ok: true, message: `${prefix}；已将 ${movedCount} 封相关邮件移入垃圾箱` };
    }
    if (matchedCount > 0) {
      return {
        ok: true,
        message: `${prefix}；相关邮件未能移动（可能已被移动或状态已变化）`,
      };
    }
    return { ok: true, message: `${prefix}；没有需要移动的相关邮件` };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 打开邮件详情并标记已读；正文在服务端完成 XSS 清洗 */
export async function openMailMessage(input: { id: string; markRead?: boolean }): Promise<
  { ok: true; message: string; detail: MailMessageDetail } | { ok: false; message: string }
> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(input.id);
    if (!id) {
      throw new Error("缺少邮件");
    }

    const detail = await withUserContext(context, async (client) => {
      const { rows } = await client.query<{
        id: string;
        account_id: string;
        account_email: string;
        folder: string;
        direction: "in" | "out";
        from_addr: string | null;
        to_addrs: string[];
        cc_addrs: string[];
        bcc_addrs: string[];
        subject: string | null;
        body_html: string | null;
        body_text: string | null;
        sent_at: Date | null;
        received_at: Date | null;
        is_read: boolean;
        message_id: string;
        thread_key: string | null;
        crm_account_id: string | null;
        crm_contact_id: string | null;
        claimed_at: Date | null;
        crm_account_name: string | null;
        crm_account_code: string | null;
        crm_contact_name: string | null;
        dsn_requested: boolean;
        dsn_status: string | null;
        mdn_requested: boolean;
        mdn_status: string | null;
      }>(
        `select m.id, m.account_id, a.email as account_email, m.folder, m.direction,
                m.from_addr, m.to_addrs, m.cc_addrs, m.bcc_addrs, m.subject,
                m.body_html, m.body_text, m.sent_at, m.received_at, m.is_read,
                m.message_id, m.thread_key,
                m.crm_account_id, m.crm_contact_id, m.claimed_at,
                m.dsn_requested, m.dsn_status,
                m.mdn_requested, m.mdn_status,
                ca.name as crm_account_name, ca.code as crm_account_code,
                cc.name as crm_contact_name
           from mail_messages m
           join mail_accounts a on a.id = m.account_id
           left join crm_accounts ca on ca.id = m.crm_account_id
           left join crm_contacts cc on cc.id = m.crm_contact_id
          where m.id = $1 and m.tenant_id = $2`,
        [id, context.tenantId],
      );
      const row = rows[0];
      if (!row) {
        throw new Error("邮件不存在或你无权查看");
      }

      if (row.folder === "inbox" && !row.is_read && input.markRead !== false) {
        const marked = await client.query<{ affected: number }>(
          "select app.mail_messages_set_read($1::uuid[], true) as affected",
          [[id]],
        );
        if ((marked.rows[0]?.affected ?? 0) > 0) {
          row.is_read = true;
        }
      }

      const attachments = await client.query<{
        id: string;
        filename: string;
        mime: string | null;
        size_bytes: string | number;
      }>(
        `select id, filename, mime, size_bytes
           from mail_attachments
          where message_id = $1 and tenant_id = $2
          order by created_at`,
        [id, context.tenantId],
      );

      const threadIdentity = row.thread_key?.trim() || row.message_id;
      const thread = await client.query<{
        id: string;
        from_addr: string | null;
        subject: string | null;
        direction: "in" | "out";
        is_read: boolean;
        date: Date | null;
      }>(
        `select m.id, m.from_addr, m.subject, m.direction, m.is_read,
                coalesce(m.received_at, m.sent_at, m.created_at) as date
           from mail_messages m
          where m.tenant_id = $1
            and m.account_id = $2
            and coalesce(m.thread_key, m.message_id) = $3
            and m.id <> $4
            and m.folder <> 'trash'
          order by coalesce(m.received_at, m.sent_at, m.created_at) asc
          limit 20`,
        [context.tenantId, row.account_id, threadIdentity, id],
      );

      return {
        id: row.id,
        accountId: row.account_id,
        accountEmail: row.account_email,
        folder: row.folder,
        direction: row.direction,
        fromAddr: row.from_addr ?? "",
        toAddrs: row.to_addrs ?? [],
        ccAddrs: row.cc_addrs ?? [],
        bccAddrs: row.bcc_addrs ?? [],
        subject: row.subject ?? "(无主题)",
        sentAt: row.sent_at ? row.sent_at.toISOString() : null,
        receivedAt: row.received_at ? row.received_at.toISOString() : null,
        isRead: row.is_read,
        bodyHtml: sanitizeMailHtml(row.body_html ?? ""),
        bodyText: normalizeMailText(row.body_text ?? ""),
        attachments: attachments.rows.map((item) => ({
          id: item.id,
          filename: item.filename,
          mime: item.mime ?? "application/octet-stream",
          sizeBytes: Number(item.size_bytes ?? 0),
        })),
        threadKey: threadIdentity,
        thread: thread.rows.map((item) => ({
          id: item.id,
          fromAddr: item.from_addr ?? "",
          subject: item.subject ?? "(无主题)",
          direction: item.direction,
          date: item.date ? item.date.toISOString() : null,
          isRead: Boolean(item.is_read),
        })),
        crmAccountId: row.crm_account_id,
        crmAccountName: row.crm_account_name?.trim() || "",
        crmAccountCode: row.crm_account_code ?? "",
        crmContactId: row.crm_contact_id,
        crmContactName: row.crm_contact_name?.trim() || "",
        claimedAt: row.claimed_at ? row.claimed_at.toISOString() : null,
        dsnRequested: Boolean(row.dsn_requested),
        dsnStatus:
          row.dsn_status === "delivered" || row.dsn_status === "failed" || row.dsn_status === "delayed"
            ? row.dsn_status
            : null,
        mdnRequested: Boolean(row.mdn_requested),
        mdnStatus: row.mdn_status === "read" ? "read" : null,
      } satisfies MailMessageDetail;
    });

    return { ok: true, message: "ok", detail };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 认领来信：关联 CRM 客户/联系人并归档到联系记录 */
export async function claimMailMessage(input: {
  messageId: string;
  crmAccountId: string;
  crmContactId?: string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const messageId = text(input.messageId);
    const crmAccountId = text(input.crmAccountId);
    const crmContactId = text(input.crmContactId);
    if (!messageId || !crmAccountId) {
      throw new Error("请选择要认领的客户");
    }

    let archived = false;

    await withUserContext(context, async (client) => {
      const message = await client.query<{
        id: string;
        account_id: string;
        folder: string;
        from_addr: string | null;
        subject: string | null;
        body_text: string | null;
        received_at: Date | null;
        sent_at: Date | null;
      }>(
        `select id, account_id, folder, from_addr, subject, body_text, received_at, sent_at
           from mail_messages
          where id = $1 and tenant_id = $2`,
        [messageId, context.tenantId],
      );
      const row = message.rows[0];
      if (!row) {
        throw new Error("邮件不存在或你无权查看");
      }

      const canManageMail = await client.query<{ allowed: boolean }>(
        "select app.can_manage_mail_account($1) as allowed",
        [row.account_id],
      );
      if (!canManageMail.rows[0]?.allowed) {
        throw new Error("只有邮箱管理者可以认领该邮件");
      }

      const account = await client.query<{
        id: string;
        name: string;
        department_id: string;
        owner_user_id: string | null;
      }>(
        `select id, name, department_id, owner_user_id
           from crm_accounts
          where id = $1 and archived_at is null`,
        [crmAccountId],
      );
      const target = account.rows[0];
      if (!target) {
        throw new Error("客户不存在或你无权访问");
      }

      await requireContextPermission(client, context, "crm:write", {
        kind: "crm_account",
        id: target.id,
        departmentId: target.department_id,
        ownerUserId: target.owner_user_id,
      });

      if (crmContactId) {
        const contact = await client.query<{ id: string }>(
          "select id from crm_contacts where id = $1 and account_id = $2",
          [crmContactId, crmAccountId],
        );
        if (!contact.rows[0]) {
          throw new Error("联系人不存在或不属于该客户");
        }
      }

      await client.query(
        `update mail_messages
            set crm_account_id = $1, crm_contact_id = $2, claimed_at = now(), claimed_by = $3
          where id = $4 and tenant_id = $5`,
        [crmAccountId, crmContactId || null, context.userId, messageId, context.tenantId],
      );

      archived = await archiveInteraction(client, context, {
        messageId,
        crmAccountId,
        crmContactId: crmContactId || null,
        direction: row.folder === "sent" ? "out" : "in",
        subject: row.subject ?? "(无主题)",
        content: row.body_text ?? "",
        occurredAt: (row.received_at ?? row.sent_at ?? new Date()).toISOString(),
      });

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: target.department_id,
        action: "mail.claimed",
        targetType: "mail_message",
        targetId: messageId,
        payload: {
          crmAccountId,
          crmAccountName: target.name,
          crmContactId: crmContactId || null,
          fromAddr: row.from_addr,
          archived,
        },
      });
    });

    refresh();
    return {
      ok: true,
      message: archived ? "已认领并归档到客户联系记录" : "已认领，但联系记录归档失败",
    };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/**
 * 撤销归并：删除邮件归档时写入的联系记录，并解除邮件的客户关联。
 * 仅邮箱管理者可操作，同时校验目标客户的写权限，避免越权删除他人的联系记录。
 */
export async function undoMailArchive(input: { messageId: string }): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const messageId = text(input.messageId);
    if (!messageId || !UUID_PATTERN.test(messageId)) {
      throw new Error("邮件参数不正确");
    }

    await withUserContext(context, async (client) => {
      const message = await client.query<{
        account_id: string;
        department_id: string;
        crm_account_id: string | null;
        crm_contact_id: string | null;
        subject: string | null;
        from_addr: string | null;
      }>(
        `select m.account_id, a.department_id, m.crm_account_id, m.crm_contact_id,
                m.subject, m.from_addr
           from mail_messages m
           join mail_accounts a on a.id = m.account_id
          where m.id = $1 and m.tenant_id = $2`,
        [messageId, context.tenantId],
      );
      const row = message.rows[0];
      if (!row) {
        throw new Error("邮件不存在或你无权查看");
      }
      if (!row.crm_account_id) {
        throw new Error("该邮件尚未归档到客户");
      }

      const canManageMail = await client.query<{ allowed: boolean }>(
        "select app.can_manage_mail_account($1) as allowed",
        [row.account_id],
      );
      if (!canManageMail.rows[0]?.allowed) {
        throw new Error("只有邮箱管理者可以撤销该邮件的归档");
      }

      const target = await client.query<{
        id: string;
        name: string | null;
        department_id: string;
        owner_user_id: string | null;
      }>(
        "select id, name, department_id, owner_user_id from crm_accounts where id = $1",
        [row.crm_account_id],
      );
      const crmAccount = target.rows[0];
      if (!crmAccount) {
        throw new Error("原归档客户不存在，无法撤销");
      }
      await requireContextPermission(client, context, "crm:write", {
        kind: "crm_account",
        id: crmAccount.id,
        departmentId: crmAccount.department_id,
        ownerUserId: crmAccount.owner_user_id,
      });

      await client.query(
        "delete from crm_interactions where tenant_id = $1 and mail_message_id = $2",
        [context.tenantId, messageId],
      );
      await client.query(
        `update mail_messages
            set crm_account_id = null, crm_contact_id = null, claimed_at = null, claimed_by = null
          where id = $1 and tenant_id = $2`,
        [messageId, context.tenantId],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: row.department_id,
        action: "mail.claim_reverted",
        targetType: "mail_message",
        targetId: messageId,
        payload: {
          crmAccountId: row.crm_account_id,
          crmAccountName: crmAccount.name,
          crmContactId: row.crm_contact_id,
          fromAddr: row.from_addr,
          subject: row.subject,
        },
      });
    });

    refresh();
    return { ok: true, message: "已撤销归档，邮件恢复为待认领" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

export interface MailContactOption {
  id: string;
  name: string;
  email: string;
  jobTitle: string;
  isPrimary: boolean;
}

/** 认领邮件时按客户列出联系人；发件人邮箱命中的联系人由前端自动预选 */
export async function listCrmContacts(input: {
  crmAccountId: string;
}): Promise<{ ok: true; contacts: MailContactOption[] } | { ok: false; message: string }> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const crmAccountId = text(input.crmAccountId);
    if (!crmAccountId || !UUID_PATTERN.test(crmAccountId)) {
      throw new Error("客户参数不正确");
    }

    const contacts = await withUserContext(context, async (client) => {
      const { rows } = await client.query<{
        id: string;
        name: string;
        email: string | null;
        job_title: string | null;
        is_primary: boolean;
      }>(
        `select id, name, email, job_title, is_primary
           from crm_contacts
          where tenant_id = $1 and account_id = $2
          order by is_primary desc, created_at`,
        [context.tenantId, crmAccountId],
      );
      return rows;
    });

    return {
      ok: true,
      contacts: contacts.map((row) => ({
        id: row.id,
        name: row.name,
        email: row.email ?? "",
        jobTitle: row.job_title ?? "",
        isPrimary: Boolean(row.is_primary),
      })),
    };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

interface SyncAccountRow {
  id: string;
  department_id: string;
  email: string;
  imap_host: string;
  imap_port: number;
  username: string;
  initial_window_days: number;
  sync_cursor: string | null;
  sent_sync_cursor: string | null;
  secret_enc: string | null;
}

export type MailSyncActionResult =
  | { ok: true; message: string; inserted: number; hasMore: boolean }
  | {
      ok: false;
      message: string;
      /** busy：租约被占用；unavailable：参数/权限；failed：同步执行失败 */
      code: "busy" | "unavailable" | "failed";
      retryAfterSeconds?: number;
    };

export interface RequestMailSyncResult {
  ok: boolean;
  message: string;
  /** 实际登记成功的邮箱数 */
  requested: number;
  /** 因节流未重复登记的邮箱数 */
  throttled: number;
  failed: number;
}

/**
 * 登记后台收信请求：页面打开与「全部邮箱」按钮使用。
 *
 * - 只写 `sync_requested_at` 并立即返回，不在请求内发起 IMAP；
 * - 按账号 30 秒节流（MAIL_REQUEST_THROTTLE_SECONDS）；
 * - `trigger=foreground` 受 MAIL_FOREGROUND_REQUEST 开关控制，可单独关闭页面打开触发。
 */
export async function requestMailSync(input?: {
  accountId?: string;
  trigger?: "foreground" | "manual";
}): Promise<RequestMailSyncResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const trigger = input?.trigger === "foreground" ? "foreground" : "manual";
    if (trigger === "foreground" && process.env.MAIL_FOREGROUND_REQUEST === "0") {
      return { ok: true, message: "", requested: 0, throttled: 0, failed: 0 };
    }

    const requested = text(input?.accountId);
    if (requested && !UUID_PATTERN.test(requested)) {
      throw new Error("邮箱参数不正确");
    }

    const accounts = await withUserContext(context, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `select a.id
           from mail_accounts a
          where a.tenant_id = $1
            and a.status = 'active'
            and app.can_manage_mail_account(a.id)
            and ($2::uuid is null or a.id = $2::uuid)
          order by a.created_at`,
        [context.tenantId, requested || null],
      );
      return rows;
    });

    if (accounts.length === 0) {
      return {
        ok: false,
        message: requested
          ? "该邮箱不存在、已停用或你无权同步"
          : "没有可同步的邮箱，请先在邮件设置中启用并测试邮箱",
        requested: 0,
        throttled: 0,
        failed: 0,
      };
    }

    let marked = 0;
    let throttled = 0;
    let failed = 0;
    for (const account of accounts) {
      try {
        if (await markSyncRequested(context, account.id)) {
          marked += 1;
        } else {
          throttled += 1;
        }
      } catch (error) {
        failed += 1;
        log("warn", "mail_sync_request_failed", {
          account_id: account.id,
          error: errorMessage(error),
        });
      }
    }

    const message =
      failed > 0
        ? `已提交 ${marked + throttled} 个，${failed} 个失败`
        : "已提交后台队列，列表将陆续更新";
    return { ok: true, message, requested: marked, throttled, failed };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error), requested: 0, throttled: 0, failed: 0 };
  }
}

/**
 * 单账号 IMAP 收信：一次只同步 `accountId` 指定的邮箱。
 *
 * 1. 事务内取账号与密文并抢账号租约（与后台 tick 共用同一把锁）；
 * 2. 事务外连接 IMAP 拉取并解析；
 * 3. 事务内去重入库、保存附件、自动匹配客户并回写游标。
 *
 * 抢不到租约时立即返回 busy，不等待、不强制接管；完成后只返回结果，
 * 列表由前端调用 GET /api/mail/messages 静默替换，不整页刷新。
 */
export async function syncMailAccount(input: { accountId: string }): Promise<MailSyncActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const requested = text(input?.accountId);
    if (!requested || !UUID_PATTERN.test(requested)) {
      return { ok: false, code: "unavailable", message: "请先选择要同步的邮箱" };
    }

    const token = randomUUID();
    const target = await withUserContext(context, async (client) => {
      const { rows } = await client.query<SyncAccountRow>(
        `select a.id, a.department_id, a.email, a.imap_host, a.imap_port, a.username,
                a.initial_window_days, a.sync_cursor, a.sent_sync_cursor,
                app.mail_account_secret(a.id) as secret_enc
           from mail_accounts a
          where a.tenant_id = $1
            and a.status = 'active'
            and app.can_manage_mail_account(a.id)
            and a.id = $2
          limit 1`,
        [context.tenantId, requested],
      );
      const account = rows[0];
      if (!account) {
        return { account: null, lease: null };
      }
      const lease = await acquireAccountLease(client, account.id, token);
      return { account, lease };
    });

    if (!target.account) {
      return { ok: false, code: "unavailable", message: "该邮箱不存在、已停用或你无权同步" };
    }
    if (!target.lease?.acquired) {
      return {
        ok: false,
        code: "busy",
        message: "后台同步中，稍后自动更新",
        retryAfterSeconds: target.lease?.retryAfterSeconds ?? mailLeaseTtlSeconds(),
      };
    }

    const account = target.account;
    try {
      if (!account.secret_enc) {
        throw new Error("该邮箱没有可用凭据，请到邮件设置重新填写密码");
      }
      const secret = decryptSecret(account.secret_enc);
      if (!secret) {
        throw new Error("邮箱凭据无法解密，请到邮件设置重新填写密码");
      }

      const stats = await syncAccountMailboxes({
        context,
        account,
        secret,
        limit: SYNC_BATCH_SIZE,
        leaseOwner: token,
      });
      // 同步期间登记的新请求视为已被本轮满足
      await withUserContext(context, (client) => clearSyncRequested(client, account.id, token)).catch(
        () => undefined,
      );

      // 存量补归档：把本次邮箱里「已入库但未关联客户」的邮件按当前档案再匹配一次
      const backfilled = await withUserContext(context, (client) =>
        archivePendingMessages(client, context, { accountId: account.id }),
      ).catch(() => 0);

      const parts: string[] = [];
      if (stats.inboxInserted > 0) {
        parts.push(`收件箱新增 ${stats.inboxInserted} 封`);
      }
      if (stats.sentInserted > 0) {
        parts.push(`已发送新增 ${stats.sentInserted} 封`);
      }
      if (parts.length === 0) {
        parts.push("没有新邮件");
      }
      if (stats.archived > 0) {
        parts.push(`${stats.archived} 封已自动匹配客户`);
      }
      if (backfilled > 0) {
        parts.push(`${backfilled} 封存量邮件已补归档`);
      }
      if (stats.skipped > 0) {
        parts.push(`${stats.skipped} 封超出大小限制已跳过`);
      }
      if (stats.blocked > 0) {
        parts.push(`${stats.blocked} 封来自黑名单，已直接放入垃圾箱`);
      }
      if (stats.stalled) {
        parts.push("有邮件读取失败，游标已暂停推进，下一轮会重试");
        await recordSyncFailure(context, account.id, "有邮件读取或解析失败，游标已暂停推进").catch(
          () => undefined,
        );
      } else if (stats.hasMore) {
        parts.push("还有更多邮件，请再次同步");
      }

      return {
        ok: true,
        message: parts.join("，"),
        inserted: stats.inboxInserted + stats.sentInserted,
        hasMore: stats.hasMore,
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : "未知错误";
      log("warn", "mail_sync_failed", {
        account_id: account.id,
        error: errorMessage(error),
      });
      let failures = 0;
      try {
        const failure = await recordSyncFailure(context, account.id, reason);
        failures = failure?.failures ?? 0;
      } catch {
        // 失败原因回写失败不应掩盖原始错误
      }
      await withUserContext(context, (client) =>
        markSyncBackoff(client, account.id, token, reason, syncBackoffMinutes(Math.max(1, failures))),
      ).catch(() => undefined);
      return { ok: false, code: "failed", message: `同步失败：${reason}` };
    } finally {
      await withUserContext(context, (client) =>
        releaseAccountLease(client, account.id, token),
      ).catch(() => undefined);
    }
  } catch (error) {
    return { ok: false, code: "failed", message: toPermissionMessage(error) };
  }
}

/** 从客户与联系人邮箱里挑一个可用于补拉的企业域名（跳过公共邮箱） */
function pickCustomerDomain(emails: readonly string[]): string | null {
  for (const raw of emails) {
    const domain = raw.trim().toLowerCase().split("@")[1] ?? "";
    if (!domain || !DOMAIN_PATTERN.test(domain) || PUBLIC_MAIL_DOMAINS.has(domain)) {
      continue;
    }
    return domain;
  }
  return null;
}

/**
 * 按客户域名发起历史补拉：为该用户可管理的每个邮箱创建一个任务。
 * 单次最多 2 年；同一邮箱已有排队/运行中任务时跳过。
 */
export async function startMailBackfill(input: {
  crmAccountId: string;
  months: number | string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const crmAccountId = text(input.crmAccountId);
    if (!crmAccountId || !UUID_PATTERN.test(crmAccountId)) {
      throw new Error("请选择要补拉的客户");
    }
    const months = Number(input.months);
    if (!Number.isInteger(months) || months < 1 || months > 24) {
      throw new Error("补拉区间必须在 1 到 24 个月之间");
    }

    const windowEnd = new Date();
    const windowStart = new Date(windowEnd.getTime() - months * 30 * 86_400_000);

    const result = await withUserContext(context, async (client) => {
      const customer = await client.query<{
        id: string;
        name: string | null;
        email: string | null;
        department_id: string;
        owner_user_id: string | null;
      }>(
        `select id, name, email, department_id, owner_user_id
           from crm_accounts
          where id = $1 and tenant_id = $2 and archived_at is null`,
        [crmAccountId, context.tenantId],
      );
      const target = customer.rows[0];
      if (!target) {
        throw new Error("客户不存在或你无权访问");
      }
      await requireContextPermission(client, context, "crm:read", {
        kind: "crm_account",
        id: target.id,
        departmentId: target.department_id,
        ownerUserId: target.owner_user_id,
      });

      const contacts = await client.query<{ email: string | null }>(
        "select email from crm_contacts where tenant_id = $1 and account_id = $2",
        [context.tenantId, crmAccountId],
      );
      const domain = pickCustomerDomain([
        target.email ?? "",
        ...contacts.rows.map((row) => row.email ?? ""),
      ]);
      if (!domain) {
        throw new Error("该客户没有可用的企业邮箱域名（公共邮箱域名不支持补拉）");
      }

      const accounts = await client.query<{ id: string }>(
        `select a.id
           from mail_accounts a
          where a.tenant_id = $1
            and a.status = 'active'
            and app.can_manage_mail_account(a.id)
          order by a.created_at`,
        [context.tenantId],
      );
      if (accounts.rows.length === 0) {
        throw new Error("没有可管理的邮箱，请先在邮件设置中绑定并启用邮箱");
      }

      let inserted = 0;
      const taskIds: string[] = [];
      for (const account of accounts.rows) {
        const created = await client.query<{ id: string }>(
          `insert into mail_backfill_tasks
             (tenant_id, account_id, crm_account_id, created_by, domain, window_start, window_end)
           values ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz)
           on conflict (account_id) where status in ('pending', 'running') do nothing
           returning id`,
          [
            context.tenantId,
            account.id,
            crmAccountId,
            context.userId,
            domain,
            windowStart.toISOString(),
            windowEnd.toISOString(),
          ],
        );
        if (created.rows[0]) {
          inserted += 1;
          taskIds.push(created.rows[0].id);
        }
      }

      if (inserted > 0) {
        await auditInTx(client, context, {
          actorUserId: context.userId,
          departmentId: target.department_id,
          action: "mail.backfill_enqueued",
          targetType: "mail_backfill",
          targetId: taskIds[0] ?? null,
          payload: {
            crmAccountId,
            crmAccountName: target.name,
            domain,
            months,
            tasks: inserted,
            taskIds,
          },
        });
      }

      return { inserted, domain, total: accounts.rows.length };
    });

    refresh();
    if (result.inserted === 0) {
      return {
        ok: false,
        message: "所选邮箱已有补拉任务在排队或执行中，请完成或取消后再试",
      };
    }
    const skipped = result.total - result.inserted;
    return {
      ok: true,
      message: `已提交 ${result.inserted} 个邮箱的补拉任务（域名 ${result.domain}，近 ${months} 个月）${
        skipped > 0 ? `；${skipped} 个邮箱已有任务，已跳过` : ""
      }`,
    };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 最近 20 条补拉任务（RLS 只返回当前用户可见的邮箱） */
export async function listMailBackfillTasks(): Promise<
  { ok: true; tasks: MailBackfillTaskItem[] } | { ok: false; message: string }
> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const tasks = await withUserContext(context, async (client) => {
      const { rows } = await client.query<{
        id: string;
        account_email: string;
        crm_account_name: string | null;
        domain: string;
        phase: "inbox" | "sent";
        status: MailBackfillTaskItem["status"];
        window_start: Date;
        window_end: Date;
        processed: number;
        inserted: number;
        skipped: number;
        error: string | null;
        created_at: Date;
      }>(
        `select t.id, a.email as account_email, ca.name as crm_account_name,
                t.domain, t.phase, t.status, t.window_start, t.window_end,
                t.processed, t.inserted, t.skipped, t.error, t.created_at
           from mail_backfill_tasks t
           join mail_accounts a on a.id = t.account_id
           left join crm_accounts ca on ca.id = t.crm_account_id
          where t.tenant_id = $1
          order by t.created_at desc
          limit 20`,
        [context.tenantId],
      );
      return rows;
    });

    return {
      ok: true,
      tasks: tasks.map((row) => ({
        id: row.id,
        accountEmail: row.account_email,
        crmAccountName: row.crm_account_name?.trim() || "",
        domain: row.domain,
        phase: row.phase,
        status: row.status,
        windowStart: row.window_start.toISOString(),
        windowEnd: row.window_end.toISOString(),
        processed: Number(row.processed ?? 0),
        inserted: Number(row.inserted ?? 0),
        skipped: Number(row.skipped ?? 0),
        error: row.error ?? "",
        createdAt: row.created_at.toISOString(),
      })),
    };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 取消尚未完成的补拉任务；后台下一批前会看到取消状态并停止 */
export async function cancelMailBackfill(input: { taskId: string }): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const taskId = text(input.taskId);
    if (!taskId || !UUID_PATTERN.test(taskId)) {
      throw new Error("补拉任务参数不正确");
    }

    const cancelled = await withUserContext(context, async (client) => {
      const { rows } = await client.query<{
        account_id: string;
        crm_account_id: string | null;
        domain: string;
        created_by: string | null;
      }>(
        `update mail_backfill_tasks
            set status = 'cancelled', error = null, finished_at = now()
          where id = $1 and tenant_id = $2 and status in ('pending', 'running')
          returning account_id, crm_account_id, domain, created_by`,
        [taskId, context.tenantId],
      );
      const row = rows[0];
      if (!row) {
        return null;
      }
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "mail.backfill_cancelled",
        targetType: "mail_backfill",
        targetId: taskId,
        payload: { accountId: row.account_id, crmAccountId: row.crm_account_id, domain: row.domain },
      });
      return row;
    });

    refresh();
    return cancelled
      ? { ok: true, message: "补拉任务已取消" }
      : { ok: false, message: "任务不存在或已经结束" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}
