/**
 * 已合并档案核对：列表查询与审计对照读取。
 *
 * 只读：不改合并结果、不改 archived_at / merged_into_id；
 * 归档档案在普通客户列表中不可见，因此这里按 crm_merges 反查源档案。
 */

import type { PoolClient } from "pg";

export interface MergeArchiveAuditChange {
  field: string;
  label: string;
  from: string;
  to: string;
}

export interface MergedArchiveRow {
  id: string;
  sourceCode: string;
  sourceName: string;
  sourceOwnerName: string | null;
  mergedAt: string;
  mergedByName: string | null;
  targetCode: string;
  targetName: string;
  targetArchived: boolean;
  finalTargetId: string | null;
  finalTargetCode: string | null;
  finalTargetName: string | null;
  movedContacts: number;
  movedCounts: Record<string, number> | null;
  reason: string | null;
  checkedAt: string | null;
  checkedByName: string | null;
  note: string | null;
}

export interface MergedArchiveFilters {
  query: string;
  onlyUnchecked: boolean;
  page: number;
  pageSize: number;
}

export interface MergedArchiveResult {
  rows: MergedArchiveRow[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}

interface MergedArchiveQueryRow {
  id: string;
  source_code: string;
  source_name: string;
  source_owner_name: string | null;
  merged_at: Date | string;
  merged_by_name: string | null;
  target_code: string;
  target_name: string;
  target_archived_at: Date | string | null;
  final_target_id: string | null;
  final_target_code: string | null;
  final_target_name: string | null;
  moved_contacts: number;
  moved_counts: Record<string, number> | null;
  reason: string | null;
  merge_checked_at: Date | string | null;
  checked_by_name: string | null;
  merge_note: string | null;
  total: number;
}

const LIST_SQL = `
with recursive chain as (
  select m.source_account_id as origin, m.target_account_id as node, 1 as depth
    from crm_merges m
   where m.tenant_id = $1
  union all
  select c.origin, a.merged_into_id, c.depth + 1
    from chain c
    join crm_accounts a on a.id = c.node
   where a.merged_into_id is not null
     and c.depth < 10
),
final as (
  select distinct on (origin) origin, node as final_target_id
    from chain
   order by origin, depth desc
)
select m.id,
       s.code as source_code,
       s.name as source_name,
       su.name as source_owner_name,
       m.created_at as merged_at,
       mu.name as merged_by_name,
       t.code as target_code,
       t.name as target_name,
       t.archived_at as target_archived_at,
       f.final_target_id,
       ft.code as final_target_code,
       ft.name as final_target_name,
       m.moved_contacts,
       m.moved_counts,
       m.reason,
       s.merge_checked_at,
       cu.name as checked_by_name,
       s.merge_note,
       (count(*) over())::int as total
  from crm_merges m
  join crm_accounts s on s.id = m.source_account_id
  join crm_accounts t on t.id = m.target_account_id
  join final f on f.origin = m.source_account_id
  left join crm_accounts ft on ft.id = f.final_target_id
  left join users su on su.id = s.owner_user_id
  left join users mu on mu.id = m.merged_by
  left join users cu on cu.id = s.merge_checked_by
 where m.tenant_id = $1
   and (
     $2 = ''
     or s.code ilike '%' || $2 || '%'
     or s.name ilike '%' || $2 || '%'
     or t.code ilike '%' || $2 || '%'
     or t.name ilike '%' || $2 || '%'
   )
   and ($3 = false or s.merge_checked_at is null)
 order by m.created_at desc, m.id
 limit $4 offset $5
`;

function toIso(value: Date | string | null): string | null {
  if (value === null) {
    return null;
  }
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export async function loadMergedArchives(
  client: PoolClient,
  tenantId: string,
  filters: MergedArchiveFilters,
): Promise<MergedArchiveResult> {
  const pageSize = Math.min(Math.max(filters.pageSize, 1), 100);
  const page = Math.max(filters.page, 1);
  const offset = (page - 1) * pageSize;
  const keyword = filters.query.trim();

  const result = await client.query<MergedArchiveQueryRow>(LIST_SQL, [
    tenantId,
    keyword,
    filters.onlyUnchecked,
    pageSize,
    offset,
  ]);

  const rows: MergedArchiveRow[] = result.rows.map((row) => ({
    id: row.id,
    sourceCode: row.source_code,
    sourceName: row.source_name,
    sourceOwnerName: row.source_owner_name,
    mergedAt: toIso(row.merged_at) ?? "",
    mergedByName: row.merged_by_name,
    targetCode: row.target_code,
    targetName: row.target_name,
    targetArchived: row.target_archived_at !== null,
    finalTargetId: row.final_target_id,
    finalTargetCode: row.final_target_code,
    finalTargetName: row.final_target_name,
    movedContacts: row.moved_contacts ?? 0,
    movedCounts: row.moved_counts,
    reason: row.reason,
    checkedAt: toIso(row.merge_checked_at),
    checkedByName: row.checked_by_name,
    note: row.merge_note,
  }));

  const total = result.rows[0]?.total ?? 0;
  return {
    rows,
    total,
    page,
    pageSize,
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
  };
}

/** 读取该次合并的字段级选择记录；审计被裁剪时返回空数组，由页面降级展示 */
export async function loadMergeAuditChanges(
  client: PoolClient,
  tenantId: string,
  sourceAccountId: string,
): Promise<MergeArchiveAuditChange[]> {
  const result = await client.query<{ changes: unknown }>(
    `select payload -> 'changes' as changes
       from audit_events
      where tenant_id = $1
        and action = 'crm.account.merged'
        and target_type = 'crm_account'
        and payload ->> 'sourceId' = $2
      order by created_at desc
      limit 1`,
    [tenantId, sourceAccountId],
  );

  const raw = result.rows[0]?.changes;
  if (!Array.isArray(raw)) {
    return [];
  }

  const changes: MergeArchiveAuditChange[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const record = item as Record<string, unknown>;
    const field = typeof record.field === "string" ? record.field : "";
    const label = typeof record.label === "string" ? record.label : field;
    const from = record.from === null || record.from === undefined ? "" : String(record.from);
    const to = record.to === null || record.to === undefined ? "" : String(record.to);
    if (field || label) {
      changes.push({ field, label, from, to });
    }
  }
  return changes;
}
