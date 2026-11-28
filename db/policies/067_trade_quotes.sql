-- 报价域 RLS：按 trade:quote_read / trade:quote_write 与部门、业务员归属判定
-- 敏感列读取按列白名单收口；写入方面，quotes.internal_fx_rate 的表级写权限由
-- 085 收回后按列排除（只能经 app.save_quote_financials 写入）；
-- quote_items.profit_rate 仍沿用表级写授权，同类收口待后续处理。

alter table quotes enable row level security;

drop policy if exists quotes_read on quotes;
create policy quotes_read on quotes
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

drop policy if exists quotes_write on quotes;
drop policy if exists quotes_insert on quotes;
drop policy if exists quotes_update on quotes;
drop policy if exists quotes_delete on quotes;

-- 分开建增删改策略：FOR ALL 的 USING 会同时参与 SELECT 判定，
-- 会把「本部门可写」误当成「本部门可读」，导致 L3 看到同部门他人的报价。
create policy quotes_insert on quotes
  for insert
  to jxf_app
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:quote_write')
    and (sales_user_id = app.current_user_id() or app.can_write(department_id))
  );

create policy quotes_update on quotes
  for update
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:quote_write')
    and (sales_user_id = app.current_user_id() or app.can_write(department_id))
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:quote_write')
    and (sales_user_id = app.current_user_id() or app.can_write(department_id))
  );

create policy quotes_delete on quotes
  for delete
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:quote_write')
    and (sales_user_id = app.current_user_id() or app.can_write(department_id))
  );

alter table quote_items enable row level security;

drop policy if exists quote_items_read on quote_items;
create policy quote_items_read on quote_items
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from quotes q where q.id = quote_id)
  );

drop policy if exists quote_items_write on quote_items;
drop policy if exists quote_items_insert on quote_items;
drop policy if exists quote_items_update on quote_items;
drop policy if exists quote_items_delete on quote_items;

-- 同样把增删改分开：FOR ALL 的 USING 会参与 SELECT，扩大明细可见范围
create policy quote_items_insert on quote_items
  for insert
  to jxf_app
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:quote_write')
    and exists (
      select 1 from quotes q
       where q.id = quote_id
         and (q.sales_user_id = app.current_user_id() or app.can_write(q.department_id))
    )
  );

create policy quote_items_update on quote_items
  for update
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:quote_write')
    and exists (
      select 1 from quotes q
       where q.id = quote_id
         and (q.sales_user_id = app.current_user_id() or app.can_write(q.department_id))
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:quote_write')
    and exists (
      select 1 from quotes q
       where q.id = quote_id
         and (q.sales_user_id = app.current_user_id() or app.can_write(q.department_id))
    )
  );

create policy quote_items_delete on quote_items
  for delete
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:quote_write')
    and exists (
      select 1 from quotes q
       where q.id = quote_id
         and (q.sales_user_id = app.current_user_id() or app.can_write(q.department_id))
    )
  );

alter table quote_revisions enable row level security;

drop policy if exists quote_revisions_read on quote_revisions;
create policy quote_revisions_read on quote_revisions
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from quotes q where q.id = quote_id)
  );

drop policy if exists quote_revisions_insert on quote_revisions;
create policy quote_revisions_insert on quote_revisions
  for insert
  to jxf_app
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:quote_write')
    and exists (
      select 1 from quotes q
       where q.id = quote_id
         and (q.sales_user_id = app.current_user_id() or app.can_write(q.department_id))
    )
  );

-- ---------------------------------------------------------------------------
-- 敏感列读取收口：内部锁汇与明细利润率不能直接 SELECT
-- 注意：PostgreSQL 没有列级 deny，表级 INSERT/UPDATE 存在时，下面的列级
-- REVOKE 是空操作。quotes.internal_fx_rate 的有效写收口见 085
-- （先收回表级写权限，再按列授权且排除该列）。
-- ---------------------------------------------------------------------------
revoke select on quotes from jxf_app;
grant select (
  id, tenant_id, department_id, code, quote_date, valid_until, sales_user_id,
  account_id, contact_id, customer_grade, inquiry_ref, exporter, brand,
  total_amount, currency, fx_rate, amount_cny, price_term, price_term_note,
  payment_term, port_loading, port_destination, bank_account, bank_name,
  remark, status, revision_no, sent_at, accepted_at, confirmed_on,
  created_by, created_at, updated_at
) on quotes to jxf_app;
revoke insert (internal_fx_rate) on quotes from jxf_app;
revoke update (internal_fx_rate) on quotes from jxf_app;

