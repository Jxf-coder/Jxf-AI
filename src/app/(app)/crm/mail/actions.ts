"use server";

import { createHash, randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext, type UserContext } from "@/lib/db/user-context";
import { archiveInteraction, findCrmTarget } from "@/lib/mail/archive";
import { mailAttachmentKey, putMailAttachment, readMailAttachment } from "@/lib/mail/attachments";
import { sendSmtpMail } from "@/lib/mail/connection";
import { normalizeMailText, sanitizeMailHtml } from "@/lib/mail/sanitize";
import { assertPublicMailHost } from "@/lib/mail/security";
import { buildSignatureHtml, buildSignatureUrlHtml, normalizeSignatureImageUrl, signatureImageCid } from "@/lib/mail/signature";
import { recordSyncFailure, syncAccountMailboxes } from "@/lib/mail/sync-store";
import type { MailBackfillTaskItem, MailMessageDetail } from "@/lib/mail/types";
import { errorMessage, log } from "@/lib/logger";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";
import { decryptSecret } from "@/lib/settings/crypto";
import { deleteObject } from "@/lib/storage/local";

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
/** 单次同步最多处理的邮箱数与每个邮箱的邮件数 */
const SYNC_MAX_ACCOUNTS = 5;
const SYNC_BATCH_SIZE = 30;

interface SendAccountRow {
  id: string;
  department_id: string;
  owner_user_id: string | null;
  email: string;
  display_name: string | null;
  username: string;
  smtp_host: string;
  smtp_port: number;
  status: string;
}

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

