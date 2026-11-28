/**
 * 自动回复（后台 runner 使用）。
 *
 * - 每个发件邮箱一份配置，默认关闭；开启后按时间段（工作时间外 / 始终 / 日期区间）生效；
 * - 只回复最近入库的来信，同一封来信只回一次，同一发件人在冷却窗口内只回一次；
 * - 不回黑名单、自身地址、系统退信地址，也不回自动回复/邮件列表来信，避免双方机器人循环；
 * - 与后台收信一致：owner 连接挑配置，落库仍走 jxf_app + 邮箱所有者上下文，网络调用都在事务之外。
 */

import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import { auditInTx } from "@/lib/audit";
import {
  listActiveMemberships,
  resolveUserContextForMembership,
  withUserContext,
  type UserContext,
} from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";
import { archiveInteraction, findCrmTarget } from "@/lib/mail/archive";
import { readMailAttachment } from "@/lib/mail/attachments";
import { matchesMailBlocklist } from "@/lib/mail/blocklist";
import { sendSmtpMail } from "@/lib/mail/connection";
import { assertPublicMailHost } from "@/lib/mail/security";
import { buildSignatureHtml, buildSignatureUrlHtml, normalizeSignatureImageUrl, signatureImageCid } from "@/lib/mail/signature";
import { decryptSecret } from "@/lib/settings/crypto";

/** 单轮最多处理的邮箱数；每个邮箱最多回复几封，避免刚开启时瞬间群发 */
const MAX_ACCOUNTS_PER_TICK = 5;
const MAX_REPLIES_PER_ACCOUNT = 5;
/** 只回复最近两天的来信，过期邮件不自动回复 */
const CANDIDATE_WINDOW = "2 days";

/** 系统地址不回复：退信、postmaster、no-reply 之类 */
const SYSTEM_SENDER = /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounces?|notifications?)@/i;
const BULK_PRECEDENCE = new Set(["bulk", "junk", "list", "auto_reply"]);

type ScheduleMode = "off_hours" | "always" | "date_range";

interface ConfigRow {
  account_id: string;
  department_id: string;
  owner_user_id: string | null;
  email: string;
  display_name: string | null;
  username: string;
  smtp_host: string;
  smtp_port: number;
  schedule_mode: ScheduleMode;
  subject: string;
  body: string;
  include_signature: boolean;
  cooldown_hours: number;
  in_window: boolean;
}

interface CandidateRow {
  id: string;
  message_id: string;
  thread_key: string | null;
  from_addr: string | null;
  subject: string | null;
  body_text: string | null;
  received_at: Date;
  raw_headers: unknown;
}

interface PreparedReply {
  dbId: string;
  inboundMessageId: string;
  fromAddr: string;
  subject: string;
  text: string;
  threadKey: string | null;
  receivedAt: string;
}

interface ClaimedReply extends PreparedReply {
  sentMessageId: string;
  sentAt: string;
}

export interface AutoReplySummary {
  /** 本轮生效中的自动回复配置数 */
  considered: number;
  replied: number;
  skipped: number;
  failed: number;
}

function timezone(): string {
  const value = process.env.MAIL_AUTO_REPLY_TIMEZONE?.trim();
  return value && value.length <= 64 ? value : "Asia/Shanghai";
}

function headerValue(headers: string[], name: string): string | null {
  const prefix = `${name}:`;
  for (const line of headers) {
    if (line.toLowerCase().startsWith(prefix)) {
      return line.slice(prefix.length).trim().toLowerCase();
    }
  }
  return null;
}

/** 是否应该跳过这封来信：自身地址、系统地址、黑名单、自动回复与邮件列表 */
function shouldSkipSender(input: {
  fromAddr: string | null;
  accountEmail: string;
  patterns: string[];
  rawHeaders: unknown;
}): boolean {
  const from = input.fromAddr?.trim().toLowerCase() ?? "";
  if (!from.includes("@")) {
    return true;
  }
  if (from === input.accountEmail.trim().toLowerCase()) {
    return true;
  }
  if (SYSTEM_SENDER.test(from)) {
    return true;
  }
  if (matchesMailBlocklist(from, input.patterns)) {
    return true;
  }

  const headers = Array.isArray(input.rawHeaders)
    ? input.rawHeaders.filter((line): line is string => typeof line === "string")
    : [];
  const autoSubmitted = headerValue(headers, "auto-submitted");
  if (autoSubmitted && autoSubmitted !== "no") {
    return true;
  }
  const precedence = headerValue(headers, "precedence");
  if (precedence && BULK_PRECEDENCE.has(precedence)) {
    return true;
  }
  // 邮件列表公告同样不自动回复，否则容易给对方列表刷屏
  return Boolean(headerValue(headers, "list-id"));
}

