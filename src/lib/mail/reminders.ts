/**
 * 未回复提醒：扫描超过 24 小时未回复的客户邮件，按邮件去重后推送一次。
 *
 * - 只由后台 runner 以 owner 连接执行；
 * - 判定条件与邮件中心「待回复」文件夹完全一致（见 unreplied.ts）；
 * - 同一封邮件只提醒一次；回复后邮件自然退出未回复列表，不再提醒。
 */

import type { Client } from "pg";

import { errorMessage, log } from "@/lib/logger";
import { notifyMailUnreplied } from "@/lib/notifications/events";

import { unrepliedMailCondition } from "./unreplied";

const REMINDER_BATCH_LIMIT = 20;

interface UnrepliedRow {
  id: string;
  subject: string | null;
  from_addr: string | null;
  received_at: Date;
  account_email: string;
  crm_account_name: string | null;
}

export interface MailReminderSummary {
  detected: number;
  reminded: number;
}

export async function remindUnrepliedMail(owner: Client): Promise<MailReminderSummary> {
  const { rows } = await owner.query<UnrepliedRow>(
    `select m.id, m.subject, m.from_addr,
            coalesce(m.received_at, m.created_at) as received_at,
            a.email as account_email,
            ca.name as crm_account_name
       from mail_messages m
       join mail_accounts a on a.id = m.account_id
       left join crm_accounts ca on ca.id = m.crm_account_id
      where ${unrepliedMailCondition("m")}
        and not exists (
          select 1 from mail_reply_reminders r where r.message_id = m.id
        )
      order by coalesce(m.received_at, m.created_at) asc
      limit $1`,
    [REMINDER_BATCH_LIMIT],
  );

  if (rows.length === 0) {
    return { detected: 0, reminded: 0 };
  }

  const inserted = await owner.query<{ message_id: string }>(
    `insert into mail_reply_reminders (tenant_id, account_id, message_id)
     select m.tenant_id, m.account_id, m.id
       from mail_messages m
      where m.id = any($1::uuid[])
     on conflict (tenant_id, message_id) do nothing
     returning message_id`,
    [rows.map((row) => row.id)],
  );
  const freshIds = new Set(inserted.rows.map((row) => row.message_id));
  const fresh = rows.filter((row) => freshIds.has(row.id));
  if (fresh.length === 0) {
    return { detected: rows.length, reminded: 0 };
  }

  try {
    await notifyMailUnreplied({
      items: fresh.map((row) => ({
        subject: row.subject?.trim() || "(无主题)",
        fromAddr: row.from_addr ?? "",
        accountEmail: row.account_email,
        crmAccountName: row.crm_account_name?.trim() || "",
        receivedAt: row.received_at.toISOString(),
      })),
    });
  } catch (error) {
    // 投递异常时撤销去重标记，下一轮可重试
    await owner
      .query("delete from mail_reply_reminders where message_id = any($1::uuid[])", [
        fresh.map((row) => row.id),
      ])
      .catch(() => undefined);
    log("warn", "mail_reply_reminder_failed", { error: errorMessage(error) });
    return { detected: rows.length, reminded: 0 };
  }

  log("info", "mail_reply_reminder_sent", { count: fresh.length });
  return { detected: rows.length, reminded: fresh.length };
}
