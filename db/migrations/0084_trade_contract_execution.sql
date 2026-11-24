-- P2 合同执行：出货登记、执行状态、相关文件与合同级海关编码

alter table contracts
  add column if not exists customs_code varchar(40),
  add column if not exists execution_status varchar(20) not null default 'not_started'
    check (execution_status in ('not_started', 'partial', 'completed'));

create index if not exists contracts_execution_idx on contracts (tenant_id, execution_status);

create table if not exists contract_shipments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  contract_id uuid not null references contracts(id) on delete cascade,
  invoice_no varchar(60),
  ship_date date not null default current_date,
  transport_mode varchar(40),
  port_loading varchar(120),
  port_destination varchar(120),
  bl_no varchar(120),
  documents_note varchar(500),
  remark varchar(500),
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists contract_shipments_contract_idx
  on contract_shipments (tenant_id, contract_id, ship_date desc);

create table if not exists contract_shipment_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  shipment_id uuid not null references contract_shipments(id) on delete cascade,
  contract_item_id uuid not null references contract_items(id) on delete restrict,
  qty numeric(18,3) not null default 0,
  amount numeric(18,2),
  remark varchar(500),
  created_at timestamptz not null default now()
);

create index if not exists contract_shipment_items_shipment_idx
  on contract_shipment_items (tenant_id, shipment_id);
create index if not exists contract_shipment_items_item_idx
  on contract_shipment_items (tenant_id, contract_item_id);

create table if not exists contract_documents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  contract_id uuid not null references contracts(id) on delete cascade,
  name varchar(200) not null,
  storage_key varchar(400) not null,
  mime varchar(120),
  size_bytes integer not null default 0,
  uploaded_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists contract_documents_contract_idx
  on contract_documents (tenant_id, contract_id, created_at desc);
