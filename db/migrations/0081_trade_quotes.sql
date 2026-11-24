-- P2 报价域：报价单、明细与历史版本
create table if not exists quotes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  department_id uuid not null references departments(id) on delete restrict,
  code varchar(40) not null,
  quote_date date not null default current_date,
  valid_until date,
  sales_user_id uuid references users(id) on delete set null,
  account_id uuid not null references crm_accounts(id) on delete restrict,
  contact_id uuid references crm_contacts(id) on delete set null,
  customer_grade varchar(20),
  inquiry_ref varchar(120),
  exporter varchar(160),
  brand varchar(120),
  total_amount numeric(18,4) not null default 0,
  currency varchar(3) not null default 'USD',
  fx_rate numeric(18,6),
  internal_fx_rate numeric(18,6),
  amount_cny numeric(18,2),
  price_term varchar(40),
  price_term_note varchar(500),
  payment_term varchar(120),
  port_loading varchar(120),
  port_destination varchar(120),
  bank_account varchar(160),
  bank_name varchar(160),
  remark text,
  status varchar(20) not null default 'draft'
    check (status in ('draft', 'sent', 'accepted', 'rejected', 'expired', 'converted', 'archived')),
  revision_no integer not null default 1,
  sent_at timestamptz,
  accepted_at timestamptz,
  confirmed_on date,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint quotes_code_unique unique (tenant_id, code)
);

create index if not exists quotes_status_idx on quotes (tenant_id, status, quote_date desc);
create index if not exists quotes_account_idx on quotes (tenant_id, account_id);
create index if not exists quotes_department_idx on quotes (tenant_id, department_id);
create index if not exists quotes_sales_idx on quotes (tenant_id, sales_user_id);

create table if not exists quote_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  quote_id uuid not null references quotes(id) on delete cascade,
  product_id uuid references products(id) on delete set null,
  line_no integer not null default 0,
  product_code varchar(40),
  customer_sku varchar(80),
  hs_code varchar(40),
  name_cn varchar(200),
  name_en varchar(200),
  spec_cn varchar(200),
  unit varchar(24),
  unit_price numeric(18,4) not null default 0,
  currency varchar(3) not null default 'USD',
  qty numeric(18,3) not null default 0,
  amount numeric(18,2) not null default 0,
  pack_qty numeric(18,3),
  pack_unit varchar(24),
  carton_qty numeric(18,3),
  carton_unit varchar(24),
  gross_weight numeric(18,3),
  net_weight numeric(18,3),
  length numeric(18,3),
  width numeric(18,3),
  height numeric(18,3),
  volume numeric(18,3),
  profit_rate numeric(8,4),
  image_key varchar(300),
  remark varchar(500),
  created_at timestamptz not null default now()
);

create index if not exists quote_items_quote_idx on quote_items (tenant_id, quote_id, line_no);
create index if not exists quote_items_product_idx on quote_items (tenant_id, product_id);

create table if not exists quote_revisions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  quote_id uuid not null references quotes(id) on delete cascade,
  revision_no integer not null,
  snapshot jsonb not null,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint quote_revisions_unique unique (quote_id, revision_no)
);

create index if not exists quote_revisions_quote_idx on quote_revisions (tenant_id, quote_id, revision_no desc);
