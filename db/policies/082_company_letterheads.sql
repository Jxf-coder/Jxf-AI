-- ============================================================================
-- 082 企业抬头库：租户隔离 + 写收口
--
-- - 读：租户内成员可读（页面再按 org:view 控制入口）；
-- - 写：仅 L1（与 org:manage 的默认授予一致），L2/L3 一律拒绝；
-- - LOGO 文件路径的归属校验由应用层 storage/layout.ts 统一处理。
-- ============================================================================

alter table company_letterheads enable row level security;

revoke all on table company_letterheads from public;
grant select, insert, update, delete on table company_letterheads to jxf_app;

drop policy if exists company_letterheads_read on company_letterheads;
create policy company_letterheads_read on company_letterheads
  for select
  to jxf_app
  using (tenant_id = app.current_tenant_id());

drop policy if exists company_letterheads_write on company_letterheads;
create policy company_letterheads_write on company_letterheads
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.current_access_level() = 'L1'
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.current_access_level() = 'L1'
  );
