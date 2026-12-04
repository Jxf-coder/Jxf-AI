-- 066 产品域 RLS
--
-- 读：需 trade:product_read，并按部门范围过滤（L1 全量、L2 部门子树、L3 本部门）。
-- 写：需 trade:product_write，且只能写本部门（L1 例外）。
-- 敏感列：成本价 / 采购价 / 底价 / 最低毛利对 jxf_app 撤销列级 SELECT，
--         只能通过 app.product_pricing 读取、app.save_product_pricing 写入；
--         两个函数内部再按 trade:price_read / trade:floor_price_read 判定。
-- 客户商品信息：可见与可写完全跟随所属客户，与 crm_documents 同口径。

-- ---------------------------------------------------------------------------
-- 权限键判定：与 src/lib/permissions/resolve.ts 的顺序保持一致
--   L1 根用户（忽略模板与个人 deny）> 等级上限（beyond 模板可越限）> 用户授权 > 模板授权 > 拒绝
-- 等级上限来自 permission_level_ceilings（0125 建表、096 自动生成并重放写入）。
-- ---------------------------------------------------------------------------
create or replace function app.has_permission_key(p_key text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  with me as (
    select coalesce(m.role_template_key, lower(m.access_level::text)) as template_id,
           m.access_level = 'L1' as is_l1,
           m.access_level as level,
           coalesce(t.beyond_level_ceiling, false) as beyond
      from memberships m
      left join role_templates t
        on t.id = coalesce(m.role_template_key, lower(m.access_level::text))
     where m.tenant_id = app.current_tenant_id()
       and m.user_id = app.current_user_id()
       and m.status = 'active'
     order by case m.access_level when 'L1' then 1 when 'L2' then 2 else 3 end
     limit 1
  ),
  user_rule as (
    select g.effect
      from user_permission_grants g
     where g.tenant_id = app.current_tenant_id()
       and g.user_id = app.current_user_id()
       and g.permission_key = p_key
       and (g.expires_at is null or g.expires_at > now())
     limit 1
  ),
  template_rule as (
    select g.effect
      from role_template_grants g
      join me on me.template_id = g.template_id
     where g.permission_key = p_key
     limit 1
  )
  select coalesce((select me.is_l1 from me), false)
      or (
           (
             coalesce((select me.beyond from me), false)
             or exists (
               select 1
                 from permission_level_ceilings c
                 join me on c.level = me.level
                where c.permission_key = p_key
             )
           )
           and coalesce(
             (select effect = 'allow' from user_rule),
             (select effect = 'allow' from template_rule),
             false
           )
         )
$fn$;

revoke all on function app.has_permission_key(text) from public;
grant execute on function app.has_permission_key(text) to jxf_app;

-- ---------------------------------------------------------------------------
-- 敏感价格读取：无权限时返回 null，前端不得用「0」冒充未授权
-- ---------------------------------------------------------------------------
create or replace function app.product_pricing(p_product_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_product products%rowtype;
  v_price boolean;
  v_floor boolean;
begin
  select * into v_product
    from products p
   where p.id = p_product_id
     and p.tenant_id = app.current_tenant_id();

  if not found then
    return null;
  end if;

  if not (
    app.current_access_level() = 'L1'
    or app.can_read(v_product.department_id)
  ) then
    return null;
  end if;

  v_price := app.has_permission_key('trade:price_read');
  v_floor := app.has_permission_key('trade:floor_price_read');

  return jsonb_build_object(
    'cost_price', case when v_price then v_product.cost_price end,
    'purchase_price', case when v_price then v_product.purchase_price end,
    'floor_price', case when v_floor then v_product.floor_price end,
    'min_margin', case when v_floor then v_product.min_margin end
  );
end
$fn$;

revoke all on function app.product_pricing(uuid) from public;
grant execute on function app.product_pricing(uuid) to jxf_app;

-- ---------------------------------------------------------------------------
-- 敏感价格写入：写权限 + 对应敏感键双重校验
-- ---------------------------------------------------------------------------
create or replace function app.save_product_pricing(
  p_product_id uuid,
  p_cost_price numeric,
  p_purchase_price numeric,
  p_floor_price numeric,
  p_min_margin numeric,
  p_set_cost boolean,
  p_set_floor boolean
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_department_id uuid;
begin
  select department_id into v_department_id
    from products
   where id = p_product_id
     and tenant_id = app.current_tenant_id();

  if not found then
    raise exception '产品不存在或无权修改' using errcode = 'P0002';
  end if;

  if not (
    app.current_access_level() = 'L1'
    or (app.current_access_level() = 'L2' and app.can_write(v_department_id))
  ) then
    raise exception '无权修改该产品' using errcode = '42501';
  end if;

  if p_set_cost and not app.has_permission_key('trade:price_read') then
    raise exception '没有成本与毛利权限' using errcode = '42501';
  end if;

  if p_set_floor and not app.has_permission_key('trade:floor_price_read') then
    raise exception '没有底价与折扣红线权限' using errcode = '42501';
  end if;

  update products
     set cost_price = case when p_set_cost then p_cost_price else cost_price end,
         purchase_price = case when p_set_cost then p_purchase_price else purchase_price end,
         floor_price = case when p_set_floor then p_floor_price else floor_price end,
         min_margin = case when p_set_floor then p_min_margin else min_margin end,
         updated_at = now()
   where id = p_product_id
     and tenant_id = app.current_tenant_id();
end
$fn$;

revoke all on function app.save_product_pricing(uuid, numeric, numeric, numeric, numeric, boolean, boolean) from public;
grant execute on function app.save_product_pricing(uuid, numeric, numeric, numeric, numeric, boolean, boolean) to jxf_app;

-- ---------------------------------------------------------------------------
-- 产品类别：租户内可读，持有 trade:product_write 才可维护
-- ---------------------------------------------------------------------------
alter table product_categories enable row level security;

drop policy if exists product_categories_read on product_categories;
create policy product_categories_read on product_categories
  for select
  to jxf_app
  using (tenant_id = app.current_tenant_id());

drop policy if exists product_categories_write on product_categories;
create policy product_categories_write on product_categories
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:product_write')
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:product_write')
  );

-- ---------------------------------------------------------------------------
-- 产品档案
-- ---------------------------------------------------------------------------
alter table products enable row level security;

drop policy if exists products_read on products;
create policy products_read on products
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:product_read')
    and (
      app.current_access_level() = 'L1'
      or (app.current_access_level() = 'L2' and app.can_read(department_id))
      or (
        app.current_access_level() = 'L3'
        and department_id = any (app.my_department_ids())
      )
    )
  );

drop policy if exists products_write on products;
create policy products_write on products
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:product_write')
    and (
      app.current_access_level() = 'L1'
      or (
        app.current_access_level() in ('L2', 'L3')
        and app.can_write(department_id)
      )
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:product_write')
    and (
      app.current_access_level() = 'L1'
      or (
        app.current_access_level() in ('L2', 'L3')
        and app.can_write(department_id)
      )
    )
  );

-- 敏感列收口：jxf_app 只能直接读写非敏感列
revoke select, insert, update on products from jxf_app;

grant select (
  id, tenant_id, department_id, category_id, code, name, name_cn, spec_cn,
  unit, packaging, pack_unit, pack_qty, ref_price, currency, weight,
  carton_gross, volume, hs_code, description, image_key, image_mime,
  image_name, image_size, qr_payload, remark, status,
  created_by, created_at, updated_at
) on products to jxf_app;

grant insert (
  tenant_id, department_id, category_id, code, name, name_cn, spec_cn,
  unit, packaging, pack_unit, pack_qty, ref_price, currency, weight,
  carton_gross, volume, hs_code, description, image_key, image_mime,
  image_name, image_size, qr_payload, remark, status, created_by
) on products to jxf_app;

grant update (
  category_id, code, name, name_cn, spec_cn,
  unit, packaging, pack_unit, pack_qty, ref_price, currency, weight,
  carton_gross, volume, hs_code, description, image_key, image_mime,
  image_name, image_size, qr_payload, remark, status, updated_at
) on products to jxf_app;

-- ---------------------------------------------------------------------------
-- 多价格表：跟随产品可见性 / 可写性
-- ---------------------------------------------------------------------------
alter table product_prices enable row level security;

drop policy if exists product_prices_read on product_prices;
create policy product_prices_read on product_prices
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from products p where p.id = product_id)
  );