interface PreparedAttachment {
  filename: string;
  mime: string;
  bytes: Uint8Array;
  sha256: string;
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

async function loadSendAccount(
  client: PoolClient,
  context: UserContext,
  accountId: string,
): Promise<SendAccountRow> {
  const { rows } = await client.query<SendAccountRow>(
    `select id, department_id, owner_user_id, email, display_name, username,
            smtp_host, smtp_port, status
       from mail_accounts
      where id = $1 and tenant_id = $2`,
    [accountId, context.tenantId],
  );
  const account = rows[0];
  if (!account) {
    throw new Error("邮箱账号不存在或你无权访问");
  }
  if (account.status !== "active") {
    throw new Error("该邮箱已停用，请先在邮件设置中启用");
  }

  const capability = await client.query<{ allowed: boolean }>(
    "select app.has_resource_capability('mail_account', $1, 'send') as allowed",
    [accountId],
  );
  if (!capability.rows[0]?.allowed) {
    await requireContextPermission(client, context, "mail:send", {
      kind: "mail_account",
      id: account.id,
      departmentId: account.department_id,
      ownerUserId: account.owner_user_id,
    });
  }
  return account;
}

async function loadSecret(client: PoolClient, accountId: string): Promise<string> {
  const { rows } = await client.query<{ secret_enc: string | null }>(
    "select app.mail_account_secret($1) as secret_enc",
    [accountId],
  );
  const encrypted = rows[0]?.secret_enc;
  if (!encrypted) {
    throw new Error("该邮箱没有可用凭据，请到邮件设置重新填写密码");
  }
  const secret = decryptSecret(encrypted);
  if (!secret) {
    throw new Error("邮箱凭据无法解密，请到邮件设置重新填写密码");
  }
  return secret;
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
    const crmAccountId = text(formData.get("crmAccountId"));
    const crmContactId = text(formData.get("crmContactId"));
    const rawDraftId = text(formData.get("draftId"));
    const draftId = rawDraftId && UUID_PATTERN.test(rawDraftId) ? rawDraftId : "";
    const rawThreadKey = text(formData.get("threadKey"));
    const threadKey = rawThreadKey ? rawThreadKey.slice(0, 400) : null;
    // 送达回执为可选项：请求头能否生效取决于对方服务器是否支持 DSN
    const dsnRequested = text(formData.get("dsnRequested")) === "1";
    const mdnRequested = text(formData.get("mdnRequested")) === "1";
    // 写邮件时插入过带图片的签名，才把这张图内嵌进正文
    const rawSignatureId = text(formData.get("signatureId"));
    const signatureId = rawSignatureId && UUID_PATTERN.test(rawSignatureId) ? rawSignatureId : "";
    const attachments = await readAttachments(formData);

    const loaded = await withUserContext(context, async (client) => {
      // 退信抑制：硬退信过的地址不再发送，避免继续伤害发信信誉
      const recipients = [...new Set([...to, ...cc, ...bcc])];
      const suppressed = await client.query<{ email: string }>(
        `select email from mail_suppressions
          where tenant_id = $1 and email = any($2::text[])`,
        [context.tenantId, recipients],
      );
      if (suppressed.rows.length > 0) {
        const list = suppressed.rows
          .map((row) => row.email)
          .slice(0, 5)
          .join("、");
        const more = suppressed.rows.length > 5 ? ` 等 ${suppressed.rows.length} 个地址` : "";
        throw new Error(`${list}${more} 曾硬退信，已被抑制，请移除后再发送`);
      }

      const account = await loadSendAccount(client, context, accountId);
      const secret = await loadSecret(client, accountId);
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

    // 公网图片地址优先：邮件里只写 <img src="https://...">，不带图片部件，
    // 收件端（Gmail / Outlook / Apple Mail）就不会把签名图列进附件栏
    const signatureUrl = normalizeSignatureImageUrl(loaded.signature?.image_url);
    // 没有公网地址时才退回 cid 内嵌；签名图片从存储读取（不属于数据库事务），读不到时退回纯文本发信
    const signatureImage =
      !signatureUrl && loaded.signature?.image_storage_key
        ? await readMailAttachment(loaded.signature.image_storage_key)
            .then((object) => ({
              bytes: object.body,
              mime: loaded.signature?.image_mime || object.contentType || "image/png",
              filename: loaded.signature?.image_name || "",
            }))
            .catch(() => null)
        : null;
    // 每封信独立的 Content-ID（带域名），HTML 引用与 MIME 头必须完全一致
    const signatureCid = signatureImage
      ? signatureImageCid(loaded.account.email.split("@")[1] ?? "")
      : "";
    // 内嵌图片必须带文件名：Gmail 会把「inline 但没有名字」的图片额外列为 noname 附件
    const signatureFilename = signatureImage
      ? (signatureImage.filename || "")
          .replace(/[\\/\r\n"]/g, "_")
          .trim()
          .slice(0, 120) ||
        `signature.${(signatureImage.mime.split("/")[1] || "png").replace(/[^a-z0-9]/gi, "") || "png"}`
      : "";

    const smtpHost = await assertPublicMailHost(loaded.account.smtp_host);
    const sent = await sendSmtpMail(
      {
        host: smtpHost,
        port: loaded.account.smtp_port,
        username: loaded.account.username,
        secret: loaded.secret,
      },
      {
        fromName: loaded.account.display_name ?? undefined,
        from: loaded.account.email,
        to,
        cc,
        bcc,
        subject,
        // 带内嵌签名图时只发 HTML：若同时给 text/plain，nodemailer 会把
        // multipart/related 套进 multipart/alternative，Gmail 会把内嵌图
        // 同时列成一个「noname」附件；只给 HTML 时 related 位于外层，
        // 与 Gmail 自己发出的签名邮件结构一致，图片只出现在正文里。
        // 公网图片地址不带图片部件，text/plain 与 html 可以并存。
        text: signatureImage ? "" : body,
        html: signatureUrl
          ? buildSignatureUrlHtml(body, signatureUrl)
          : signatureImage
            ? buildSignatureHtml(body, signatureCid)
            : undefined,
        dsnRequested,
        readReceiptRequested: mdnRequested,
        attachments: [
          ...attachments.map((item) => ({
            filename: item.filename,
            content: Buffer.from(item.bytes),
            contentType: item.mime,
          })),
          ...(signatureImage
            ? [
                {
                  // 内嵌图必须同时有 cid 与文件名：缺名时 Gmail 会额外列出 noname 附件，
                  // 只有 cid 缺文件名或文件名不在 inline 部件上都会出现同样问题
                  filename: signatureFilename,
                  content: Buffer.from(signatureImage.bytes),
                  contentType: signatureImage.mime,
                  cid: signatureCid,
                  contentDisposition: "inline" as const,
                },
              ]
            : []),
        ],
      },
    );

    const messageUuid = randomUUID();
    const messageId = sent.messageId && sent.messageId.length <= 998 ? sent.messageId : `sent-${messageUuid}@local`;
    const sentAt = new Date().toISOString();

    // 附件文件先落盘，再在事务内写元数据；文件写入不属于数据库事务
    const storedAttachments: { key: string; item: PreparedAttachment }[] = [];
    const failedAttachments: string[] = [];
    for (const item of attachments) {
      try {
        const key = mailAttachmentKey({
          accountId,
          messageId: messageUuid,
          filename: item.filename,
          sha256: item.sha256,
        });
        await putMailAttachment(key, item.bytes);
        storedAttachments.push({ key, item });
      } catch {
        failedAttachments.push(item.filename);
      }
    }

    let archived = false;
    let linkedAccountId: string | null = null;
    let linkedContactId: string | null = null;

    try {
      await withUserContext(context, async (client) => {
      // 若来自草稿：优先把草稿原地转为已发送，避免重复记录；账号不一致则把草稿移入垃圾箱
      let persistedId: string = messageUuid;
      let draftReused = false;
      if (loaded.draft) {
        try {
          const updated = await client.query(
            `update mail_messages
                set account_id = $1, message_id = $2, direction = 'out', folder = 'sent',
                    from_addr = $3, to_addrs = $4::text[], cc_addrs = $5::text[], bcc_addrs = $6::text[],
                    subject = $7, body_text = $8, body_html = null, sent_at = $9::timestamptz,
                    is_read = true, has_attachments = $10, raw_headers = null, thread_key = $14,
                    dsn_requested = $15, dsn_status = null, dsn_at = null, dsn_detail = null,
                    mdn_requested = $16, mdn_status = null, mdn_at = null
              where id = $11 and tenant_id = $12 and account_id = $13
                and folder in ('draft', 'outbox')`,
            [
              accountId,
              messageId,
              loaded.account.email,
              to,
              cc,
              bcc,
              subject,
              body,
              sentAt,
              storedAttachments.length > 0,
              loaded.draft.id,
              context.tenantId,
              loaded.draft.account_id,
              threadKey,
              dsnRequested,
              mdnRequested,
            ],
          );
          if ((updated.rowCount ?? 0) > 0) {
            draftReused = true;
            persistedId = loaded.draft.id;
          }
        } catch (error) {
          // 同一 Message-ID 已存在时退回新增记录
          if ((error as { code?: string }).code !== "23505") {
            throw error;
          }
        }
        if (!draftReused) {
          await client.query(
            "update mail_messages set folder = 'trash' where id = $1 and tenant_id = $2 and folder in ('draft', 'outbox')",
            [loaded.draft.id, context.tenantId],
          );
        }
      }

      if (!draftReused) {
        await client.query(
          `insert into mail_messages
             (id, tenant_id, account_id, message_id, thread_key, direction, folder, from_addr,
              to_addrs, cc_addrs, bcc_addrs, subject, body_text, sent_at, is_read,
              has_attachments, dsn_requested, mdn_requested, created_at)
           values ($1, $2, $3, $4, $5, 'out', 'sent', $6, $7::text[], $8::text[], $9::text[],
                   $10, $11, $12::timestamptz, true, $13, $14, $15, now())`,
          [
            messageUuid,
            context.tenantId,
            accountId,
            messageId,
            threadKey,
            loaded.account.email,
            to,
            cc,
            bcc,
            subject,
            body,
            sentAt,
            storedAttachments.length > 0,
            dsnRequested,
            mdnRequested,
          ],
        );
      }

      for (const stored of storedAttachments) {
        await client.query(
          `insert into mail_attachments
             (tenant_id, message_id, filename, storage_key, mime, size_bytes, sha256)
           values ($1, $2, $3, $4, $5, $6, $7)`,
          [
            context.tenantId,
            persistedId,
            stored.item.filename,
            stored.key,
            stored.item.mime,
            stored.item.bytes.byteLength,
            stored.item.sha256,
          ],
        );
      }

      let target: { accountId: string; contactId: string | null } | null = null;
      if (crmAccountId) {
        target = { accountId: crmAccountId, contactId: crmContactId || null };
      } else {
        target = await findCrmTarget(client, [...to, ...cc, ...bcc]);
      }

      if (target) {
        archived = await archiveInteraction(client, context, {
          messageId: persistedId,
          crmAccountId: target.accountId,
          crmContactId: target.contactId,
          direction: "out",
          subject,
          content: body,
          occurredAt: sentAt,
        });
        if (archived) {
          linkedAccountId = target.accountId;
          linkedContactId = target.contactId;
          await client.query(
            `update mail_messages
                set crm_account_id = $1, crm_contact_id = $2, claimed_at = now(), claimed_by = $3
              where id = $4 and tenant_id = $5`,
            [target.accountId, target.contactId, context.userId, persistedId, context.tenantId],
          );
        }
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: loaded.account.department_id,
        action: "mail.sent",
        targetType: "mail_message",
        targetId: persistedId,
        payload: {
          accountEmail: loaded.account.email,
          toCount: to.length,
          ccCount: cc.length,
          bccCount: bcc.length,
          subject,
          attachmentCount: storedAttachments.length,
          archived,
          fromDraft: draftReused,
          crmAccountId: linkedAccountId,
          crmContactId: linkedContactId,
        },
      });
      });
    } catch (error) {
      log("error", "mail_persist_failed", {
        message_id: messageId,
        error: errorMessage(error),
      });
      return { ok: true, message: "邮件已发送，但本地留档失败，请勿重复发送" };
    }

    refresh();
    const notes: string[] = ["邮件已发送"];
    if (failedAttachments.length > 0) {
      notes.push(`以下附件留档失败：${failedAttachments.join("、")}`);
    }
    if (!archived) {
      notes.push("未匹配到可写客户，未写入联系记录");
    }
    return { ok: true, message: notes.join("；") };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 保存草稿：不经过 SMTP，只落本地草稿；带 draftId 时原地更新，附件不随草稿保存 */
export async function saveMailDraft(formData: FormData): Promise<ActionResult> {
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
    const rawDraftId = text(formData.get("draftId"));
    const draftId = rawDraftId && UUID_PATTERN.test(rawDraftId) ? rawDraftId : "";
    const rawThreadKey = text(formData.get("threadKey"));
    const threadKey = rawThreadKey ? rawThreadKey.slice(0, 400) : null;
    const dsnRequested = text(formData.get("dsnRequested")) === "1";
    const mdnRequested = text(formData.get("mdnRequested")) === "1";
    const hasFiles = formData.getAll("attachments").some(
      (value) => typeof File !== "undefined" && value instanceof File && value.size > 0,
    );

    let updated = false;
    await withUserContext(context, async (client) => {
      const account = await loadSendAccount(client, context, accountId);
      let savedId = draftId;

      if (draftId) {
        const result = await client.query(
          `update mail_messages
              set account_id = $1, from_addr = $2, to_addrs = $3::text[], cc_addrs = $4::text[],
                  bcc_addrs = $5::text[], subject = $6, body_text = $7, folder = 'draft', is_read = true,
                  thread_key = $10, dsn_requested = $11, mdn_requested = $12
            where id = $8 and tenant_id = $9 and folder in ('draft', 'outbox')`,
          [accountId, account.email, to, cc, bcc, subject, body, draftId, context.tenantId, threadKey, dsnRequested, mdnRequested],
        );
        updated = (result.rowCount ?? 0) > 0;
      }

      if (!updated) {
        savedId = randomUUID();
        await client.query(
          `insert into mail_messages
             (id, tenant_id, account_id, message_id, thread_key, direction, folder, from_addr,
              to_addrs, cc_addrs, bcc_addrs, subject, body_text, is_read, has_attachments,
              dsn_requested, mdn_requested)
           values ($1, $2, $3, $4, $5, 'out', 'draft', $6, $7::text[], $8::text[], $9::text[],
                   $10, $11, true, false, $12, $13)`,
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
          ],
        );
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: account.department_id,
        action: "mail.draft_saved",
        targetType: "mail_message",
        targetId: savedId,
        payload: { accountEmail: account.email, subject, updated },
      });
    });

    refresh();
    const notes = [updated ? "草稿已更新" : "草稿已保存"];
    if (hasFiles) {
      notes.push("附件不随草稿保存");
    }
    return { ok: true, message: notes.join("，") };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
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
            and ($1 in ('inbox', 'trash') or direction = 'out')`,
        [input.folder, ids, context.tenantId],
      );
      affected = updated.rowCount ?? 0;
      if (affected > 0) {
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

      const removed = await client.query(
        `delete from mail_messages
          where id = any ($1::uuid[])
            and tenant_id = $2
            and folder = 'trash'`,
        [ids, context.tenantId],
      );
      deleted = removed.rowCount ?? 0;
      if (deleted > 0) {
        storageKeys = attachments.rows.map((row) => row.storage_key);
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

/** 详情页「拉黑发件人」：加入黑名单，并把当前这封来信移入垃圾箱 */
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

    let moved = false;
    await withUserContext(context, async (client) => {
      const result = await client.query<{ id: string }>(
        `insert into mail_blocklist (tenant_id, department_id, pattern, note, created_by)
         values ($1, $2, $3, $4, $5)
         on conflict (tenant_id, (lower(pattern))) do nothing
         returning id`,
        [context.tenantId, departmentId, address, "从邮件详情拉黑", context.userId],
      );
      const inserted = (result.rowCount ?? 0) > 0;

      if (messageId && UUID_PATTERN.test(messageId)) {
        const updated = await client.query(
          `update mail_messages
              set folder = 'trash', is_read = true
            where id = $1 and tenant_id = $2 and direction = 'in' and folder <> 'trash'`,
          [messageId, context.tenantId],
        );
        moved = (updated.rowCount ?? 0) > 0;
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: "mail.blocklist_added",
        targetType: "mail_blocklist",
        payload: { pattern: address, messageId: messageId || null, moved, inserted },
      });
    });

    refresh();
    return {
      ok: true,
      message: moved ? `已拉黑 ${address}，当前邮件已移入垃圾箱` : `已拉黑 ${address}`,
    };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 打开邮件详情并标记已读；正文在服务端完成 XSS 清洗 */
export async function openMailMessage(input: { id: string }): Promise<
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

      if (row.folder === "inbox" && !row.is_read) {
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
                coalesce(m.sent_at, m.received_at, m.created_at) as date
           from mail_messages m
          where m.tenant_id = $1
            and m.account_id = $2
            and coalesce(m.thread_key, m.message_id) = $3
            and m.id <> $4
            and m.folder <> 'trash'
          order by coalesce(m.sent_at, m.received_at, m.created_at) asc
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

/**
 * IMAP 收信同步：每个邮箱分三段执行，网络与文件写入都在数据库事务之外。
 * 1. 事务内取账号与密文 → 2. 事务外连接 IMAP 拉取并解析 → 3. 事务内去重入库、保存附件元数据、
 * 自动匹配客户并回写同步游标。收件箱与已发送各用独立游标，单封失败不阻断其它邮件。
 */
export async function syncMailAccount(input?: { accountId?: string }): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const requested = text(input?.accountId);
    if (requested && !UUID_PATTERN.test(requested)) {
      throw new Error("邮箱参数不正确");
    }

    const accounts = await withUserContext(context, async (client) => {
      const { rows } = await client.query<SyncAccountRow>(
        `select a.id, a.department_id, a.email, a.imap_host, a.imap_port, a.username,
                a.initial_window_days, a.sync_cursor, a.sent_sync_cursor,
                app.mail_account_secret(a.id) as secret_enc
           from mail_accounts a
          where a.tenant_id = $1
            and a.status = 'active'
            and app.can_manage_mail_account(a.id)
            and ($2::uuid is null or a.id = $2::uuid)
          order by a.created_at
          limit $3`,
        [context.tenantId, requested || null, SYNC_MAX_ACCOUNTS],
      );
      return rows;
    });

    if (accounts.length === 0) {
      throw new Error(
        requested
          ? "该邮箱不存在、已停用或你无权同步"
          : "没有可同步的邮箱，请先在邮件设置中启用并测试邮箱",
      );
    }

    let inboxInsertedTotal = 0;
    let sentInsertedTotal = 0;
    let archivedTotal = 0;
    let attachmentTotal = 0;
    let skippedTotal = 0;
    let blockedTotal = 0;
    let pendingAccounts = 0;
    const failures: string[] = [];

    for (const account of accounts) {
      try {
        if (!account.secret_enc) {
          throw new Error("该邮箱没有可用凭据，请到邮件设置重新填写密码");
        }
        const secret = decryptSecret(account.secret_enc);
        if (!secret) {
          throw new Error("邮箱凭据无法解密，请到邮件设置重新填写密码");
        }

        // 收件箱与已发送共用同一套落库逻辑，各自维护 UID 游标
        const stats = await syncAccountMailboxes({
          context,
          account,
          secret,
          limit: SYNC_BATCH_SIZE,
        });
        inboxInsertedTotal += stats.inboxInserted;
        sentInsertedTotal += stats.sentInserted;
        archivedTotal += stats.archived;
        attachmentTotal += stats.attachments;
        skippedTotal += stats.skipped;
        blockedTotal += stats.blocked;
        if (stats.hasMore) {
          pendingAccounts += 1;
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : "未知错误";
        failures.push(`${account.email}：${reason}`);
        log("warn", "mail_sync_failed", {
          account_id: account.id,
          error: errorMessage(error),
        });
        try {
          await recordSyncFailure(context, account.id, reason);
        } catch {
          // 失败原因回写失败不应影响其它邮箱
        }
      }
    }

    refresh();

    const parts: string[] = [];
    if (inboxInsertedTotal > 0) {
      parts.push(`收件箱新增 ${inboxInsertedTotal} 封`);
    }
    if (sentInsertedTotal > 0) {
      parts.push(`已发送新增 ${sentInsertedTotal} 封`);
    }
    if (parts.length === 0) {
      parts.push("没有新的邮件");
    }
    if (archivedTotal > 0) {
      parts.push(`${archivedTotal} 封已自动匹配客户`);
    }
    if (attachmentTotal > 0) {
      parts.push(`${attachmentTotal} 个附件已保存`);
    }
    if (skippedTotal > 0) {
      parts.push(`${skippedTotal} 封超出大小限制已跳过`);
    }
    if (blockedTotal > 0) {
      parts.push(`${blockedTotal} 封来自黑名单，已直接放入垃圾箱`);
    }
    if (pendingAccounts > 0) {
      parts.push("还有更多邮件，请再次同步");
    }
    const summary = parts.join("，");

    if (failures.length > 0) {
      return inboxInsertedTotal + sentInsertedTotal > 0
        ? { ok: true, message: `${summary}；${failures.length} 个邮箱同步失败：${failures.join("；")}` }
        : { ok: false, message: `同步失败：${failures.join("；")}` };
    }
    return { ok: true, message: summary };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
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
