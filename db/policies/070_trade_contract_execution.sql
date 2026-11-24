-- 070 合同执行 RLS：出货记录、执行状态与相关文件
--
-- 可见性完全跟随合同；写权限与「能改这份合同」一致。
-- 出货数量回写 contract_items.shipped_qty / remaining_qty 由应用在同一事务内完成。

-- 069 对 contracts 做了列级 SELECT 收口，新增列必须补授权
grant select (customs_code, execution_status) on contracts to jxf_app;

alter table contract_shipments enable row level security;

drop policy if exists contract_shipments_read on contract_shipments;
create policy contract_shipments_read on contract_shipments
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from contracts c where c.id = contract_id)
  );

drop policy if exists contract_shipments_write on contract_shipments;
create policy contract_shipments_write on contract_shipments
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:contract_write')
    and exists (
      select 1 from contracts c
       where c.id = contract_id
         and (c.sales_user_id = app.current_user_id() or app.can_write(c.department_id))
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:contract_write')
    and exists (
      select 1 from contracts c
       where c.id = contract_id
         and (c.sales_user_id = app.current_user_id() or app.can_write(c.department_id))
    )
  );

alter table contract_shipment_items enable row level security;

drop policy if exists contract_shipment_items_read on contract_shipment_items;
create policy contract_shipment_items_read on contract_shipment_items
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (
      select 1
        from contract_shipments s
        join contracts c on c.id = s.contract_id
       where s.id = shipment_id
    )
  );

drop policy if exists contract_shipment_items_write on contract_shipment_items;
create policy contract_shipment_items_write on contract_shipment_items
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:contract_write')
    and exists (
      select 1
        from contract_shipments s
        join contracts c on c.id = s.contract_id
       where s.id = shipment_id
         and (c.sales_user_id = app.current_user_id() or app.can_write(c.department_id))
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:contract_write')
    and exists (
      select 1
        from contract_shipments s
        join contracts c on c.id = s.contract_id
       where s.id = shipment_id
         and (c.sales_user_id = app.current_user_id() or app.can_write(c.department_id))
    )
  );

alter table contract_documents enable row level security;

drop policy if exists contract_documents_read on contract_documents;
create policy contract_documents_read on contract_documents
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from contracts c where c.id = contract_id)
  );

drop policy if exists contract_documents_insert on contract_documents;
create policy contract_documents_insert on contract_documents
  for insert
  to jxf_app
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:contract_write')
    and exists (
      select 1 from contracts c
       where c.id = contract_id
         and (c.sales_user_id = app.current_user_id() or app.can_write(c.department_id))
    )
  );

drop policy if exists contract_documents_delete on contract_documents;
create policy contract_documents_delete on contract_documents
  for delete
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:contract_write')
    and exists (
      select 1 from contracts c
       where c.id = contract_id
         and (c.sales_user_id = app.current_user_id() or app.can_write(c.department_id))
    )
  );
