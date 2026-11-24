-- 072 合同计划、收款计划与应收台账 RLS
--
-- 合同计划与收款计划：读跟随合同，写要求 trade:contract_write 且本人/本部门可写。
-- 应收与回款：读跟随合同，写要求 trade:receivable_write。

alter table contract_milestones enable row level security;

drop policy if exists contract_milestones_read on contract_milestones;
create policy contract_milestones_read on contract_milestones
  for select to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from contracts c where c.id = contract_id)
  );

drop policy if exists contract_milestones_write on contract_milestones;
create policy contract_milestones_write on contract_milestones
  for all to jxf_app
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

alter table contract_payment_plans enable row level security;

drop policy if exists contract_payment_plans_read on contract_payment_plans;
create policy contract_payment_plans_read on contract_payment_plans
  for select to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from contracts c where c.id = contract_id)
  );

drop policy if exists contract_payment_plans_write on contract_payment_plans;
create policy contract_payment_plans_write on contract_payment_plans
  for all to jxf_app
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

alter table receivables enable row level security;

drop policy if exists receivables_read on receivables;
create policy receivables_read on receivables
  for select to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from contracts c where c.id = contract_id)
  );

drop policy if exists receivables_insert on receivables;
create policy receivables_insert on receivables
  for insert to jxf_app
  with check (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from contracts c where c.id = contract_id)
  );

drop policy if exists receivables_update on receivables;
create policy receivables_update on receivables
  for update to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:receivable_write')
    and exists (select 1 from contracts c where c.id = contract_id)
  )
  with check (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from contracts c where c.id = contract_id)
  );

alter table receivable_payments enable row level security;

drop policy if exists receivable_payments_read on receivable_payments;
create policy receivable_payments_read on receivable_payments
  for select to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from receivables r where r.id = receivable_id)
  );

drop policy if exists receivable_payments_write on receivable_payments;
create policy receivable_payments_write on receivable_payments
  for all to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:receivable_write')
    and exists (select 1 from receivables r where r.id = receivable_id)
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:receivable_write')
    and exists (select 1 from receivables r where r.id = receivable_id)
  );

grant select, insert, update, delete on contract_milestones to jxf_app;
grant select, insert, update, delete on contract_payment_plans to jxf_app;
grant select, insert, update, delete on receivables to jxf_app;
grant select, insert, update, delete on receivable_payments to jxf_app;
