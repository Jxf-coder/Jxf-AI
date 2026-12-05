-- 069 合同域 RLS：按 trade:contract_read / trade:contract_write 与部门、业务员归属判定
-- 敏感列（内部锁汇、明细利润率）只经 SECURITY DEFINER 函数读写；
-- 报价转合同时由 app.copy_quote_financials_to_contract 在库内完成敏感字段搬运。

alter table contracts enable row level security;

drop policy if exists contracts_read on contracts;
create policy contracts_read on contracts
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or (app.current_access_level() = 'L2' and app.can_read(department_id))
      or sales_user_id = app.current_user_id()
    )
  );

drop policy if exists contracts_insert on contracts;
create policy contracts_insert on contracts
  for insert
  to jxf_app
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:contract_write')
    and (sales_user_id = app.current_user_id() or app.can_write(department_id))
  );

drop policy if exists contracts_update on contracts;
create policy contracts_update on contracts
  for update
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:contract_write')
    and (sales_user_id = app.current_user_id() or app.can_write(department_id))
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:contract_write')
    and (sales_user_id = app.current_user_id() or app.can_write(department_id))
  );

drop policy if exists contracts_delete on contracts;
create policy contracts_delete on contracts
  for delete
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:contract_write')
    and (sales_user_id = app.current_user_id() or app.can_write(department_id))
  );

alter table contract_items enable row level security;

drop policy if exists contract_items_read on contract_items;
create policy contract_items_read on contract_items
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from contracts c where c.id = contract_id)
  );

drop policy if exists contract_items_insert on contract_items;
create policy contract_items_insert on contract_items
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

drop policy if exists contract_items_update on contract_items;
create policy contract_items_update on contract_items
  for update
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

drop policy if exists contract_items_delete on contract_items;
create policy contract_items_delete on contract_items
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

alter table contract_revisions enable row level security;

drop policy if exists contract_revisions_read on contract_revisions;
create policy contract_revisions_read on contract_revisions
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from contracts c where c.id = contract_id)
  );

drop policy if exists contract_revisions_insert on contract_revisions;
create policy contract_revisions_insert on contract_revisions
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

-- 067/068 对 quotes 做了列级 SELECT 收口，新增 contract_id 必须补授权
grant select (contract_id) on quotes to jxf_app;

-- ---------------------------------------------------------------------------
-- 敏感列收口
-- ---------------------------------------------------------------------------
revoke select on contracts from jxf_app;
grant select (
  id, tenant_id, department_id, code, from_quote_id, quote_code, contract_date,
  sales_user_id, account_id, contact_id, customer_grade, account_address,
  exporter, exporter_address, exporter_phone, transport_mode, port_loading,
  port_destination, total_amount, currency, fx_rate, amount_cny, price_term,
  price_term_note, payment_term, bank_account, bank_name, latest_ship_date,
  shipping_deadline, documents_note, inspection_note, special_note, remark,
  status, revision_no, submitted_at, approved_at, approved_by, rejected_reason,
  letterhead_snapshot,
  created_by, created_at, updated_at
) on contracts to jxf_app;
revoke insert (internal_fx_rate) on contracts from jxf_app;
revoke update (internal_fx_rate) on contracts from jxf_app;

revoke select on contract_items from jxf_app;
grant select (
  id, tenant_id, contract_id, source_quote_item_id, product_id, line_no,
  product_code, customer_sku, hs_code, name_cn, name_en, spec_cn, model,
  material, brand, lead_time, moq, carton_spec, unit, unit_price, currency,
  qty, amount, shipped_qty, remaining_qty, pack_qty, pack_unit, carton_qty,
  carton_unit, gross_weight, net_weight, length, width, height, volume,
  image_key, remark, created_at
) on contract_items to jxf_app;
revoke insert (profit_rate) on contract_items from jxf_app;
revoke update (profit_rate) on contract_items from jxf_app;

