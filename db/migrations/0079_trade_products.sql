-- ============================================================================
-- W2-01 · 产品域基础主数据
--
-- 产品类别（多级树）、产品档案、多价格表、客户商品信息。
-- 成本价 / 采购价 / 底价 / 最低毛利属于敏感列：
-- 该表的列级 SELECT 权限在 066_trade_products.sql 中收口，
-- 敏感读写只允许通过 app.product_pricing / app.save_product_pricing。
-- ============================================================================

create table if not exists product_categories (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  parent_id uuid references product_categories(id) on delete restrict,
  code text not null,
  name text not null,
  sort integer not null default 0,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint product_categories_code_unique unique (tenant_id, code)
);
--> statement-breakpoint

create index if not exists product_categories_tree_idx
  on product_categories (tenant_id, parent_id, sort);
--> statement-breakpoint

create table if not exists products (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  department_id uuid not null references departments(id) on delete restrict,
  category_id uuid references product_categories(id) on delete set null,
  code text not null,
  name text not null,
  name_cn text,
  spec_cn text,
  unit text,
  packaging text,
  pack_unit text,
  pack_qty numeric(14, 3),
  ref_price numeric(14, 4),
  currency text not null default 'USD',
  weight numeric(14, 4),
  carton_gross numeric(14, 4),
  volume numeric(18, 8),
  hs_code text,
  description text,
  image_key text,
  image_mime text,
  image_name text,
  image_size bigint not null default 0,
  qr_payload text,
  remark text,
  cost_price numeric(14, 4),
  purchase_price numeric(14, 4),
  floor_price numeric(14, 4),
  min_margin numeric(6, 4),
  status text not null default 'active'
    check (status in ('active', 'inactive')),
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint products_code_unique unique (tenant_id, code)
);
--> statement-breakpoint

create index if not exists products_dept_idx
  on products (tenant_id, department_id);
--> statement-breakpoint

create index if not exists products_category_idx
  on products (tenant_id, category_id, status);
--> statement-breakpoint

create index if not exists products_name_idx
  on products (tenant_id, lower(name));
--> statement-breakpoint

create table if not exists product_prices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  product_id uuid not null references products(id) on delete cascade,
  currency text not null default 'USD',
  price numeric(14, 4) not null,
  min_qty numeric(14, 3) not null default 0,
  valid_from date,
  valid_to date,
  created_at timestamptz not null default now()
);
--> statement-breakpoint

create index if not exists product_prices_product_idx
  on product_prices (tenant_id, product_id, currency, min_qty);
--> statement-breakpoint

create table if not exists crm_customer_products (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  department_id uuid not null references departments(id) on delete restrict,
  account_id uuid not null references crm_accounts(id) on delete cascade,
  product_id uuid references products(id) on delete set null,
  customer_sku text,
  customer_name text,
  price numeric(14, 4),
  currency text not null default 'USD',
  valid_from date,
  valid_until date,
  packaging text,
  length numeric(10, 3),
  width numeric(10, 3),
  height numeric(10, 3),
  gross_weight numeric(12, 4),
  net_weight numeric(12, 4),
  qty_per_carton numeric(14, 3),
  remark text,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
--> statement-breakpoint

create index if not exists crm_customer_products_account_idx
  on crm_customer_products (tenant_id, account_id);
--> statement-breakpoint

create index if not exists crm_customer_products_product_idx
  on crm_customer_products (tenant_id, product_id);
