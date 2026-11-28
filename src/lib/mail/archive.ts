/**
 * 邮件与 CRM 的衔接：按邮箱地址匹配客户/联系人，并写入联系记录。
 *
 * 供交互式发信、认领、IMAP 同步（含后台同步）共用；
 * 只依赖数据库连接与用户上下文，不涉及任何 Next.js 运行时或网络调用。
 */

import type { PoolClient } from "pg";

import type { UserContext } from "@/lib/db/user-context";

export async function findCrmTarget(
  client: PoolClient,
  addresses: string[],
): Promise<{ accountId: string; contactId: string | null } | null> {
  const lowered = [...new Set(addresses.map((item) => item.toLowerCase()).filter(Boolean))];
  if (lowered.length === 0) {
    return null;
  }
  const contact = await client.query<{ id: string; account_id: string }>(
    // 合并后源档案已归档：留在源档案上的重复联系人不能继续命中，
    // 否则新邮件会归到已归档客户，联系记录也不会出现在主档案时间线里。
    `select c.id, c.account_id
       from crm_contacts c
       join crm_accounts a on a.id = c.account_id
      where lower(c.email) = any ($1::text[])
        and a.archived_at is null
      order by c.created_at desc
      limit 1`,
    [lowered],
  );
  if (contact.rows[0]) {
    return { accountId: contact.rows[0].account_id, contactId: contact.rows[0].id };
  }
  const account = await client.query<{ id: string }>(
    `select id
       from crm_accounts
      where lower(email) = any ($1::text[])
        and archived_at is null
      order by created_at desc
      limit 1`,
    [lowered],
  );
  if (account.rows[0]) {
    return { accountId: account.rows[0].id, contactId: null };
  }
  return null;
}

/** 写入联系记录；无写权限时回滚到保存点，不影响邮件本身已落库 */
export async function archiveInteraction(
  client: PoolClient,
  context: UserContext,
  input: {
    messageId: string;
    crmAccountId: string;
    crmContactId: string | null;
    direction: "in" | "out";
    subject: string;
    content: string;
    occurredAt: string | null;
  },
): Promise<boolean> {
  const account = await client.query<{
    department_id: string;
    owner_user_id: string | null;
  }>("select department_id, owner_user_id from crm_accounts where id = $1 and archived_at is null", [
    input.crmAccountId,
  ]);
  const row = account.rows[0];
  if (!row) {
    return false;
  }

  await client.query("savepoint mail_archive");
  try {
    await client.query(
      `insert into crm_interactions
         (tenant_id, department_id, account_id, contact_id, owner_user_id,
          purpose, direction, channel, occurred_at, subject, content,
          mail_message_id, created_by)
       values ($1, $2, $3, $4, $5, '邮件', $6, 'mail', $7::timestamptz, $8, $9, $10, $11)
       on conflict do nothing`,
      [
        context.tenantId,
        row.department_id,
        input.crmAccountId,
        input.crmContactId,
        row.owner_user_id ?? context.userId,
        input.direction,
        input.occurredAt ?? new Date().toISOString(),
        input.subject.slice(0, 200),
        input.content.slice(0, 4000),
        input.messageId,
        context.userId,
      ],
    );
    await client.query("release savepoint mail_archive");
    return true;
  } catch {
    await client.query("rollback to savepoint mail_archive");
    await client.query("release savepoint mail_archive");
    return false;
  }
}
