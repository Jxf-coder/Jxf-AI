/**
 * 定时发信后台任务（runner 使用）。
 *
 * - 写邮件选择「定时发信」时，邮件落在 mail_messages.folder = 'outbox'，并写入 scheduled_at；
 * - runner 用 owner 连接挑选到期的 outbox 行，再用发信人上下文走 sendMailCore，
 *   发信、抑制、留档、附件复用与客户归档全部复用既有逻辑；
 * - 附件在计划阶段就落盘，storage_key 记录在 outbox_attachments，发送时直接复用，不重复上传；
 * - 抢占用 outbox_attempts 做乐观版本；失败后延迟 10 分钟重试，连续 3 次失败移入垃圾箱并记录原因。
 */

import type { Client } from "pg";

import {
  listActiveMemberships,
  resolveUserContextForMembership,
  withUserContext,
  type UserContext,
} from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";
import { readMailAttachment } from "@/lib/mail/attachments";
import { loadMailSecret, loadSendAccount, sendMailCore } from "@/lib/mail/send";

const MAX_OUTBOX_PER_TICK = 5;
const RETRY_DELAY_MINUTES = 10;
const MAX_ATTEMPTS = 3;

export interface OutboxTickSummary {
  /** 本轮领取到的定时邮件数 */
  picked: number;
  sent: number;
  failed: number;
  /** 失败后已重新排期、等待重试的数量 */
  deferred: number;
}

interface OutboxRow {
  id: string;
  tenant_id: string;
  account_id: string;
  department_id: string;
  created_by: string;
  thread_key: string | null;
  to_addrs: string[];
  cc_addrs: string[];
  bcc_addrs: string[];
  subject: string | null;
  body_text: string | null;
  body_html: string | null;
  dsn_requested: boolean;
  mdn_requested: boolean;
  signature_id: string | null;
  outbox_attachments: unknown;
  outbox_attempts: number;
  crm_account_id: string | null;
  crm_contact_id: string | null;
}

interface OutboxAttachment {
  filename: string;
  mime: string;
  sha256: string;
  sizeBytes: number;
  storageKey: string;
}

/** 计划阶段写入的附件清单；结构不合法时按空列表处理，不阻塞发信 */
function parseAttachments(raw: unknown): OutboxAttachment[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: OutboxAttachment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const row = item as Record<string, unknown>;
    const storageKey = typeof row.storageKey === "string" ? row.storageKey.trim() : "";
    const filename = typeof row.filename === "string" ? row.filename.trim() : "";
    if (!storageKey || !filename) {
      continue;
    }
    result.push({
      filename,
      storageKey,
      mime: typeof row.mime === "string" && row.mime ? row.mime : "application/octet-stream",
      sha256: typeof row.sha256 === "string" ? row.sha256 : "",
      sizeBytes: typeof row.sizeBytes === "number" && Number.isFinite(row.sizeBytes) ? row.sizeBytes : 0,
    });
  }
  return result;
}

async function resolveCreatorContext(
  createdBy: string,
  departmentId: string | null,
): Promise<UserContext | null> {
  const memberships = await listActiveMemberships(createdBy);
  const membership =
    (departmentId ? memberships.find((item) => item.departmentId === departmentId) : undefined) ??
    memberships.find((item) => item.level === "L1") ??
    memberships[0];
  if (!membership) {
    return null;
  }
  const context = await resolveUserContextForMembership(createdBy, membership.id);
  return context.accessLevel ? context : null;
}

async function selectDueOutbox(owner: Client): Promise<OutboxRow[]> {
  const { rows } = await owner.query<OutboxRow>(
    `select m.id, m.tenant_id, m.account_id, a.department_id, m.created_by, m.thread_key,
            m.to_addrs, m.cc_addrs, m.bcc_addrs, m.subject, m.body_text, m.body_html,
            m.dsn_requested, m.mdn_requested, m.signature_id, m.outbox_attachments,
            m.outbox_attempts, m.crm_account_id, m.crm_contact_id
       from mail_messages m
       join mail_accounts a on a.id = m.account_id
      where m.folder = 'outbox'
        and m.direction = 'out'
        and m.created_by is not null
        and m.scheduled_at is not null
        and m.scheduled_at <= now()
      order by m.scheduled_at
      limit $1`,
    [MAX_OUTBOX_PER_TICK],
  );
  return rows;
}

/** 条件更新抢占：outbox_attempts 作为乐观版本，避免多进程重复发送 */
async function claimOutbox(owner: Client, row: OutboxRow): Promise<boolean> {
  const result = await owner.query(
    `update mail_messages
        set outbox_attempts = outbox_attempts + 1
      where id = $1
        and folder = 'outbox'
        and scheduled_at is not null
        and outbox_attempts = $2`,
    [row.id, row.outbox_attempts],
  );
  return (result.rowCount ?? 0) > 0;
}