revoke select on quote_items from jxf_app;
grant select (
  id, tenant_id, quote_id, product_id, line_no, product_code, customer_sku,
  hs_code, name_cn, name_en, spec_cn, unit, unit_price, currency, qty, amount,
  pack_qty, pack_unit, carton_qty, carton_unit, gross_weight, net_weight,
  length, width, height, volume, image_key, remark, created_at
) on quote_items to jxf_app;
revoke insert (profit_rate) on quote_items from jxf_app;
revoke update (profit_rate) on quote_items from jxf_app;

-- ---------------------------------------------------------------------------
-- 敏感字段读取：按 trade:fx_lock_read / trade:price_read 分别返回
-- ---------------------------------------------------------------------------
create or replace function app.quote_financials(p_quote_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_quote record;
  v_profits jsonb := '{}'::jsonb;
begin
  select q.id, q.tenant_id, q.department_id, q.sales_user_id, q.internal_fx_rate
    into v_quote
    from quotes q
   where q.id = p_quote_id
     and q.tenant_id = app.current_tenant_id();

  if not found then
    return null;
  end if;

  if not (
    app.current_access_level() = 'L1'
    or (app.current_access_level() = 'L2' and app.can_read(v_quote.department_id))
    or v_quote.sales_user_id = app.current_user_id()
  ) then
    return null;
  end if;

  if app.has_permission_key('trade:price_read') then
    select coalesce(jsonb_object_agg(i.id::text, i.profit_rate), '{}'::jsonb)
      into v_profits
      from quote_items i
     where i.quote_id = v_quote.id
       and i.tenant_id = v_quote.tenant_id;
  end if;

  return jsonb_build_object(
    'internal_fx_rate',
    case when app.has_permission_key('trade:fx_lock_read') then v_quote.internal_fx_rate else null end,
    'profits', v_profits
  );
end;
$$;

revoke all on function app.quote_financials(uuid) from public;
grant execute on function app.quote_financials(uuid) to jxf_app;

-- ---------------------------------------------------------------------------
-- 敏感字段写入：函数内再次校验写权限与对应敏感权限
-- ---------------------------------------------------------------------------
create or replace function app.save_quote_financials(
  p_quote_id uuid,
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
  v_quote record;
  v_entry record;
begin
  select q.id, q.tenant_id, q.department_id, q.sales_user_id
    into v_quote
    from quotes q
   where q.id = p_quote_id
     and q.tenant_id = app.current_tenant_id();

  if not found then
    raise exception '报价单不存在或你无权操作' using errcode = '42501';
  end if;

  if not app.has_permission_key('trade:quote_write')
     or not (v_quote.sales_user_id = app.current_user_id() or app.can_write(v_quote.department_id)) then
    raise exception '没有编辑报价的权限' using errcode = '42501';
  end if;

  if p_set_fx then
    if not app.has_permission_key('trade:fx_lock_read') then
      raise exception '没有内部锁汇汇率权限' using errcode = '42501';
    end if;
    update quotes set internal_fx_rate = p_internal_fx_rate, updated_at = now()
     where id = v_quote.id and tenant_id = v_quote.tenant_id;
  end if;

  if p_profits is not null then
    if not app.has_permission_key('trade:price_read') then
      raise exception '没有成本与毛利率权限' using errcode = '42501';
    end if;
    for v_entry in select key, value from jsonb_each_text(p_profits) loop
      update quote_items
         set profit_rate = v_entry.value::numeric
       where id = v_entry.key::uuid
         and quote_id = v_quote.id
         and tenant_id = v_quote.tenant_id;
    end loop;
  end if;
end;
$$;

revoke all on function app.save_quote_financials(uuid, numeric, boolean, jsonb) from public;
grant execute on function app.save_quote_financials(uuid, numeric, boolean, jsonb) to jxf_app;