async function selectConfigs(owner: Client): Promise<ConfigRow[]> {
  const { rows } = await owner.query<ConfigRow>(
    `select r.account_id, a.department_id, a.owner_user_id, a.email, a.display_name,
            a.username, a.smtp_host, a.smtp_port,
            r.schedule_mode, r.subject, r.body, r.include_signature, r.cooldown_hours,
            case r.schedule_mode
              when 'always' then true
              when 'off_hours' then
                case when r.work_start <= r.work_end
                  then not ((now() at time zone $1::text)::time >= r.work_start
                        and (now() at time zone $1::text)::time < r.work_end)
                  else ((now() at time zone $1::text)::time >= r.work_end
                        and (now() at time zone $1::text)::time < r.work_start)
                end
              when 'date_range' then
                r.range_start is not null and r.range_end is not null
                and now() between r.range_start and r.range_end
              else false
            end as in_window
       from mail_auto_replies r
       join mail_accounts a on a.id = r.account_id
      where r.enabled
        and a.status = 'active'
        and a.owner_user_id is not null
      order by r.updated_at asc
      limit $2`,
    [timezone(), MAX_ACCOUNTS_PER_TICK],
  );
  return rows;
}

interface PreparedAccount {
  context: UserContext;
  config: ConfigRow;
  secret: string;
  smtpHost: string;
  /** 发信端口：SSRF 校验必须带端口，测试白名单按 host:port 精确匹配 */
  smtpPort: number;
  signatureText: string;
  signatureImageKey: string | null;
  /** 公网图片地址：填了就按远程图片引用，邮件里不带图片部件 */
  signatureImageUrl: string;
  /** 签名图片原始文件名与类型：内嵌图必须带文件名，否则客户端会列为 noname 附件 */
  signatureImageName: string;
  signatureImageMime: string;
  replies: PreparedReply[];
}

/**
 * 事务内准备：确认配置仍有效、取凭据、挑出来信并组装回复正文。
 * 不在事务内做 DNS/存储/SMTP 调用。
 */
