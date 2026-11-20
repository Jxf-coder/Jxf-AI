-- 060 邮件写作资产 RLS
--
-- 模板：租户内有效任用均可读；写入限 L1 或本部门 L2（与黑名单一致）。
-- 签名 / 常用语：严格本人可见可改，避免不同业务员互相看到私有话术。

alter table mail_templates enable row level security;

drop policy if exists mail_templates_read on mail_templates;
create policy mail_templates_read on mail_templates
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.current_access_level() is not null
  );

drop policy if exists mail_templates_write on mail_templates;
create policy mail_templates_write on mail_templates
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

grant select, insert, update, delete on mail_templates to jxf_app;

alter table mail_signatures enable row level security;

drop policy if exists mail_signatures_own on mail_signatures;
create policy mail_signatures_own on mail_signatures
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and user_id = app.current_user_id()
  )
  with check (
    tenant_id = app.current_tenant_id()
    and user_id = app.current_user_id()
  );

grant select, insert, update, delete on mail_signatures to jxf_app;

alter table mail_quick_replies enable row level security;

drop policy if exists mail_quick_replies_own on mail_quick_replies;
create policy mail_quick_replies_own on mail_quick_replies
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and user_id = app.current_user_id()
  )
  with check (
    tenant_id = app.current_tenant_id()
    and user_id = app.current_user_id()
  );

grant select, insert, update, delete on mail_quick_replies to jxf_app;
