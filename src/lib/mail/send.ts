/**
 * 发信核心（交互式发信与群发后台任务共用）。
 *
 * - SMTP 建连与发送都在数据库事务之外，成功后才会写入 mail_messages / 附件 / 联系记录；
 * - 签名图优先按公网图片地址渲染，未配置时才退回 cid 内嵌（内嵌部件必须带文件名且 inline）；
 * - 附件支持「已在存储里的批次文件」：直接复用 storage_key，避免群发时重复上传。
 */

import { randomUUID } from "node:crypto";

import type { PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import { withUserContext, type UserContext } from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";
import { archiveInteraction, findCrmTarget } from "@/lib/mail/archive";
import { mailAttachmentKey, putMailAttachment, readMailAttachment } from "@/lib/mail/attachments";
import { sendSmtpMail } from "@/lib/mail/connection";
import { assertPublicMailHost } from "@/lib/mail/security";
import {
  appendSignatureImageHtml,
  buildSignatureHtml,
  buildSignatureUrlHtml,
  normalizeSignatureImageUrl,
  signatureImageCid,
} from "@/lib/mail/signature";
import { requireContextPermission } from "@/lib/permissions/server";
import { decryptSecret } from "@/lib/settings/crypto";

export interface MailSendAccount {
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

export interface MailSignatureImageRow {
  image_storage_key: string | null;
  image_mime: string | null;
  image_name: string | null;
  image_url: string | null;
}

export interface MailSendAttachment {
  filename: string;
  mime: string;
  sha256: string;
  /** 已上传的存储 key（群发批次复用）；为空时按邮件消息重新落盘 */
  storageKey?: string;
  /** 已读取的字节；与 storageKey 二选一即可 */
  bytes?: Uint8Array;
  /** 复用 storageKey 时的字节数（写附件元数据用） */
  sizeBytes?: number;
}

export interface MailDraftRef {
  id: string;
  account_id: string;
}

export interface SendMailCoreInput {
  context: UserContext;
  account: MailSendAccount;
  secret: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  /** 纯文本正文：text/plain 与联系记录使用 */
  body: string;
  /** 已清洗的富文本正文；为空时按纯文本 + 签名渲染 */
  bodyHtml: string;
  replyTo: string;
  signature: MailSignatureImageRow | null;
  /** 本次使用的签名 ID：正文里 /api/mail/signature/image/<id> 预览地址按它转成 cid */
  signatureId?: string;
  attachments: MailSendAttachment[];
  dsnRequested: boolean;
  mdnRequested: boolean;
  threadKey: string | null;
  draft: MailDraftRef | null;
  crmAccountId: string;
  crmContactId: string;
}

export interface SendMailCoreResult {
  /** 本地留档是否成功；SMTP 已成功时即使留档失败也不抛错 */
  persisted: boolean;
  persistedId: string;
  message: string;
  archived: boolean;
  failedAttachments: string[];
}

/** 发信账号：存在、启用，且具备 send 能力（resource send 或 mail:send 权限） */
export async function loadSendAccount(
  client: PoolClient,
  context: UserContext,
  accountId: string,
): Promise<MailSendAccount> {
  const { rows } = await client.query<MailSendAccount>(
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

  // 本人负责的邮箱始终允许发信：与「写邮件」可选邮箱的可见范围保持一致。
  // 个人邮箱可能挂在上级部门（如老板），若只按 DEPT 作用域判定，
  // 会导致邮箱负责人本人反而无法用自己邮箱发信。
  if (account.owner_user_id && account.owner_user_id === context.userId) {
    return account;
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

export async function loadMailSecret(client: PoolClient, accountId: string): Promise<string> {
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

/** 正文内嵌图片：站内地址在发信时转成 cid，收件端才能显示 */
interface InlineBodyImage {
  filename: string;
  content: Buffer;
  contentType: string;
  cid: string;
  contentDisposition: "inline";
}

/**
 * 把正文里的站内图片地址换成 cid 引用：
 * - `/uploads/mail/<当前用户>/compose-images/...`：编辑器上传的正文图片；
 * - `/api/mail/signature/image/<本次签名 ID>`：签名图片预览地址。
 * 其他地址（公网图片）保持原样。
 */
async function inlineBodyImages(
  html: string,
  options: { userId: string; domain: string; signatureApiId: string; signatureCid: string },
): Promise<{ html: string; images: InlineBodyImage[] }> {
  if (!html || !html.includes("<img")) {
    return { html, images: [] };
  }
  const imagePattern = /(<img\b[^>]*?\bsrc=")([^"]+)(")/gi;
  const sources = new Set<string>();
  for (const match of html.matchAll(imagePattern)) {
    if (match[2]) {
      sources.add(match[2]);
    }
  }
  const userPrefix = `/uploads/mail/${options.userId}/compose-images/`;
  const signaturePrefix = options.signatureApiId
    ? `/api/mail/signature/image/${options.signatureApiId}`
    : "";
  const replacements = new Map<string, string>();
  const images: InlineBodyImage[] = [];
  for (const src of sources) {
    if (signaturePrefix && src.startsWith(signaturePrefix)) {
      if (options.signatureCid) {
        replacements.set(src, `cid:${options.signatureCid}`);
      }
      continue;
    }
    if (!src.startsWith(userPrefix)) {
      continue;
    }
    try {
      const key = src.slice(1);
      const object = await readMailAttachment(key);
      const filename = key.split("/").pop() || "inline-image";
      const cid = `body-${randomUUID()}@${options.domain || "local.mail"}`;
      images.push({
        filename,
        content: Buffer.from(object.body),
        contentType: object.contentType || "application/octet-stream",
        cid,
        contentDisposition: "inline",
      });
      replacements.set(src, `cid:${cid}`);
    } catch {
      // 文件已被清理时保留原地址，不阻塞发信
    }
  }
  if (replacements.size === 0) {
    return { html, images: [] };
  }
  const output = html.replace(
    imagePattern,
    (match, before: string, src: string, after: string) => {
      const cid = replacements.get(src);
      return cid ? `${before}${cid}${after}` : match;
    },
  );
  return { html: output, images };
}

/** SMTP 发送 + 本地留档 + 附件落盘 + 客户归档 + 审计 */
export async function sendMailCore(input: SendMailCoreInput): Promise<SendMailCoreResult> {
  const {
    context,
    account,
    secret,
    to,
    cc,
    bcc,
    subject,
    body,
    bodyHtml,
    replyTo,
    signature,
    signatureId = "",
    attachments,
    dsnRequested,
    mdnRequested,
    threadKey,
    draft,
  } = input;

  // 退信抑制：硬退信过的地址不再发送，避免继续伤害发信信誉（交互式与群发共用）
  await withUserContext(context, async (client) => {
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
  });

  // 公网图片地址优先：邮件里只写远程 <img>，不带图片部件
  const signatureUrl = normalizeSignatureImageUrl(signature?.image_url);
  const signatureImage =
    !signatureUrl && signature?.image_storage_key
      ? await readMailAttachment(signature.image_storage_key)
          .then((object) => ({
            bytes: object.body,
            mime: signature.image_mime || object.contentType || "image/png",
            filename: signature.image_name || "",
          }))
          .catch(() => null)
      : null;
  // 每封信独立的 Content-ID（带域名），HTML 引用与 MIME 头必须完全一致
  const signatureCid = signatureImage ? signatureImageCid(account.email.split("@")[1] ?? "") : "";
  // 内嵌图片必须带文件名：Gmail 会把「inline 但没有名字」的图片额外列为 noname 附件
  const signatureFilename = signatureImage
    ? (signatureImage.filename || "")
        .replace(/[\\/\r\n"]/g, "_")
        .trim()
        .slice(0, 120) ||
      `signature.${(signatureImage.mime.split("/")[1] || "png").replace(/[^a-z0-9]/gi, "") || "png"}`
    : "";

  // 富文本正文与签名图合并到同一个 HTML 部件；没有富文本时退回纯文本渲染
  const signatureImageSrc = signatureUrl || (signatureImage ? `cid:${signatureCid}` : "");
  // 新版写邮件会把签名预览（含站内图片地址）直接拼进正文：此时只做地址替换，不再重复追加
  const hasSignatureRef =
    Boolean(signatureImageSrc) &&
    ((signatureId ? bodyHtml.includes(`/api/mail/signature/image/${signatureId}`) : false) ||
      (signatureUrl ? bodyHtml.includes(signatureUrl) : false));
  const htmlBody = bodyHtml
    ? hasSignatureRef
      ? bodyHtml
      : signatureImageSrc
        ? appendSignatureImageHtml(bodyHtml, signatureImageSrc)
        : bodyHtml
    : "";

  // 正文内嵌图片：站内上传的图片收件人访问不到，发信前换成 cid 内嵌部件
  const bodyImages = await inlineBodyImages(htmlBody, {
    userId: context.userId,
    domain: account.email.split("@")[1] ?? "",
    signatureApiId: signatureImage ? signatureId : "",
    signatureCid,
  });
  const smtpHtml = bodyImages.html;

  const smtpHost = await assertPublicMailHost(account.smtp_host, account.smtp_port);
  const sent = await sendSmtpMail(
    {
      host: smtpHost,
      port: account.smtp_port,
      username: account.username,
      secret,
    },
    {
      fromName: account.display_name ?? undefined,
      from: account.email,
      replyTo: replyTo || undefined,
      to,
      cc,
      bcc,
      subject,
      // 带内嵌签名图时只发 HTML，避免 related 被套进 alternative；公网图片地址可以并存
      text: signatureImage ? "" : body,
      html: smtpHtml
        ? smtpHtml
        : signatureUrl
          ? buildSignatureUrlHtml(body, signatureUrl)
          : signatureImage
            ? buildSignatureHtml(body, signatureCid)
            : undefined,
      dsnRequested,
      readReceiptRequested: mdnRequested,
      attachments: [
        ...attachments.map((item) => ({
          filename: item.filename,
          content: Buffer.from(item.bytes ?? new Uint8Array()),
          contentType: item.mime,
        })),
        ...bodyImages.images,
        ...(signatureImage
          ? [
              {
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
  const messageId =
    sent.messageId && sent.messageId.length <= 998 ? sent.messageId : `sent-${messageUuid}@local`;
  const sentAt = new Date().toISOString();

  // 附件：批次文件直接复用存储 key；交互式发信按邮件消息重新落盘
  const storedAttachments: { key: string; item: MailSendAttachment }[] = [];
  const failedAttachments: string[] = [];
  for (const item of attachments) {
    try {
      if (item.storageKey) {
        storedAttachments.push({ key: item.storageKey, item });
        continue;
      }
      const key = mailAttachmentKey({
        accountId: account.id,
        messageId: messageUuid,
        filename: item.filename,
        sha256: item.sha256,
      });
      await putMailAttachment(key, item.bytes ?? new Uint8Array());
      storedAttachments.push({ key, item });
    } catch {
      failedAttachments.push(item.filename);
    }
  }

  let archived = false;
  let linkedAccountId: string | null = null;
  let linkedContactId: string | null = null;
  let persistedId = "";

  try {
    persistedId = await withUserContext(context, async (client) => {
      // 若来自草稿：优先把草稿原地转为已发送，避免重复记录；账号不一致则把草稿移入垃圾箱
      let localId: string = messageUuid;
      let draftReused = false;
      if (draft) {
        try {
          const updated = await client.query(
            `update mail_messages
                set account_id = $1, message_id = $2, direction = 'out', folder = 'sent',
                    from_addr = $3, to_addrs = $4::text[], cc_addrs = $5::text[], bcc_addrs = $6::text[],
                    subject = $7, body_text = $8, body_html = $17, sent_at = $9::timestamptz,
                    is_read = true, has_attachments = $10, raw_headers = null, thread_key = $14,
                    dsn_requested = $15, dsn_status = null, dsn_at = null, dsn_detail = null,
                    mdn_requested = $16, mdn_status = null, mdn_at = null
              where id = $11 and tenant_id = $12 and account_id = $13
                and folder in ('draft', 'outbox')`,
            [
              account.id,
              messageId,
              account.email,
              to,
              cc,
              bcc,
              subject,
              body,
              sentAt,
              storedAttachments.length > 0,
              draft.id,
              context.tenantId,
              draft.account_id,
              threadKey,
              dsnRequested,
              mdnRequested,
              htmlBody || null,
            ],
          );
          if ((updated.rowCount ?? 0) > 0) {
            draftReused = true;
            localId = draft.id;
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
            [draft.id, context.tenantId],
          );
        }
      }

      if (!draftReused) {
        await client.query(
          `insert into mail_messages
             (id, tenant_id, account_id, message_id, thread_key, direction, folder, from_addr,
              to_addrs, cc_addrs, bcc_addrs, subject, body_text, body_html, sent_at, is_read,
              has_attachments, dsn_requested, mdn_requested, created_at)
           values ($1, $2, $3, $4, $5, 'out', 'sent', $6, $7::text[], $8::text[], $9::text[],
                   $10, $11, $16, $12::timestamptz, true, $13, $14, $15, now())`,
          [
            messageUuid,
            context.tenantId,
            account.id,
            messageId,
            threadKey,
            account.email,
            to,
            cc,
            bcc,
            subject,
            body,
            sentAt,
            storedAttachments.length > 0,
            dsnRequested,
            mdnRequested,
            htmlBody || null,
          ],
        );
      }

      if (draftReused) {
        // 草稿附件在保存阶段就挂在草稿行上：发送成功后按本次实际附件重建，避免重复行
        await client.query(
          "delete from mail_attachments where message_id = $1 and tenant_id = $2",
          [localId, context.tenantId],
        );
      }

      for (const stored of storedAttachments) {
        await client.query(
          `insert into mail_attachments
             (tenant_id, message_id, filename, storage_key, mime, size_bytes, sha256)
           values ($1, $2, $3, $4, $5, $6, $7)`,
          [
            context.tenantId,
            localId,
            stored.item.filename,
            stored.key,
            stored.item.mime,
            stored.item.bytes?.byteLength ?? stored.item.sizeBytes ?? 0,
            stored.item.sha256,
          ],
        );
      }

      let target: { accountId: string; contactId: string | null } | null = null;
      if (input.crmAccountId) {
        target = { accountId: input.crmAccountId, contactId: input.crmContactId || null };
      } else {
        target = await findCrmTarget(client, [...to, ...cc, ...bcc]);
      }

      if (target) {
        archived = await archiveInteraction(client, context, {
          messageId: localId,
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
            [target.accountId, target.contactId, context.userId, localId, context.tenantId],
          );
        }
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: account.department_id,
        action: "mail.sent",
        targetType: "mail_message",
        targetId: localId,
        payload: {
          accountEmail: account.email,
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

      return localId;
    });
  } catch (error) {
    log("error", "mail_persist_failed", {
      message_id: messageId,
      error: errorMessage(error),
    });
    return {
      persisted: false,
      persistedId: "",
      message: "邮件已发送，但本地留档失败，请勿重复发送",
      archived: false,
      failedAttachments,
    };
  }

  const notes: string[] = ["邮件已发送"];
  if (failedAttachments.length > 0) {
    notes.push(`以下附件留档失败：${failedAttachments.join("、")}`);
  }
  if (!archived) {
    notes.push("未匹配到可写客户，未写入联系记录");
  }
  return {
    persisted: true,
    persistedId,
    message: notes.join("；"),
    archived,
    failedAttachments,
  };
}