async function prepareAccount(
  ownerUserId: string,
  config: ConfigRow,
): Promise<PreparedAccount | null> {
  const memberships = await listActiveMemberships(ownerUserId);
  const membership =
    memberships.find((item) => item.departmentId === config.department_id) ??
    memberships.find((item) => item.level === "L1") ??
    memberships[0];
  if (!membership) {
    return null;
  }
  const context = await resolveUserContextForMembership(ownerUserId, membership.id);
  if (!context.accessLevel) {
    return null;
  }

  const prepared = await withUserContext(context, async (client) => {
    const rule = await client.query<{
      enabled: boolean;
      subject: string;
      body: string;
      include_signature: boolean;
      cooldown_hours: number;
    }>(
      `select enabled, subject, body, include_signature, cooldown_hours
         from mail_auto_replies
        where account_id = $1 and tenant_id = $2`,
      [config.account_id, context.tenantId],
    );
    const ruleRow = rule.rows[0];
    if (!ruleRow?.enabled) {
      return null;
    }

    const account = await client.query<{
      id: string;
      department_id: string;
      email: string;
      display_name: string | null;
      username: string;
      smtp_host: string;
      smtp_port: number;
      status: string;
      secret_enc: string | null;
    }>(
      `select a.id, a.department_id, a.email, a.display_name, a.username,
              a.smtp_host, a.smtp_port, a.status,
              app.mail_account_secret(a.id) as secret_enc
         from mail_accounts a
        where a.id = $1 and a.tenant_id = $2`,
      [config.account_id, context.tenantId],
    );
    const accountRow = account.rows[0];
    if (!accountRow || accountRow.status !== "active" || !accountRow.secret_enc) {
      return null;
    }
    const secret = decryptSecret(accountRow.secret_enc);
    if (!secret) {
      return null;
    }

    const blocklist = await client.query<{ pattern: string }>(
      "select lower(pattern) as pattern from mail_blocklist where tenant_id = $1",
      [context.tenantId],
    );
    const patterns = blocklist.rows.map((row) => row.pattern);

    const candidates = await client.query<CandidateRow>(
      `select m.id, m.message_id, m.thread_key, m.from_addr, m.subject, m.body_text,
              coalesce(m.received_at, m.created_at) as received_at, m.raw_headers
         from mail_messages m
        where m.tenant_id = $1
          and m.account_id = $2
          and m.direction = 'in'
          and m.folder = 'inbox'
          and coalesce(m.received_at, m.created_at) > now() - $3::interval
          and not exists (
            select 1 from mail_auto_reply_log l
             where l.tenant_id = m.tenant_id
               and l.account_id = m.account_id
               and l.inbound_message_id = m.message_id
          )
        order by coalesce(m.received_at, m.created_at) asc
        limit $4`,
      [context.tenantId, config.account_id, CANDIDATE_WINDOW, MAX_REPLIES_PER_ACCOUNT],
    );

    let signatureText = "";
    let signatureImageKey: string | null = null;
    let signatureImageUrl = "";
    let signatureImageName = "";
    let signatureImageMime = "";
    if (ruleRow.include_signature) {
      const signature = await client.query<{
        content: string;
        image_storage_key: string | null;
        image_name: string | null;
        image_mime: string | null;
        image_url: string | null;
      }>(
        `select content, image_storage_key, image_name, image_mime, image_url
           from mail_signatures
          where tenant_id = $1 and user_id = $2 and is_default
            and (account_id = $3 or account_id is null)
          order by (account_id is not null) desc, updated_at desc
          limit 1`,
        [context.tenantId, ownerUserId, config.account_id],
      );
      signatureText = signature.rows[0]?.content?.trim() ?? "";
      signatureImageKey = signature.rows[0]?.image_storage_key ?? null;
      signatureImageUrl = signature.rows[0]?.image_url ?? "";
      signatureImageName = signature.rows[0]?.image_name ?? "";
      signatureImageMime = signature.rows[0]?.image_mime ?? "";
    }

    const body = ruleRow.body.trim();
    const replies: PreparedReply[] = [];
    if (body) {
      for (const row of candidates.rows) {
        if (
          shouldSkipSender({
            fromAddr: row.from_addr,
            accountEmail: accountRow.email,
            patterns,
            rawHeaders: row.raw_headers,
          })
        ) {
          continue;
        }
        replies.push({
          dbId: randomUUID(),
          inboundMessageId: row.message_id,
          fromAddr: (row.from_addr ?? "").trim().toLowerCase(),
          subject: ruleRow.subject.trim() || "已收到您的邮件",
          text: [body, signatureText].filter(Boolean).join("\n\n"),
          threadKey: row.thread_key?.trim() || row.message_id,
          receivedAt: row.received_at.toISOString(),
        });
      }
    }

    return {
      secret,
      smtpHost: accountRow.smtp_host,
      smtpPort: accountRow.smtp_port,
      displayName: accountRow.display_name,
      email: accountRow.email,
      cooldownHours: ruleRow.cooldown_hours,
      signatureText,
      signatureImageKey,
      signatureImageUrl,
      signatureImageName,
      signatureImageMime,
      replies,
    };
  });

  if (!prepared) {
    return null;
  }

  return {
    context,
    config: {
      ...config,
      smtp_host: prepared.smtpHost,
      smtp_port: prepared.smtpPort,
      cooldown_hours: prepared.cooldownHours,
    },
    secret: prepared.secret,
    smtpHost: prepared.smtpHost,
    smtpPort: prepared.smtpPort,
    signatureText: prepared.signatureText,
    signatureImageKey: prepared.signatureImageKey,
    signatureImageUrl: prepared.signatureImageUrl,
    signatureImageName: prepared.signatureImageName,
    signatureImageMime: prepared.signatureImageMime,
    replies: prepared.replies,
  };
}

