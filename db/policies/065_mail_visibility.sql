-- ============================================================================
-- 065 邮件账号可见范围真正参与 RLS
--
-- 目标：
--   private   仅负责人 / L1 / 显式共享人
--   department 负责人 / L1 / 本部门 L2（可读或可写）/ 显式共享人
--   shared    负责人 / L1 / 显式共享人（不再按部门自动放行）
--
-- 说明：
--   - 共享名单仍复用 resource_shares(mail_account)；
--   - manage 共享包含读、写与凭据管理；
--   - mail_messages / mail_attachments / 凭据函数都跟随这里的可见性。
-- ============================================================================

create or replace function app.can_manage_mail_account(p_account_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select exists (
    select 1
      from mail_accounts a
     where a.id = p_account_id
       and a.tenant_id = app.current_tenant_id()
       and (
         app.current_access_level() = 'L1'
         or a.owner_user_id = app.current_user_id()
         or (
           app.current_access_level() = 'L2'
           and a.visibility = 'department'
           and app.can_write(a.department_id)
         )
         or app.has_resource_capability('mail_account', a.id, 'manage')
       )
  );
$fn$;

revoke all on function app.can_manage_mail_account(uuid) from public;
grant execute on function app.can_manage_mail_account(uuid) to jxf_app;

drop policy if exists mail_accounts_read on mail_accounts;
create policy mail_accounts_read on mail_accounts
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or owner_user_id = app.current_user_id()
      or (
        app.current_access_level() = 'L2'
        and visibility = 'department'
        and app.can_read(department_id)
      )
      or app.has_resource_capability('mail_account', id, 'read')
    )
  );

drop policy if exists mail_accounts_write on mail_accounts;
create policy mail_accounts_write on mail_accounts
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or owner_user_id = app.current_user_id()
      or (
        app.current_access_level() = 'L2'
        and visibility = 'department'
        and app.can_write(department_id)
      )
      or app.has_resource_capability('mail_account', id, 'manage')
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or owner_user_id = app.current_user_id()
      or (
        app.current_access_level() = 'L2'
        and visibility = 'department'
        and app.can_write(department_id)
      )
      or app.has_resource_capability('mail_account', id, 'manage')
    )
  );
