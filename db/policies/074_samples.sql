-- 074 样品域 RLS
--
-- 样品台账按部门可见（读）与本部门可写（写）；寄样单沿用报价的口径：
-- L1 全租户、L2 可读部门、L3 只看/改自己经手的单。
-- 明细与出库明细一律通过父单的可见性判定。

alter table samples enable row level security;

drop policy if exists samples_read on samples;
create policy samples_read on samples
  for select to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:sample_read')
    and app.can_read(department_id)
  );

drop policy if exists samples_write on samples;
create policy samples_write on samples
  for all to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:sample_write')
    and app.can_write(department_id)
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:sample_write')
    and app.can_write(department_id)
  );

alter table sample_shipments enable row level security;

drop policy if exists sample_shipments_read on sample_shipments;
create policy sample_shipments_read on sample_shipments
  for select to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or (app.current_access_level() = 'L2' and app.can_read(department_id))
      or sales_user_id = app.current_user_id()
      or created_by = app.current_user_id()
    )
  );

drop policy if exists sample_shipments_insert on sample_shipments;
create policy sample_shipments_insert on sample_shipments
  for insert to jxf_app
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:sample_write')
    and (
      sales_user_id = app.current_user_id()
      or created_by = app.current_user_id()
      or app.can_write(department_id)
    )
  );

drop policy if exists sample_shipments_update on sample_shipments;
create policy sample_shipments_update on sample_shipments
  for update to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:sample_write')
    and (
      sales_user_id = app.current_user_id()
      or created_by = app.current_user_id()
      or app.can_write(department_id)
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:sample_write')
    and (
      sales_user_id = app.current_user_id()
      or created_by = app.current_user_id()
      or app.can_write(department_id)
    )
  );

drop policy if exists sample_shipments_delete on sample_shipments;
create policy sample_shipments_delete on sample_shipments
  for delete to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:sample_write')
    and (
      sales_user_id = app.current_user_id()
      or created_by = app.current_user_id()
      or app.can_write(department_id)
    )
  );

alter table sample_shipment_items enable row level security;

drop policy if exists sample_shipment_items_read on sample_shipment_items;
create policy sample_shipment_items_read on sample_shipment_items
  for select to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from sample_shipments s where s.id = shipment_id)
  );

drop policy if exists sample_shipment_items_write on sample_shipment_items;
create policy sample_shipment_items_write on sample_shipment_items
  for all to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:sample_write')
    and exists (
      select 1 from sample_shipments s
       where s.id = shipment_id
         and (s.sales_user_id = app.current_user_id()
              or s.created_by = app.current_user_id()
              or app.can_write(s.department_id))
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:sample_write')
    and exists (
      select 1 from sample_shipments s
       where s.id = shipment_id
         and (s.sales_user_id = app.current_user_id()
              or s.created_by = app.current_user_id()
              or app.can_write(s.department_id))
    )
  );

alter table sample_outbounds enable row level security;

drop policy if exists sample_outbounds_read on sample_outbounds;
create policy sample_outbounds_read on sample_outbounds
  for select to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:sample_read')
    and app.can_read(department_id)
  );

drop policy if exists sample_outbounds_write on sample_outbounds;
create policy sample_outbounds_write on sample_outbounds
  for all to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:sample_write')
    and app.can_write(department_id)
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:sample_write')
    and app.can_write(department_id)
  );

alter table sample_outbound_items enable row level security;

drop policy if exists sample_outbound_items_read on sample_outbound_items;
create policy sample_outbound_items_read on sample_outbound_items
  for select to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from sample_outbounds o where o.id = outbound_id)
  );

drop policy if exists sample_outbound_items_write on sample_outbound_items;
create policy sample_outbound_items_write on sample_outbound_items
  for all to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:sample_write')
    and exists (
      select 1 from sample_outbounds o
       where o.id = outbound_id
         and app.can_write(o.department_id)
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:sample_write')
    and exists (
      select 1 from sample_outbounds o
       where o.id = outbound_id
         and app.can_write(o.department_id)
    )
  );

grant select, insert, update, delete on samples to jxf_app;
grant select, insert, update, delete on sample_shipments to jxf_app;
grant select, insert, update, delete on sample_shipment_items to jxf_app;
grant select, insert, update, delete on sample_outbounds to jxf_app;
grant select, insert, update, delete on sample_outbound_items to jxf_app;