/** 抢占并在事务外发送；抢占失败说明同一封来信已回复过，直接跳过 */
async function claimAndSend(prepared: PreparedAccount, ownerUserId: string): Promise<{
  sent: ClaimedReply[];
  skipped: number;
  failed: number;
}> {
  const smtpHost = await assertPublicMailHost(prepared.smtpHost, prepared.smtpPort);
  // 公网图片地址优先：邮件里不带图片部件，收件端不会把签名图列成附件
  const signatureUrl = normalizeSignatureImageUrl(prepared.signatureImageUrl);
  const signatureImage =
    !signatureUrl && prepared.signatureImageKey
      ? await readMailAttachment(prepared.signatureImageKey)
          .then((object) => ({ bytes: object.body, mime: object.contentType || "image/png" }))
          .catch(() => null)
      : null;

  const claimed = await withUserContext(prepared.context, async (client) => {
    // 与交互式/群发保持一致：硬退信或人工抑制的地址不再自动回复
    const recipients = [...new Set(prepared.replies.map((reply) => reply.fromAddr.toLowerCase()))];
    const suppressed = await client.query<{ email: string }>(
      `select email from mail_suppressions
        where tenant_id = $1 and email = any($2::text[])`,
      [prepared.context.tenantId, recipients],
    );
    const blocked = new Set(suppressed.rows.map((row) => row.email));

    const accepted: PreparedReply[] = [];
    for (const reply of prepared.replies) {
      if (blocked.has(reply.fromAddr.toLowerCase())) {
        continue;
      }
      const result = await client.query<{ ok: boolean }>(
        "select app.claim_mail_auto_reply($1, $2, $3, $4) as ok",
        [prepared.config.account_id, reply.inboundMessageId, reply.fromAddr, prepared.config.cooldown_hours],
      );
      if (result.rows[0]?.ok) {
        accepted.push(reply);
      }
    }
    return accepted;
  });

  const sent: ClaimedReply[] = [];
  const failedInboundIds: string[] = [];
  for (const reply of claimed) {
    try {
      // 每封自动回复用独立的 Content-ID，HTML 引用与 MIME 头必须完全一致
      const signatureCid = signatureImage
        ? signatureImageCid(prepared.config.email.split("@")[1] ?? "")
        : "";
      // 内嵌图必须带文件名：缺名时客户端会把签名图额外列为 noname 附件
      const signatureFilename = signatureImage
        ? (prepared.signatureImageName || "").replace(/[\\/\r\n"]/g, "_").trim().slice(0, 120) ||
          `signature.${((prepared.signatureImageMime || signatureImage.mime).split("/")[1] || "png").replace(/[^a-z0-9]/gi, "") || "png"}`
        : "";
      const message = await sendSmtpMail(
        {
          host: smtpHost,
          port: prepared.config.smtp_port,
          username: prepared.config.username,
          secret: prepared.secret,
        },
        {
          fromName: prepared.config.display_name ?? undefined,
          from: prepared.config.email,
          to: [reply.fromAddr],
          subject: reply.subject,
          // 同交互式发信：带内嵌签名图时只发 HTML，避免 related 被套进 alternative
          // 导致客户端把签名图额外列为附件；公网图片地址可以同时带 text/plain
          text: signatureImage ? "" : reply.text,
          html: signatureUrl
            ? buildSignatureUrlHtml(reply.text, signatureUrl)
            : signatureImage
              ? buildSignatureHtml(reply.text, signatureCid)
              : undefined,
          attachments: signatureImage
            ? [
                {
                  // 内嵌图必须同时有 cid 与文件名，缺名会客户端列为 noname 附件
                  filename: signatureFilename,
                  content: Buffer.from(signatureImage.bytes),
                  contentType: signatureImage.mime,
                  cid: signatureCid,
                  contentDisposition: "inline" as const,
                },
              ]
            : undefined,
          autoReply: true,
        },
      );
      const sentMessageId =
        message.messageId && message.messageId.length <= 998
          ? message.messageId
          : `auto-reply-${reply.dbId}@local`;
      sent.push({ ...reply, sentMessageId, sentAt: new Date().toISOString() });
    } catch (error) {
      failedInboundIds.push(reply.inboundMessageId);
      log("warn", "mail_auto_reply_send_failed", {
        account_id: prepared.config.account_id,
        error: errorMessage(error),
      });
    }
  }

  if (sent.length > 0) {
    try {
      await withUserContext(prepared.context, async (client) => {
        for (const reply of sent) {
          const inserted = await client.query<{ id: string }>(
            `insert into mail_messages
               (id, tenant_id, account_id, message_id, thread_key, direction, folder, from_addr,
                to_addrs, cc_addrs, bcc_addrs, subject, body_text, sent_at, is_read,
                has_attachments, created_at)
             values ($1, $2, $3, $4, $5, 'out', 'sent', $6, $7::text[], '{}'::text[], '{}'::text[],
                     $8, $9, $10::timestamptz, true, $11, now())
             on conflict (tenant_id, account_id, message_id) do nothing
             returning id`,
            [
              reply.dbId,
              prepared.context.tenantId,
              prepared.config.account_id,
              reply.sentMessageId,
              reply.threadKey,
              prepared.config.email,
              [reply.fromAddr],
              reply.subject,
              reply.text,
              reply.sentAt,
              Boolean(signatureImage),
            ],
          );
          const messageDbId = inserted.rows[0]?.id;
          if (!messageDbId) {
            continue;
          }

          const target = await findCrmTarget(client, [reply.fromAddr]);
          if (target) {
            const archived = await archiveInteraction(client, prepared.context, {
              messageId: messageDbId,
              crmAccountId: target.accountId,
              crmContactId: target.contactId,
              direction: "out",
              subject: reply.subject,
              content: reply.text,
              occurredAt: reply.sentAt,
            });
            if (archived) {
              await client.query(
                `update mail_messages
                    set crm_account_id = $1, crm_contact_id = $2, claimed_at = now(), claimed_by = $3
                  where id = $4 and tenant_id = $5`,
                [target.accountId, target.contactId, ownerUserId, messageDbId, prepared.context.tenantId],
              );
            }
          }

          await auditInTx(client, prepared.context, {
            actorUserId: ownerUserId,
            departmentId: prepared.config.department_id,
            action: "mail.auto_replied",
            targetType: "mail_message",
            targetId: messageDbId,
            payload: {
              accountEmail: prepared.config.email,
              to: reply.fromAddr,
              inboundMessageId: reply.inboundMessageId,
              subject: reply.subject,
              includeSignature: Boolean(signatureImage) || Boolean(prepared.signatureText),
            },
          });
        }
      });
    } catch (error) {
      log("warn", "mail_auto_reply_persist_failed", {
        account_id: prepared.config.account_id,
        error: errorMessage(error),
      });
    }
  }

  // 发送失败的来信释放抢占，下一轮还能重试
  if (failedInboundIds.length > 0) {
    try {
      await withUserContext(prepared.context, async (client) => {
        for (const inboundId of failedInboundIds) {
          await client.query("select app.release_mail_auto_reply($1, $2)", [
            prepared.config.account_id,
            inboundId,
          ]);
        }
      });
    } catch (error) {
      log("warn", "mail_auto_reply_release_failed", {
        account_id: prepared.config.account_id,
        error: errorMessage(error),
      });
    }
  }

  return {
    sent,
    skipped: prepared.replies.length - claimed.length,
    failed: failedInboundIds.length,
  };
}

export async function runMailAutoReplyTick(owner: Client): Promise<AutoReplySummary> {
  const summary: AutoReplySummary = { considered: 0, replied: 0, skipped: 0, failed: 0 };
  const configs = await selectConfigs(owner);

  for (const config of configs) {
    if (!config.owner_user_id) {
      continue;
    }
    // 不在生效时间段内：整体跳过，连候选邮件都不查
    if (!config.in_window) {
      summary.skipped += 1;
      continue;
    }
    summary.considered += 1;

    try {
      const prepared = await prepareAccount(config.owner_user_id, config);
      if (!prepared || prepared.replies.length === 0) {
        summary.skipped += 1;
        continue;
      }
      const result = await claimAndSend(prepared, config.owner_user_id);
      summary.replied += result.sent.length;
      summary.skipped += result.skipped;
      summary.failed += result.failed;
    } catch (error) {
      summary.failed += 1;
      log("warn", "mail_auto_reply_failed", {
        account_id: config.account_id,
        error: errorMessage(error),
      });
    }
  }

  return summary;
}
