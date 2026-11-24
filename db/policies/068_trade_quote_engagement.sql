-- 068 报价域增强 RLS：发送信息、转合同占位、扩展字段、确认证据与相关文档
--
-- 可见性完全跟随报价：能看到报价，就能看到它的确认证据与文档；
-- 写权限与「能改这张报价」一致，避免只读用户上传 / 删除附件。

-- 067 对 quotes / quote_items 做了列级 SELECT 收口，新增列必须补授权
grant select (
  sent_to, sent_mail_id, contract_code, converted_at, converted_by
) on quotes to jxf_app;

grant select (
  model, material, brand, lead_time, moq, carton_spec
) on quote_items to jxf_app;

alter table quote_confirmations enable row level security;

drop policy if exists quote_confirmations_read on quote_confirmations;
create policy quote_confirmations_read on quote_confirmations
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from quotes q where q.id = quote_id)
  );

drop policy if exists quote_confirmations_insert on quote_confirmations;
create policy quote_confirmations_insert on quote_confirmations
  for insert
  to jxf_app
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:quote_write')
    and exists (
      select 1
        from quotes q
       where q.id = quote_id
         and (q.sales_user_id = app.current_user_id() or app.can_write(q.department_id))
    )
  );

drop policy if exists quote_confirmations_delete on quote_confirmations;
create policy quote_confirmations_delete on quote_confirmations
  for delete
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:quote_write')
    and exists (
      select 1
        from quotes q
       where q.id = quote_id
         and (q.sales_user_id = app.current_user_id() or app.can_write(q.department_id))
    )
  );

alter table quote_documents enable row level security;

drop policy if exists quote_documents_read on quote_documents;
create policy quote_documents_read on quote_documents
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from quotes q where q.id = quote_id)
  );

drop policy if exists quote_documents_insert on quote_documents;
create policy quote_documents_insert on quote_documents
  for insert
  to jxf_app
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:quote_write')
    and exists (
      select 1
        from quotes q
       where q.id = quote_id
         and (q.sales_user_id = app.current_user_id() or app.can_write(q.department_id))
    )
  );

drop policy if exists quote_documents_delete on quote_documents;
create policy quote_documents_delete on quote_documents
  for delete
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:quote_write')
    and exists (
      select 1
        from quotes q
       where q.id = quote_id
         and (q.sales_user_id = app.current_user_id() or app.can_write(q.department_id))
    )
  );
