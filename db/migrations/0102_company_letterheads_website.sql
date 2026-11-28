-- ============================================================================
-- 企业抬头库：补充「公司网址（Website）」
--
-- - 可为空；入库值由应用层 website.ts 统一规范化为 https:// 开头，数据库不额外约束；
-- - 不改变 RLS：权限仍按租户与操作类型判定；
-- - 表级授权（select / insert / update / delete on company_letterheads）已覆盖新增列，
--   无需追加列级 grant（与 0100 的口径一致）。
-- ============================================================================

alter table company_letterheads add column if not exists website text;
--> statement-breakpoint

comment on column company_letterheads.website is
  '公司网址：应用层统一规范化为 https:// 开头的 URL，可空';
