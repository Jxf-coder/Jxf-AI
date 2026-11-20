-- 063 邮件分发 RLS 与人工分发入口
--
-- 分发规则读取：租户内有效任用（邮件分发页需要）。
-- 分发规则写入：L1、本部门 L2，或该邮箱的管理者/负责人。
-- 邮件分派结果不开放直接 UPDATE，统一走 app.distribute_mail_messages()，
-- 与 mail_messages 的写策略解耦：只有邮箱管理者或可发信共享人才可分发。

alter table mail_distribution_rules enable row level security;

drop policy if exists mail_distribution_rules_read on mail_distribution_rules;
create policy mail_distribution_rules_read on mail_distribution_rules
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.current_access_level() is not null
  );

drop policy if exists mail_distribution_rules_write on mail_distribution_rules;
create policy mail_distribution_rules_write on mail_distribution_rules
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or (app.current_access_level() = 'L2' and app.can_write(department_id))
      or app.can_manage_mail_account(account_id)
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or (app.current_access_level() = 'L2' and app.can_write(department_id))
      or app.can_manage_mail_account(account_id)
    )
  );

grant select, insert, update, delete on mail_distribution_rules to jxf_app;

alter table mail_distribution_keywords enable row level security;

drop policy if exists mail_distribution_keywords_read on mail_distribution_keywords;
create policy mail_distribution_keywords_read on mail_distribution_keywords
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.current_access_level() is not null
  );

drop policy if exists mail_distribution_keywords_write on mail_distribution_keywords;
create policy mail_distribution_keywords_write on mail_distribution_keywords
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or (app.current_access_level() = 'L2' and app.can_write(
        (select a.department_id from mail_accounts a where a.id = account_id)
      ))
      or app.can_manage_mail_account(account_id)
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or (app.current_access_level() = 'L2' and app.can_write(
        (select a.department_id from mail_accounts a where a.id = account_id)
      ))
      or app.can_manage_mail_account(account_id)
    )
  );

grant select, insert, update, delete on mail_distribution_keywords to jxf_app;

/**
 * 人工分发：把选定来信分派给指定成员。
 * 只有该邮箱的管理者或可发信共享人可操作；只更新分发三列，不碰正文与归属。
 */
create or replace function app.distribute_mail_messages(
  p_ids uuid[],
  p_assignee uuid
) returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_count integer;
begin
  if app.current_tenant_id() is null or p_assignee is null then
    return 0;
  end if;

  update mail_messages m
     set distributed_to = p_assignee,
         distributed_at = now(),
         distributed_by = app.current_user_id()
   where m.id = any (p_ids)
     and m.tenant_id = app.current_tenant_id()
     and m.direction = 'in'
     and exists (
       select 1
         from mail_accounts a
        where a.id = m.account_id
          and (
            app.can_manage_mail_account(a.id)
            or app.has_resource_capability('mail_account', a.id, 'send')
          )
     );

  get diagnostics v_count = row_count;
  return v_count;
end;
$fn$;

revoke all on function app.distribute_mail_messages(uuid[], uuid) from public;
grant execute on function app.distribute_mail_messages(uuid[], uuid) to jxf_app;