drop policy if exists product_prices_write on product_prices;
create policy product_prices_write on product_prices
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:product_write')
    and exists (select 1 from products p where p.id = product_id)
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:product_write')
    and exists (select 1 from products p where p.id = product_id)
  );

-- ---------------------------------------------------------------------------
-- 客户商品信息：可见与可写跟随所属客户
-- ---------------------------------------------------------------------------
alter table crm_customer_products enable row level security;

drop policy if exists crm_customer_products_read on crm_customer_products;
create policy crm_customer_products_read on crm_customer_products
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:product_read')
    and exists (select 1 from crm_accounts a where a.id = account_id)
  );

drop policy if exists crm_customer_products_write on crm_customer_products;
create policy crm_customer_products_write on crm_customer_products
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:product_write')
    and exists (
      select 1
        from crm_accounts a
       where a.id = account_id
         and (
           app.current_access_level() = 'L1'
           or (
             app.can_write(a.department_id)
             and (
               app.current_access_level() = 'L2'
               or a.owner_user_id = app.current_user_id()
             )
           )
           or a.owner_user_id = any (app.scope_grant_refs('crm', 'write'))
           or a.owner_user_id = any (app.scope_grant_refs('crm', 'manage'))
           or app.has_resource_capability('crm_account', a.id, 'write')
         )
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:product_write')
    and exists (
      select 1
        from crm_accounts a
       where a.id = account_id
         and (
           app.current_access_level() = 'L1'
           or (
             app.can_write(a.department_id)
             and (
               app.current_access_level() = 'L2'
               or a.owner_user_id = app.current_user_id()
             )
           )
           or a.owner_user_id = any (app.scope_grant_refs('crm', 'write'))
           or a.owner_user_id = any (app.scope_grant_refs('crm', 'manage'))
           or app.has_resource_capability('crm_account', a.id, 'write')
         )
    )
  );