-- ---------------------------------------------------------------------------
-- 敏感字段读取
-- ---------------------------------------------------------------------------
create or replace function app.contract_financials(p_contract_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_contract record;
  v_profits jsonb := '{}'::jsonb;
begin
  select c.id, c.tenant_id, c.department_id, c.sales_user_id, c.internal_fx_rate
    into v_contract
    from contracts c
   where c.id = p_contract_id
     and c.tenant_id = app.current_tenant_id();

  if not found then
    return null;
  end if;

  if not (
    app.current_access_level() = 'L1'
    or (app.current_access_level() = 'L2' and app.can_read(v_contract.department_id))
    or v_contract.sales_user_id = app.current_user_id()
  ) then
    return null;
  end if;

  if app.has_permission_key('trade:price_read') then
    select coalesce(jsonb_object_agg(i.id::text, i.profit_rate), '{}'::jsonb)
      into v_profits
      from contract_items i
     where i.contract_id = v_contract.id
       and i.tenant_id = v_contract.tenant_id;
  end if;

  return jsonb_build_object(
    'internal_fx_rate',
    case when app.has_permission_key('trade:fx_lock_read') then v_contract.internal_fx_rate else null end,
    'profits', v_profits
  );
end;
$$;

revoke all on function app.contract_financials(uuid) from public;
grant execute on function app.contract_financials(uuid) to jxf_app;

-- ---------------------------------------------------------------------------
-- 敏感字段写入
-- ---------------------------------------------------------------------------
create or replace function app.save_contract_financials(
  p_contract_id uuid,
  p_internal_fx_rate numeric,
  p_set_fx boolean,
  p_profits jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_contract record;
  v_entry record;
begin
  select c.id, c.tenant_id, c.department_id, c.sales_user_id
    into v_contract
    from contracts c
   where c.id = p_contract_id
     and c.tenant_id = app.current_tenant_id();

  if not found then
    raise exception '合同不存在或你无权操作' using errcode = '42501';
  end if;

  if not app.has_permission_key('trade:contract_write')
     or not (v_contract.sales_user_id = app.current_user_id() or app.can_write(v_contract.department_id)) then
    raise exception '没有编辑合同的权限' using errcode = '42501';
  end if;

  if p_set_fx then
    if not app.has_permission_key('trade:fx_lock_read') then
      raise exception '没有内部锁汇汇率权限' using errcode = '42501';
    end if;
    update contracts set internal_fx_rate = p_internal_fx_rate, updated_at = now()
     where id = v_contract.id and tenant_id = v_contract.tenant_id;
  end if;

  if p_profits is not null then
    if not app.has_permission_key('trade:price_read') then
      raise exception '没有成本与毛利率权限' using errcode = '42501';
    end if;
    for v_entry in select key, value from jsonb_each_text(p_profits) loop
      update contract_items
         set profit_rate = v_entry.value::numeric
       where id = v_entry.key::uuid
         and contract_id = v_contract.id
         and tenant_id = v_contract.tenant_id;
    end loop;
  end if;
end;
$$;

revoke all on function app.save_contract_financials(uuid, numeric, boolean, jsonb) from public;
grant execute on function app.save_contract_financials(uuid, numeric, boolean, jsonb) to jxf_app;

-- ---------------------------------------------------------------------------
-- 报价转合同：把报价的敏感字段在库内搬到合同，应用层不接触
-- ---------------------------------------------------------------------------
create or replace function app.copy_quote_financials_to_contract(
  p_quote_id uuid,
  p_contract_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_quote record;
  v_contract record;
begin
  select q.id, q.tenant_id, q.department_id, q.sales_user_id, q.internal_fx_rate
    into v_quote
    from quotes q
   where q.id = p_quote_id
     and q.tenant_id = app.current_tenant_id();

  select c.id, c.tenant_id, c.department_id, c.sales_user_id, c.from_quote_id
    into v_contract
    from contracts c
   where c.id = p_contract_id
     and c.tenant_id = app.current_tenant_id();

  if v_quote.id is null or v_contract.id is null or v_contract.from_quote_id <> v_quote.id then
    raise exception '报价与合同不匹配' using errcode = '42501';
  end if;

  if not app.has_permission_key('trade:quote_write')
     or not app.has_permission_key('trade:contract_write')
     or not (v_quote.sales_user_id = app.current_user_id() or app.can_write(v_quote.department_id))
     or not (v_contract.sales_user_id = app.current_user_id() or app.can_write(v_contract.department_id)) then
    raise exception '没有转合同的权限' using errcode = '42501';
  end if;

  update contracts
     set internal_fx_rate = v_quote.internal_fx_rate,
         updated_at = now()
   where id = v_contract.id and tenant_id = v_contract.tenant_id;

  update contract_items ci
     set profit_rate = qi.profit_rate
    from quote_items qi
   where ci.contract_id = v_contract.id
     and ci.tenant_id = v_contract.tenant_id
     and ci.source_quote_item_id = qi.id
     and qi.quote_id = v_quote.id
     and qi.tenant_id = v_quote.tenant_id;
end;
$$;

revoke all on function app.copy_quote_financials_to_contract(uuid, uuid) from public;
grant execute on function app.copy_quote_financials_to_contract(uuid, uuid) to jxf_app;
