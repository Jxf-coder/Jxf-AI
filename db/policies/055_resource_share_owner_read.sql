-- 055 客户负责人可维护本客户的「只读共享」
--
-- 背景：resource_shares 原策略只允许 L1 或资源 manage 持有者写入。
-- 客户档案详情页需要让客户负责人把客户以 read 能力共享给同事配合查看，
-- 因此额外放行：资源为 crm_account、当前用户正是该客户负责人时，
-- 可以读取/新增/删除本客户的共享记录。
--
-- 约束：
--   - 新增（with check）只允许 capability = 'read'，write/manage 仍由 L1 与
--     protected:permission_grant 控制；
--   - 删除（using）同样只允许 capability = 'read'，避免负责人撤销高级授权；
--   - 读取放行本客户的全部共享记录，便于详情页展示共享列表。
-- 幂等：create or replace + drop policy if exists → create policy

create or replace function app.is_crm_account_owner(p_resource_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select exists (
    select 1
      from crm_accounts a
     where a.id = p_resource_id
       and a.tenant_id = app.current_tenant_id()
       and a.owner_user_id = app.current_user_id()
       and a.archived_at is null
  );
$fn$;

revoke all on function app.is_crm_account_owner(uuid) from public;
grant execute on function app.is_crm_account_owner(uuid) to jxf_app;

drop policy if exists resource_shares_owner_read on resource_shares;
create policy resource_shares_owner_read on resource_shares
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and resource_type = 'crm_account'
    and app.is_crm_account_owner(resource_id)
  );

drop policy if exists resource_shares_owner_insert on resource_shares;
create policy resource_shares_owner_insert on resource_shares
  for insert
  to jxf_app
  with check (
    tenant_id = app.current_tenant_id()
    and resource_type = 'crm_account'
    and capability = 'read'
    and granted_by = app.current_user_id()
    and app.is_crm_account_owner(resource_id)
  );

drop policy if exists resource_shares_owner_delete on resource_shares;
create policy resource_shares_owner_delete on resource_shares
  for delete
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and resource_type = 'crm_account'
    and capability = 'read'
    and app.is_crm_account_owner(resource_id)
  );
