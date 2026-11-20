-- 058 邮件黑名单 RLS
--
-- 读取：租户内所有有效任用（同步与列表都需要判断）。
-- 写入：L1，或本部门 L2；黑名单命中对全租户生效，但规则归属创建部门，便于追责。

alter table mail_blocklist enable row level security;

drop policy if exists mail_blocklist_read on mail_blocklist;
create policy mail_blocklist_read on mail_blocklist
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.current_access_level() is not null
  );

drop policy if exists mail_blocklist_write on mail_blocklist;
create policy mail_blocklist_write on mail_blocklist
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or (app.current_access_level() = 'L2' and app.can_write(department_id))
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or (app.current_access_level() = 'L2' and app.can_write(department_id))
    )
  );

grant select, insert, update, delete on mail_blocklist to jxf_app;
