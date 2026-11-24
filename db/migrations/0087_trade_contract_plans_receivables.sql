-- 合同计划、收款计划与应收台账

create table if not exists contract_milestones (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  contract_id uuid not null references contracts(id) on delete cascade,
  seq integer not null default 0,
  name varchar(120) not null,
  planned_date date,
  actual_date date,
  status varchar(20) not null default 'pending'
    check (status in ('pending', 'done', 'delayed')),
  remark varchar(500),
  created_at timestamptz not null default now()
);

create index if not exists contract_milestones_contract_idx
  on contract_milestones (tenant_id, contract_id, seq);

create table if not exists contract_payment_plans (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  contract_id uuid not null references contracts(id) on delete cascade,
  seq integer not null default 0,
  name varchar(120) not null,
  due_date date,
  ratio numeric(8,4),
  amount numeric(18,2) not null default 0,
  currency varchar(3) not null default 'USD',
  status varchar(20) not null default 'planned'
    check (status in ('planned', 'invoiced', 'received', 'overdue')),
  received_amount numeric(18,2) not null default 0,
  remark varchar(500),
  created_at timestamptz not null default now()
);

create index if not exists contract_payment_plans_contract_idx
  on contract_payment_plans (tenant_id, contract_id, seq);

create table if not exists receivables (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  contract_id uuid not null references contracts(id) on delete cascade,
  shipment_id uuid unique references contract_shipments(id) on delete cascade,
  invoice_no varchar(60),
  invoice_date date,
  due_date date,
  currency varchar(3) not null default 'USD',
  amount numeric(18,2) not null default 0,
  received_amount numeric(18,2) not null default 0,
  status varchar(20) not null default 'open'
    check (status in ('open', 'partial', 'paid', 'overdue')),
  remark varchar(500),
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists receivables_contract_idx
  on receivables (tenant_id, contract_id, invoice_date desc);
create index if not exists receivables_status_idx
  on receivables (tenant_id, status, invoice_date desc);

create table if not exists receivable_payments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  receivable_id uuid not null references receivables(id) on delete cascade,
  paid_at date not null default current_date,
  amount numeric(18,2) not null default 0,
  method varchar(40),
  note varchar(500),
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists receivable_payments_receivable_idx
  on receivable_payments (tenant_id, receivable_id, paid_at desc);

-- 已存在的出货记录回填应收
insert into receivables (
  tenant_id, contract_id, shipment_id, invoice_no, invoice_date, currency, amount, created_by
)
select s.tenant_id, s.contract_id, s.id, s.invoice_no, s.ship_date, c.currency,
       coalesce((select sum(si.amount) from contract_shipment_items si where si.shipment_id = s.id), 0),
       s.created_by
  from contract_shipments s
  join contracts c on c.id = s.contract_id
 where not exists (select 1 from receivables r where r.shipment_id = s.id);
