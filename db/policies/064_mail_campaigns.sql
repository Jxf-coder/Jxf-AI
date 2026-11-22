-- 064 邮件群发 RLS：任务、收件人明细与批次附件
--
-- 可见/可写范围与邮件一致：创建人本人、L1、本部门 L2、以及租户内可管理账号的人。
-- 明细与附件不单独授权，统一跟随所属任务；runner 使用 owner 连接绕过策略执行。
alter table mail_campaigns enable row level security;

drop policy if exists mail_campaigns_read on mail_campaigns;
create policy mail_campaigns_read on mail_campaigns
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or created_by = app.current_user_id()
      or (app.current_access_level() = 'L2' and department_id is not null and app.can_read(department_id))
    )
  );

drop policy if exists mail_campaigns_write on mail_campaigns;
create policy mail_campaigns_write on mail_campaigns
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or created_by = app.current_user_id()
      or (app.current_access_level() = 'L2' and department_id is not null and app.can_write(department_id))
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or created_by = app.current_user_id()
      or (app.current_access_level() = 'L2' and department_id is not null and app.can_write(department_id))
    )
  );

-- 收件人明细：跟随任务可见/可写
alter table mail_campaign_recipients enable row level security;

drop policy if exists mail_campaign_recipients_all on mail_campaign_recipients;
create policy mail_campaign_recipients_all on mail_campaign_recipients
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from mail_campaigns c where c.id = campaign_id)
  )
  with check (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from mail_campaigns c where c.id = campaign_id)
  );

-- 批次附件：跟随任务
alter table mail_campaign_attachments enable row level security;

drop policy if exists mail_campaign_attachments_all on mail_campaign_attachments;
create policy mail_campaign_attachments_all on mail_campaign_attachments
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from mail_campaigns c where c.id = campaign_id)
  )
  with check (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from mail_campaigns c where c.id = campaign_id)
  );

grant select, insert, update, delete on mail_campaigns to jxf_app;
grant select, insert, update, delete on mail_campaign_recipients to jxf_app;
grant select, insert, update, delete on mail_campaign_attachments to jxf_app;
