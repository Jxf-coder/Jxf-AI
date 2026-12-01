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

/**
 * 统计这组地址命中的「在用客户」数量。
 *
 * 归档歧义保护：同一地址同时命中多个客户档案时，自动归档不猜归属，留待人工认领。
 * 口径与 findCrmTarget 一致：只看未归档客户，联系人邮箱与客户邮箱都算命中。
 */
export async function countMatchedAccounts(
  client: PoolClient,
  addresses: string[],
): Promise<number> {
  const lowered = [
    ...new Set(addresses.map((item) => item.trim().toLowerCase()).filter(Boolean)),
  ];
  if (lowered.length === 0) {
    return 0;
  }
  const { rows } = await client.query<{ total: string }>(
    `select count(distinct account_id)::text as total
       from (
         select c.account_id
           from crm_contacts c
           join crm_accounts a on a.id = c.account_id and a.archived_at is null
          where c.email_norm = any($1::text[])
         union
         select a.id as account_id
           from crm_accounts a
          where a.archived_at is null
            and a.email_norm = any($1::text[])
       ) hit`,
    [lowered],
  );
  return Number.parseInt(rows[0]?.total ?? "0", 10);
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

interface PendingArchiveRow {
  id: string;
  folder: string;
  subject: string | null;
  body_text: string | null;
  body_html: string | null;
  from_addr: string | null;
  to_addrs: string[] | null;
  cc_addrs: string[] | null;
  occurred_at: Date;
}

/**
 * 补归档存量邮件：把「已入库但还没关联客户」的邮件按当前客户档案重新匹配一遍。
 *
 * 覆盖两类场景：邮件先到达、客户后建档；以及入库时匹配失败（例如当时还没有联系人）。
 * SQL 侧先按联系人/客户邮箱粗筛，再复用 findCrmTarget 精确定位，单次限量避免长事务；
 * 归档口径与增量入库一致：收件按发件人匹配，已发送按收件人/抄送匹配，occurred_at 取到达时间优先。
 */
export async function archivePendingMessages(
  client: PoolClient,
  context: UserContext,
  input: { accountId: string; limit?: number },
): Promise<number> {
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
  const { rows } = await client.query<PendingArchiveRow>(
    `select m.id, m.folder, m.subject, m.body_text, m.body_html,
            m.from_addr, m.to_addrs, m.cc_addrs,
            coalesce(m.received_at, m.sent_at, m.created_at) as occurred_at
       from mail_messages m
      where m.tenant_id = $1
        and m.account_id = $2
        and m.crm_account_id is null
        and m.folder in ('inbox', 'sent')
        and (
          exists (
            select 1
              from crm_contacts c
              join crm_accounts a on a.id = c.account_id and a.archived_at is null
             where (m.folder = 'inbox' and lower(c.email) = lower(m.from_addr))
                or (m.folder = 'sent' and exists (
                      select 1
                        from unnest(coalesce(m.to_addrs, '{}') || coalesce(m.cc_addrs, '{}')) as t(addr)
                       where lower(t.addr) = lower(c.email)))
          )
          or exists (
            select 1
              from crm_accounts a2
             where a2.archived_at is null
               and ((m.folder = 'inbox' and lower(a2.email) = lower(m.from_addr))
                 or (m.folder = 'sent' and exists (
                       select 1
                         from unnest(coalesce(m.to_addrs, '{}') || coalesce(m.cc_addrs, '{}')) as t(addr)
                        where lower(t.addr) = lower(a2.email))))
          )
        )
      order by coalesce(m.received_at, m.sent_at, m.created_at) desc
      limit $3`,
    [context.tenantId, input.accountId, limit],
  );

  let archived = 0;
  for (const row of rows) {
    const isSent = row.folder === "sent";
    const addresses = isSent
      ? [...(row.to_addrs ?? []), ...(row.cc_addrs ?? [])]
      : [row.from_addr ?? ""];
    const target = await findCrmTarget(client, addresses);
    if (!target) {
      continue;
    }
    if ((await countMatchedAccounts(client, addresses)) > 1) {
      continue;
    }
    const wrote = await archiveInteraction(client, context, {
      messageId: row.id,
      crmAccountId: target.accountId,
      crmContactId: target.contactId,
      direction: isSent ? "out" : "in",
      subject: row.subject ?? "(无主题)",
      content: row.body_text || row.body_html?.replace(/<[^>]+>/g, " ") || "",
      occurredAt: row.occurred_at.toISOString(),
    });
    if (!wrote) {
      continue;
    }
    const updated = await client.query(
      `update mail_messages
          set crm_account_id = $1, crm_contact_id = $2, claimed_at = now(), claimed_by = $3
        where id = $4 and tenant_id = $5 and crm_account_id is null`,
      [target.accountId, target.contactId, context.userId, row.id, context.tenantId],
    );
    if ((updated.rowCount ?? 0) > 0) {
      archived += 1;
    }
  }
  return archived;
}

/**
 * 联系人邮箱变更后的回写。
 *
 * 1. 已归档到该客户、但联系人仍为空的同邮箱邮件补挂该联系人，并同步联系记录的 contact_id；
 * 2. 该邮箱尚未归档的历史邮件立即补归档，不必等 2 分钟补扫。
 *
 * 只处理「该联系人所属客户」名下的邮件，不改动其他客户的归属。
 */
export async function rearchiveContactMail(
  client: PoolClient,
  context: UserContext,
  input: { accountId: string; contactId: string; email: string; limit?: number },
): Promise<{ rebound: number; archived: number }> {
  const email = input.email.trim().toLowerCase();
  if (!email) {
    return { rebound: 0, archived: 0 };
  }
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);

  const reboundRows = await client.query<{ id: string }>(
    `update mail_messages m
        set crm_contact_id = $3
      where m.tenant_id = $1
        and m.crm_account_id = $2
        and m.crm_contact_id is null
        and (
          (m.folder = 'inbox' and lower(m.from_addr) = $4)
          or (m.folder = 'sent' and exists (
                select 1
                  from unnest(coalesce(m.to_addrs, '{}') || coalesce(m.cc_addrs, '{}')) as t(addr)
                 where lower(t.addr) = $4))
        )
      returning m.id`,
    [context.tenantId, input.accountId, input.contactId, email],
  );
  if ((reboundRows.rowCount ?? 0) > 0) {
    await client.query(
      `update crm_interactions i
          set contact_id = $3, updated_at = now()
         from mail_messages m
        where m.id = i.mail_message_id
          and m.tenant_id = $1
          and m.crm_contact_id = $3
          and i.account_id = $2
          and i.contact_id is distinct from $3`,
      [context.tenantId, input.accountId, input.contactId],
    );
  }

  const { rows } = await client.query<{
    id: string;
    folder: string;
    subject: string | null;
    body_text: string | null;
    body_html: string | null;
    occurred_at: Date;
  }>(
    `select m.id, m.folder, m.subject, m.body_text, m.body_html,
            coalesce(m.received_at, m.sent_at, m.created_at) as occurred_at
       from mail_messages m
      where m.tenant_id = $1
        and m.crm_account_id is null
        and m.folder in ('inbox', 'sent')
        and (
          (m.folder = 'inbox' and lower(m.from_addr) = $2)
          or (m.folder = 'sent' and exists (
                select 1
                  from unnest(coalesce(m.to_addrs, '{}') || coalesce(m.cc_addrs, '{}')) as t(addr)
                 where lower(t.addr) = $2))
        )
      order by coalesce(m.received_at, m.sent_at, m.created_at) desc
      limit $3`,
    [context.tenantId, email, limit],
  );

  let archived = 0;
  for (const row of rows) {
    const isSent = row.folder === "sent";
    const wrote = await archiveInteraction(client, context, {
      messageId: row.id,
      crmAccountId: input.accountId,
      crmContactId: input.contactId,
      direction: isSent ? "out" : "in",
      subject: row.subject ?? "(无主题)",
      content: row.body_text || row.body_html?.replace(/<[^>]+>/g, " ") || "",
      occurredAt: row.occurred_at.toISOString(),
    });
    if (!wrote) {
      continue;
    }
    const updated = await client.query(
      `update mail_messages
          set crm_account_id = $1, crm_contact_id = $2, claimed_at = now(), claimed_by = $3
        where id = $4 and tenant_id = $5 and crm_account_id is null`,
      [input.accountId, input.contactId, context.userId, row.id, context.tenantId],
    );
    if ((updated.rowCount ?? 0) > 0) {
      archived += 1;
    }
  }
  return { rebound: reboundRows.rowCount ?? 0, archived };
}
