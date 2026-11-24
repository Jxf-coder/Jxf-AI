-- 077 提醒规则 RLS
--
-- 规则按部门维护：读需要 crm:reminder_read 且部门可读；
-- 写需要 crm:reminder_manage 且部门可写（L1 全部，L2 仅本部门）。
-- 规则由业务角色直接读写，后台 runner 只读取覆盖值。

alter table reminder_rules enable row level security;

drop policy if exists reminder_rules_read on reminder_rules;
create policy reminder_rules_read on reminder_rules
  for select to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('crm:reminder_read')
    and app.can_read(department_id)
  );

drop policy if exists reminder_rules_write on reminder_rules;
create policy reminder_rules_write on reminder_rules
  for all to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('crm:reminder_manage')
    and app.can_write(department_id)
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('crm:reminder_manage')
    and app.can_write(department_id)
  );

grant select, insert, update, delete on reminder_rules to jxf_app;
