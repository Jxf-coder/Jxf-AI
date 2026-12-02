-- 模块四：员工资产与汇报的行级安全
--
-- employee_assets：
--   读跟随部门可见性；写入要求部门可写且创建人本人；
--   with check 禁止把状态直接写成 active，转正只经 app.employee_asset_promote；
--   不授予 delete，历史用 archived 保留。
-- employee_reports：
--   读跟随部门可见性；草稿可改、提交后冻结。

alter table employee_assets enable row level security;
alter table employee_reports enable row level security;

drop policy if exists employee_assets_read on employee_assets;
create policy employee_assets_read on employee_assets
  for select using (
    tenant_id = app.current_tenant_id()
    and app.can_read(department_id)
  );

drop policy if exists employee_assets_insert on employee_assets;
create policy employee_assets_insert on employee_assets
  for insert with check (
    tenant_id = app.current_tenant_id()
    and app.can_write(department_id)
    and created_by = app.current_user_id()
    and status <> 'active'
  );

drop policy if exists employee_assets_update on employee_assets;
create policy employee_assets_update on employee_assets
  for update using (
    tenant_id = app.current_tenant_id()
    and app.can_write(department_id)
  ) with check (
    tenant_id = app.current_tenant_id()
    and app.can_write(department_id)
    and status <> 'active'
  );

grant select, insert, update on employee_assets to jxf_app;
revoke delete on employee_assets from jxf_app;

drop policy if exists employee_reports_read on employee_reports;
create policy employee_reports_read on employee_reports
  for select using (
    tenant_id = app.current_tenant_id()
    and app.can_read(department_id)
  );

drop policy if exists employee_reports_insert on employee_reports;
create policy employee_reports_insert on employee_reports
  for insert with check (
    tenant_id = app.current_tenant_id()
    and app.can_write(department_id)
    and created_by = app.current_user_id()
    and status = 'draft'
  );

drop policy if exists employee_reports_update on employee_reports;
create policy employee_reports_update on employee_reports
  for update using (
    tenant_id = app.current_tenant_id()
    and app.can_write(department_id)
    and status = 'draft'
  ) with check (
    tenant_id = app.current_tenant_id()
    and app.can_write(department_id)
    and status in ('draft', 'submitted')
  );

grant select, insert, update on employee_reports to jxf_app;
revoke delete on employee_reports from jxf_app;

-- 转正：L1 或持有 knowledge:confirm 的人；写 active 只能经此函数
create or replace function app.employee_asset_promote(p_asset_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_asset record;
begin
  select id, tenant_id, department_id, status
    into v_asset
    from employee_assets
   where id = p_asset_id;

  if not found then
    raise exception '员工资产不存在' using errcode = 'P0002';
  end if;
  if v_asset.tenant_id <> app.current_tenant_id() then
    raise exception '员工资产不存在或无权处理' using errcode = '42501';
  end if;
  if not app.can_write(v_asset.department_id) then
    raise exception '无权处理该员工资产' using errcode = '42501';
  end if;
  if not (
    app.current_access_level() = 'L1'
    or app.has_permission_key('knowledge:confirm')
  ) then
    raise exception '无权转正该员工资产' using errcode = '42501';
  end if;
  if v_asset.status not in ('draft', 'pending') then
    raise exception '只有草稿或待转正资产可以转正' using errcode = '22023';
  end if;

  update employee_assets
     set status = 'active',
         decided_by = app.current_user_id(),
         decided_at = now()
   where id = p_asset_id;
end $$;

revoke all on function app.employee_asset_promote(uuid) from public;
grant execute on function app.employee_asset_promote(uuid) to jxf_app;
