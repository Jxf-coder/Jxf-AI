/**
 * 客户合并对比快照：把档案行转成前端可直接渲染的字段视图。
 *
 * 供「合并弹窗预览」（提交人）与「审批预览」（审批人）共用，
 * 列清单与 lib/crm/account-merge 的字段目录同源，避免两处口径漂移。
 */

import type { PoolClient } from "pg";

import { MERGE_FIELDS, type MergeAccountSnapshot } from "./account-merge";
import { normalizeSocialLinks } from "./social-links";

/** 只读列清单（白名单，来自共享字段目录） */
export const MERGE_SNAPSHOT_COLUMNS = [
  "id",
  "code",
  "name",
  "social_links",
  ...MERGE_FIELDS.map((field) => field.key),
];

export function toMergeSnapshot(row: Record<string, unknown>): MergeAccountSnapshot {
  const values: Record<string, string> = {};
  for (const field of MERGE_FIELDS) {
    const value = row[field.key];
    values[field.key] = value === null || value === undefined ? "" : String(value);
  }
  return {
    id: String(row.id ?? ""),
    code: String(row.code ?? ""),
    name: String(row.name ?? ""),
    values,
    socialLinks: normalizeSocialLinks(row.social_links),
  };
}

/** 按 id 批量读取可合并档案快照；已归档 / 已合并的档案不会返回 */
export async function loadMergeSnapshots(
  client: PoolClient,
  ids: string[],
): Promise<Map<string, MergeAccountSnapshot>> {
  if (ids.length === 0) {
    return new Map();
  }
  const rows = await client.query<Record<string, unknown>>(
    `select ${MERGE_SNAPSHOT_COLUMNS.join(", ")}
       from crm_accounts
      where id = any($1::uuid[])
        and archived_at is null
        and merged_into_id is null`,
    [ids],
  );
  return new Map(rows.rows.map((row) => [String(row.id), toMergeSnapshot(row)]));
}
