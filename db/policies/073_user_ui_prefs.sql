-- 073 个人界面偏好 RLS
--
-- 偏好属于个人配置，不做权限键控制：每人只能读写自己的行。
-- 写入口径为 (tenant_id, user_id, page_key) 唯一，界面按页面覆盖保存。

alter table user_ui_prefs enable row level security;

drop policy if exists user_ui_prefs_owner on user_ui_prefs;
create policy user_ui_prefs_owner on user_ui_prefs
  for all to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and user_id = app.current_user_id()
  )
  with check (
    tenant_id = app.current_tenant_id()
    and user_id = app.current_user_id()
  );

grant select, insert, update, delete on user_ui_prefs to jxf_app;
