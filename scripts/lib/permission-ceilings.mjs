/**
 * 权限等级上限的 SQL 生成器（共享逻辑）。
 *
 * 唯一真相源：src/lib/permissions/catalog.ts 的 LEVEL_CEILING。
 * 生成结果写入 db/policies/096_permission_level_ceilings.sql，
 * 每次迁移重放时覆盖 permission_level_ceilings 表。
 */
import { LEVEL_CEILING } from "../../src/lib/permissions/catalog.ts";

export const CEILING_SQL_RELATIVE = "db/policies/096_permission_level_ceilings.sql";

const LEVELS = ["L1", "L2", "L3"];

export function expectedCeilingRows() {
  const rows = [];
  for (const level of LEVELS) {
    for (const key of LEVEL_CEILING[level]) {
      rows.push([level, key]);
    }
  }
  return rows;
}

export function buildCeilingSql() {
  const rows = expectedCeilingRows();
  const lines = [
    "-- 自动生成：请勿手工编辑。",
    "-- 来源：src/lib/permissions/catalog.ts 的 LEVEL_CEILING",
    "-- 重新生成：npm run generate:permission-ceilings",
    "-- 一致性校验：npm run verify:permission-ceilings",
    "",
    "delete from permission_level_ceilings;",
    "",
    "insert into permission_level_ceilings (level, permission_key) values",
  ];
  rows.forEach(([level, key], index) => {
    lines.push(`  ('${level}', '${key}')${index === rows.length - 1 ? ";" : ","}`);
  });
  lines.push("");
  return lines.join("\n");
}
