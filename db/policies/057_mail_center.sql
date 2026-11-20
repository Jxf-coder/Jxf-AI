-- 057 邮件中心：已读状态的安全写入口
--
-- mail_messages 的写策略只允许管理者更新；但「被只读共享的人」也应该能
-- 把自己的邮件标记为已读/未读。这里收一个 SECURITY DEFINER 函数，
-- 按每封邮件所属账号做四层权限校验，只更新 is_read，不开放其他列。
-- 文件夹移动、删除与认领仍走普通写策略（需要管理能力）。

create or replace function app.mail_messages_set_read(p_ids uuid[], p_read boolean)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_count integer;
begin
  update mail_messages m
     set is_read = p_read
   where m.id = any (p_ids)
     and m.tenant_id = app.current_tenant_id()
     and exists (
       select 1
         from mail_accounts a
        where a.id = m.account_id
          and (
            app.can_manage_mail_account(a.id)
            or app.has_resource_capability('mail_account', a.id, 'read')
          )
     );

  get diagnostics v_count = row_count;
  return v_count;
end;
$fn$;

revoke all on function app.mail_messages_set_read(uuid[], boolean) from public;
grant execute on function app.mail_messages_set_read(uuid[], boolean) to jxf_app;
