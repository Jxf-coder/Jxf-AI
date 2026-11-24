-- P2 合同域：合同、明细、版本快照与报价转合同关联

create table if not exists contracts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  department_id uuid not null references departments(id) on delete restrict,
  code varchar(40) not null,
  from_quote_id uuid references quotes(id) on delete set null,
  quote_code varchar(40),
  contract_date date not null default current_date,
  sales_user_id uuid references users(id) on delete set null,
  account_id uuid not null references crm_accounts(id) on delete restrict,
  contact_id uuid references crm_contacts(id) on delete set null,
  customer_grade varchar(20),
  account_address varchar(300),
  exporter varchar(160),
  exporter_address varchar(300),
  exporter_phone varchar(60),
  transport_mode varchar(40),
  port_loading varchar(120),
  port_destination varchar(120),
  total_amount numeric(18,4) not null default 0,
  currency varchar(3) not null default 'USD',
  fx_rate numeric(18,6),
  internal_fx_rate numeric(18,6),
  amount_cny numeric(18,2),
  price_term varchar(40),
  price_term_note varchar(500),
  payment_term varchar(120),
  bank_account varchar(160),
  bank_name varchar(160),
  latest_ship_date date,
  shipping_deadline varchar(120),
  documents_note varchar(500),
  inspection_note varchar(500),
  special_note text,
  remark text,
  status varchar(20) not null default 'draft'
    check (status in ('draft', 'pending_approval', 'approved', 'shipping', 'completed', 'cancelled', 'archived')),
  revision_no integer not null default 1,
  submitted_at timestamptz,
  approved_at timestamptz,
  approved_by uuid references users(id) on delete set null,
  rejected_reason varchar(500),
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint contracts_code_unique unique (tenant_id, code),
  constraint contracts_quote_unique unique (tenant_id, from_quote_id)
);

create index if not exists contracts_status_idx on contracts (tenant_id, status, contract_date desc);
create index if not exists contracts_account_idx on contracts (tenant_id, account_id);
create index if not exists contracts_department_idx on contracts (tenant_id, department_id);
create index if not exists contracts_sales_idx on contracts (tenant_id, sales_user_id);
create index if not exists contracts_quote_idx on contracts (tenant_id, from_quote_id);

create table if not exists contract_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  contract_id uuid not null references contracts(id) on delete cascade,
  source_quote_item_id uuid references quote_items(id) on delete set null,
  product_id uuid references products(id) on delete set null,
  line_no integer not null default 0,
  product_code varchar(40),
  customer_sku varchar(80),
  hs_code varchar(40),
  name_cn varchar(200),
  name_en varchar(200),
  spec_cn varchar(200),
  model varchar(120),
  material varchar(120),
  brand varchar(120),
  lead_time varchar(80),
  moq varchar(80),
  carton_spec varchar(120),
  unit varchar(24),
  unit_price numeric(18,4) not null default 0,
  currency varchar(3) not null default 'USD',
  qty numeric(18,3) not null default 0,
  amount numeric(18,2) not null default 0,
  shipped_qty numeric(18,3) not null default 0,
  remaining_qty numeric(18,3) not null default 0,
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

create index if not exists contract_items_contract_idx on contract_items (tenant_id, contract_id, line_no);
create index if not exists contract_items_product_idx on contract_items (tenant_id, product_id);

create table if not exists contract_revisions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  contract_id uuid not null references contracts(id) on delete cascade,
  revision_no integer not null,
  snapshot jsonb not null,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint contract_revisions_unique unique (contract_id, revision_no)
);

create index if not exists contract_revisions_contract_idx
  on contract_revisions (tenant_id, contract_id, revision_no desc);

alter table quotes
  add column if not exists contract_id uuid references contracts(id) on delete set null;

create index if not exists quotes_contract_id_idx on quotes (tenant_id, contract_id);
