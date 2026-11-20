-- 059 邮件增强：历史补拉任务的 RLS 与授权
--
-- 补拉任务由有邮箱管理权的人创建；创建者或该邮箱管理者可查看与取消。
-- 提醒去重表只供后台 runner（owner 连接）使用，业务角色不授予任何权限。

alter table mail_backfill_tasks enable row level security;

drop policy if exists mail_backfill_tasks_read on mail_backfill_tasks;
create policy mail_backfill_tasks_read on mail_backfill_tasks
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      created_by = app.current_user_id()
      or app.can_manage_mail_account(account_id)
    )
  );

drop policy if exists mail_backfill_tasks_insert on mail_backfill_tasks;
create policy mail_backfill_tasks_insert on mail_backfill_tasks
  for insert
  to jxf_app
  with check (
    tenant_id = app.current_tenant_id()
    and created_by = app.current_user_id()
    and app.can_manage_mail_account(account_id)
  );

drop policy if exists mail_backfill_tasks_update on mail_backfill_tasks;
create policy mail_backfill_tasks_update on mail_backfill_tasks
  for update
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      created_by = app.current_user_id()
      or app.can_manage_mail_account(account_id)
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and status in ('cancelled')
  );

grant select, insert, update on mail_backfill_tasks to jxf_app;

alter table mail_reply_reminders enable row level security;
