import type { PoolClient } from "pg";

/** 一条邮件归并撤销记录（数据源：audit_events 的 mail.unmerged 事件） */
export interface MailUnmergeRecord {
  id: string;
  occurredAt: string;
  actorName: string;
  address: string;
  messages: number;
  interactions: number;
  distributions: number;
  reset: number;
  ccDerived: number;
}

interface RecordRow {
  id: string;
  occurred_at: string;
  actor_name: string | null;
  actor_email: string | null;
  address: string | null;
  messages: number | null;
  interactions: number | null;
  distributions: number | null;
  reset: number | null;
  cc_derived: number | null;
}

const MAX_RECORDS = 50;

/**
 * 读取最近的归并撤销记录。
 * 可见范围完全交给 audit_events 的 RLS：L1 全租户、L2 本部门、L3 仅本人操作。
 */
export async function queryMailUnmergeRecords(
  client: PoolClient,
  input: { keyword: string; days: number },
): Promise<MailUnmergeRecord[]> {
  const { rows } = await client.query<RecordRow>(
    `select a.id,
            to_char(a.created_at at time zone 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI:SS') as occurred_at,
            u.name as actor_name,
            u.email as actor_email,
            a.payload->>'address' as address,
            (a.payload->>'messages')::int as messages,
            (a.payload->>'interactions')::int as interactions,
            (a.payload->>'distributions')::int as distributions,
            (a.payload->>'reset')::int as reset,
            (a.payload->>'ccDerived')::int as cc_derived
       from audit_events a
       left join users u on u.id = a.actor_user_id
      where a.action = 'mail.unmerged'
        and (
          $1::text is null
          or position($1::text in lower(coalesce(a.payload->>'address', ''))) > 0
        )
        and ($2::int = 0 or a.created_at >= now() - make_interval(days => $2::int))
      order by a.created_at desc
      limit ${MAX_RECORDS}`,
    [input.keyword || null, input.days],
  );

  return rows.map((row) => ({
    id: row.id,
    occurredAt: row.occurred_at,
    actorName: row.actor_name?.trim() || row.actor_email?.trim() || "未知用户",
    address: row.address ?? "",
    messages: row.messages ?? 0,
    interactions: row.interactions ?? 0,
    distributions: row.distributions ?? 0,
    reset: row.reset ?? 0,
    ccDerived: row.cc_derived ?? 0,
  }));
}
