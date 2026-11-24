-- 样品域：样品台账、寄样单（给客户/给供应商/普通寄件）、样品出库借用。
--
-- 设计要点：
--   samples              样品台账（来样登记 / 样品查询共用），按部门归属与库存数量记账
--   sample_shipments     寄样/快件单，target_type 区分客户、供应商与普通寄件
--   sample_shipment_items 寄样明细，保留样品与产品的快照字段
--   sample_outbounds     样品出库（借用）单，确认出库时扣减库存
--   sample_outbound_items 出库明细
create table if not exists samples (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  department_id uuid not null references departments(id),
  code text not null,
  product_id uuid references products(id) on delete set null,
  cn_name text not null,
  en_name text,
  spec text,
  unit text not null default '个',
  warehouse text,
  qty_on_hand numeric(14,3) not null default 0,
  source text not null default 'customer' check (source in ('customer', 'supplier', 'self')),
  account_id uuid references crm_accounts(id) on delete set null,
  supplier_name text,
  barcode text,
  unit_price numeric(14,4),
  currency text not null default 'CNY',
  received_at date,
  expires_at date,
  remark text,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, code)
);
--> statement-breakpoint

create index if not exists samples_dept_idx
  on samples (tenant_id, department_id, received_at desc);
--> statement-breakpoint

create table if not exists sample_shipments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  department_id uuid not null references departments(id),
  code text not null,
  target_type text not null default 'customer' check (target_type in ('customer', 'supplier', 'general')),
  status text not null default 'requested'
    check (status in ('requested', 'preparing', 'shipped', 'received', 'returned', 'cancelled')),
  account_id uuid references crm_accounts(id) on delete set null,
  contact_id uuid references crm_contacts(id) on delete set null,
  supplier_name text,
  sales_user_id uuid references users(id) on delete set null,
  ship_date date,
  courier_company text,
  courier_type text,
  payer text,
  courier_fee numeric(14,2) not null default 0,
  tracking_no text,
  sender_name text,
  sender_phone text,
  sender_address text,
  receiver_name text,
  receiver_phone text,
  receiver_address text,
  destination text,
  postcode text,
  currency text not null default 'USD',
  fx_rate numeric(18,6) not null default 1,
  sample_fee numeric(14,2) not null default 0,
  gross_weight numeric(12,3),
  remark text,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, code)
);
--> statement-breakpoint

create index if not exists sample_shipments_dept_idx
  on sample_shipments (tenant_id, department_id, ship_date desc);
--> statement-breakpoint

create index if not exists sample_shipments_account_idx
  on sample_shipments (tenant_id, account_id, ship_date desc)
  where account_id is not null;
--> statement-breakpoint

create table if not exists sample_shipment_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  shipment_id uuid not null references sample_shipments(id) on delete cascade,
  sample_id uuid references samples(id) on delete set null,
  product_id uuid references products(id) on delete set null,
  line_no integer not null default 1,
  name text not null,
  spec text,
  qty numeric(14,3) not null default 0 check (qty >= 0),
  unit text,
  unit_price numeric(14,4),
  amount numeric(16,2),
  remark text
);
--> statement-breakpoint

create index if not exists sample_shipment_items_shipment_idx
  on sample_shipment_items (tenant_id, shipment_id);
--> statement-breakpoint

create table if not exists sample_outbounds (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  department_id uuid not null references departments(id),
  code text not null,
  borrow_date date not null default current_date,
  borrower_user_id uuid references users(id) on delete set null,
  warehouse text,
  status text not null default 'draft' check (status in ('draft', 'confirmed', 'returned')),
  remark text,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, code)
);
--> statement-breakpoint

create index if not exists sample_outbounds_dept_idx
  on sample_outbounds (tenant_id, department_id, borrow_date desc);
--> statement-breakpoint

create table if not exists sample_outbound_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  outbound_id uuid not null references sample_outbounds(id) on delete cascade,
  sample_id uuid not null references samples(id) on delete cascade,
  line_no integer not null default 1,
  qty numeric(14,3) not null check (qty > 0)
);
--> statement-breakpoint

create index if not exists sample_outbound_items_outbound_idx
  on sample_outbound_items (tenant_id, outbound_id);
