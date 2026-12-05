-- 097 报价/合同对外升级新增列与新表授权（0129）

grant select (
  color, moq_qty, price_tiers, packaging_type, packaging_note
) on quote_items to jxf_app;

grant insert (
  color, moq_qty, price_tiers, packaging_type, packaging_note
) on quote_items to jxf_app;

grant update (
  color, moq_qty, price_tiers, packaging_type, packaging_note
) on quote_items to jxf_app;

grant select (
  payment_method, payment_account_id, payment_snapshot,
  subtotal_amount, discount_amount, freight_amount, other_charges_amount,
  terms_template_id, buyer_snapshot
) on contracts to jxf_app;

grant select (
  color, packaging_type, packaging_note
) on contract_items to jxf_app;

-- 公司收款账户
grant select, insert, update, delete on company_payment_accounts to jxf_app;

alter table company_payment_accounts enable row level security;

drop policy if exists company_payment_accounts_read on company_payment_accounts;
create policy company_payment_accounts_read on company_payment_accounts
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or app.has_permission_key('trade:contract_read')
    )
  );

drop policy if exists company_payment_accounts_write on company_payment_accounts;
create policy company_payment_accounts_write on company_payment_accounts
  for all
  to jxf_app
  using (tenant_id = app.current_tenant_id() and app.current_access_level() = 'L1')
  with check (tenant_id = app.current_tenant_id() and app.current_access_level() = 'L1');

-- 合同条款模板
grant select, insert, update, delete on contract_term_templates to jxf_app;

alter table contract_term_templates enable row level security;

drop policy if exists contract_term_templates_read on contract_term_templates;
create policy contract_term_templates_read on contract_term_templates
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or app.has_permission_key('trade:contract_read')
    )
  );

drop policy if exists contract_term_templates_write on contract_term_templates;
create policy contract_term_templates_write on contract_term_templates
  for all
  to jxf_app
  using (tenant_id = app.current_tenant_id() and app.current_access_level() = 'L1')
  with check (tenant_id = app.current_tenant_id() and app.current_access_level() = 'L1');
