-- 模块一补充：出站工具授权的行级安全
--
-- 读：L1 或部门可读；写（发起/裁决）：仅 L1；
-- worker 只读取已授权记录、为破坏性工具落待审批单，不裁决；
-- 不授予 delete，授权/驳回记录保留。

alter table mcp_outbound_approvals enable row level security;

drop policy if exists mcp_outbound_approvals_read on mcp_outbound_approvals;
create policy mcp_outbound_approvals_read on mcp_outbound_approvals
  for select using (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or app.can_read(department_id)
    )
  );

drop policy if exists mcp_outbound_approvals_insert on mcp_outbound_approvals;
create policy mcp_outbound_approvals_insert on mcp_outbound_approvals
  for insert with check (
    tenant_id = app.current_tenant_id()
    and app.current_access_level() = 'L1'
  );

drop policy if exists mcp_outbound_approvals_update on mcp_outbound_approvals;
create policy mcp_outbound_approvals_update on mcp_outbound_approvals
  for update using (
    tenant_id = app.current_tenant_id()
    and app.current_access_level() = 'L1'
  ) with check (
    tenant_id = app.current_tenant_id()
    and app.current_access_level() = 'L1'
  );

grant select, insert, update on mcp_outbound_approvals to jxf_app;
revoke delete on mcp_outbound_approvals from jxf_app;

drop policy if exists mcp_outbound_approvals_worker_read on mcp_outbound_approvals;
create policy mcp_outbound_approvals_worker_read on mcp_outbound_approvals
  for select using (current_user = 'app_worker');

drop policy if exists mcp_outbound_approvals_worker_insert on mcp_outbound_approvals;
create policy mcp_outbound_approvals_worker_insert on mcp_outbound_approvals
  for insert with check (current_user = 'app_worker');

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'app_worker') then
    execute 'grant select, insert on mcp_outbound_approvals to app_worker';
    execute 'grant execute on function app.current_tenant_id(), app.current_access_level(), app.can_read(uuid) to app_worker';
  end if;
end $$;
