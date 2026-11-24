-- 076 提醒中心 RLS
--
-- reminders 由后台 runner（owner 连接）生成，业务角色只读与改状态：
--   读：L1 全部；负责人本人；或所属部门可读。
--   写：仅负责人本人或所属部门可写（界面只改 status / snoozed_until / acked_at）。
-- reminder_events 跟随所属提醒的可见性；业务角色可读写自己看得到的提醒流水。
--
-- 不授予 jxf_app 的 insert / delete：提醒实例只能由 runner 生成与系统收口。

alter table reminders enable row level security;

drop policy if exists reminders_read on reminders;
create policy reminders_read on reminders
  for select to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or assignee_user_id = app.current_user_id()
      or app.can_read(department_id)
    )
  );

drop policy if exists reminders_write on reminders;
create policy reminders_write on reminders
  for update to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      assignee_user_id = app.current_user_id()
      or app.can_write(department_id)
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and (
      assignee_user_id = app.current_user_id()
      or app.can_write(department_id)
    )
  );

grant select, update on reminders to jxf_app;

alter table reminder_events enable row level security;

drop policy if exists reminder_events_access on reminder_events;
create policy reminder_events_access on reminder_events
  for all to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from reminders r where r.id = reminder_id)
  )
  with check (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from reminders r where r.id = reminder_id)
  );

grant select, insert on reminder_events to jxf_app;
