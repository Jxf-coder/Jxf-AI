/**
 * 邮件变更事件（P3）：落库事务内 `pg_notify`，提交时投递、回滚不投递。
 *
 * - 事件只带 tenantId / accountId / kind / inserted，不含主题、正文、地址；
 * - 由 GET /api/mail/events 的共享 LISTEN 连接消费，按租户分发给 SSE 订阅者。
 */

import type { PoolClient } from "pg";

export const MAIL_CHANGE_CHANNEL = "mail_change";

export type MailChangeKind = "sync" | "read" | "move" | "delete";

export interface MailChangePayload {
  tenantId: string;
  accountId: string;
  kind: MailChangeKind;
  /** 本次变更涉及的邮件数（只用于前端判断「有新内容」，不含任何内容字段） */
  inserted: number;
}

/** 在写事务内广播一条邮件变更；PostgreSQL 会在事务提交时才真正投递 */
export async function notifyMailChange(
  client: PoolClient,
  payload: MailChangePayload,
): Promise<void> {
  await client.query("select pg_notify($1, $2)", [
    MAIL_CHANGE_CHANNEL,
    JSON.stringify({
      tenantId: payload.tenantId,
      accountId: payload.accountId,
      kind: payload.kind,
      inserted: Math.max(0, Math.floor(payload.inserted)),
    }),
  ]);
}

/**
 * 按邮件 id 反查所属邮箱并发事件。
 * 调用时机要求邮件仍存在（删除场景需在 delete 之前调用）。
 */
export async function notifyMailChangeForMessages(
  client: PoolClient,
  tenantId: string,
  ids: string[],
  kind: MailChangeKind,
): Promise<void> {
  if (ids.length === 0) {
    return;
  }
  const { rows } = await client.query<{ account_id: string; count: number }>(
    `select account_id, count(*)::int as count
       from mail_messages
      where tenant_id = $1 and id = any ($2::uuid[])
      group by account_id`,
    [tenantId, ids],
  );
  for (const row of rows) {
    await notifyMailChange(client, {
      tenantId,
      accountId: row.account_id,
      kind,
      inserted: Number(row.count ?? 0),
    });
  }
}