async function markFailed(
  owner: Client,
  row: OutboxRow,
  reason: string,
): Promise<"deferred" | "failed"> {
  const attempts = row.outbox_attempts + 1;
  if (attempts >= MAX_ATTEMPTS) {
    await owner.query(
      `update mail_messages
          set folder = 'trash', scheduled_at = null, outbox_error = $2
        where id = $1 and folder = 'outbox'`,
      [row.id, reason.slice(0, 500)],
    );
    return "failed";
  }
  await owner.query(
    `update mail_messages
        set scheduled_at = now() + make_interval(mins => $2), outbox_error = $3
      where id = $1 and folder = 'outbox'`,
    [row.id, RETRY_DELAY_MINUTES, reason.slice(0, 500)],
  );
  return "deferred";
}

async function processOutbox(owner: Client, row: OutboxRow): Promise<"sent" | "failed" | "deferred"> {
  if (!(await claimOutbox(owner, row))) {
    return "deferred";
  }

  const context = await resolveCreatorContext(row.created_by, row.department_id);
  if (!context) {
    await owner.query(
      `update mail_messages
          set folder = 'trash', scheduled_at = null, outbox_error = '发送人已失去有效任用，定时邮件未发送'
        where id = $1 and folder = 'outbox'`,
      [row.id],
    );
    return "failed";
  }

  try {
    const prepared = await withUserContext(context, async (client) => {
      const account = await loadSendAccount(client, context, row.account_id);
      const secret = await loadMailSecret(client, account.id);
      const signature = row.signature_id
        ? await client.query<{
            image_storage_key: string | null;
            image_mime: string | null;
            image_name: string | null;
            image_url: string | null;
          }>(
            `select image_storage_key, image_mime, image_name, image_url
               from mail_signatures
              where id = $1 and tenant_id = $2 and user_id = $3`,
            [row.signature_id, context.tenantId, row.created_by],
          )
        : { rows: [] };
      return { account, secret, signature: signature.rows[0] ?? null };
    });

    const attachments = [];
    for (const item of parseAttachments(row.outbox_attachments)) {
      // 附件在计划阶段已落盘，这里只读取字节用于 SMTP，元数据继续复用 storage_key
      const object = await readMailAttachment(item.storageKey);
      attachments.push({
        filename: item.filename,
        mime: item.mime,
        sha256: item.sha256,
        storageKey: item.storageKey,
        sizeBytes: item.sizeBytes,
        bytes: object.body,
      });
    }

    await sendMailCore({
      context,
      account: prepared.account,
      secret: prepared.secret,
      to: row.to_addrs,
      cc: row.cc_addrs,
      bcc: row.bcc_addrs,
      subject: row.subject ?? "",
      body: row.body_text ?? "",
      bodyHtml: row.body_html ?? "",
      replyTo: "",
      signature: prepared.signature,
      signatureId: row.signature_id ?? "",
      attachments,
      dsnRequested: row.dsn_requested,
      mdnRequested: row.mdn_requested,
      threadKey: row.thread_key,
      draft: { id: row.id, account_id: row.account_id },
      crmAccountId: row.crm_account_id ?? "",
      crmContactId: row.crm_contact_id ?? "",
    });

    // 发送成功时该行已被 sendMailCore 原地转为 sent；这里只清理计划字段
    await owner.query(
      `update mail_messages
          set scheduled_at = null, outbox_attachments = null, outbox_error = null
        where id = $1`,
      [row.id],
    );
    return "sent";
  } catch (error) {
    const reason = errorMessage(error) || "定时发信失败";
    const state = await markFailed(owner, row, reason);
    log("warn", "mail_outbox_send_failed", {
      message_id: row.id,
      account_id: row.account_id,
      attempts: row.outbox_attempts + 1,
      state,
      error: reason,
    });
    return state;
  }
}

/** 后台轮询入口：由 ops-runner 周期调用 */
export async function runMailOutboxTick(owner: Client): Promise<OutboxTickSummary> {
  const summary: OutboxTickSummary = { picked: 0, sent: 0, failed: 0, deferred: 0 };

  const rows = await selectDueOutbox(owner);
  for (const row of rows) {
    summary.picked += 1;
    try {
      const state = await processOutbox(owner, row);
      if (state === "sent") {
        summary.sent += 1;
      } else if (state === "failed") {
        summary.failed += 1;
      } else {
        summary.deferred += 1;
      }
    } catch (error) {
      summary.failed += 1;
      log("warn", "mail_outbox_tick_failed", {
        message_id: row.id,
        error: errorMessage(error),
      });
    }
  }
  return summary;
}
