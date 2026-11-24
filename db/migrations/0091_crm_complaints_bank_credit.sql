-- 客户档案三个业务页签：投诉历史、银行信息、中信保额度。
--
-- crm_complaints          投诉与索赔记录，状态 open/closed，可关联合同与发票
-- crm_bank_accounts       客户收款账户，账号只存密文与后 4 位，完整账号经函数按权限读取
-- crm_credit_insurances   中信保买方限额与使用比例
create table if not exists crm_complaints (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  department_id uuid not null references departments(id),
  account_id uuid not null references crm_accounts(id) on delete cascade,
  contact_id uuid references crm_contacts(id) on delete set null,
  complaint_type text,
  contract_id uuid references contracts(id) on delete set null,
  invoice_no text,
  title text not null,
  description text,
  recorded_by uuid references users(id) on delete set null,
  recorded_at date not null default current_date,
  handler_user_id uuid references users(id) on delete set null,
  claim_amount numeric(16,2),
  currency text not null default 'USD',
  status text not null default 'open' check (status in ('open', 'closed')),
  closed_at timestamptz,
  result text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
--> statement-breakpoint

create index if not exists crm_complaints_account_idx
  on crm_complaints (tenant_id, account_id, recorded_at desc);
--> statement-breakpoint

create table if not exists crm_bank_accounts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  department_id uuid not null references departments(id),
  account_id uuid not null references crm_accounts(id) on delete cascade,
  beneficiary text not null,
  bank_name text,
  bank_address text,
  swift_code text,
  account_no_enc text not null,
  account_no_last4 text not null,
  currency text not null default 'USD',
  is_primary boolean not null default false,
  remark text,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
--> statement-breakpoint

create index if not exists crm_bank_accounts_account_idx
  on crm_bank_accounts (tenant_id, account_id, is_primary desc, created_at);
--> statement-breakpoint

create table if not exists crm_credit_insurances (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  department_id uuid not null references departments(id),
  account_id uuid not null references crm_accounts(id) on delete cascade,
  buyer_code text,
  buyer_name text,
  buyer_country text,
  buyer_address text,
  limit_amount numeric(16,2),
  limit_unused numeric(16,2),
  used_percent numeric(5,2),
  currency text not null default 'USD',
  effective_on date,
  special_terms text,
  remark text,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
--> statement-breakpoint

create index if not exists crm_credit_insurances_account_idx
  on crm_credit_insurances (tenant_id, account_id, effective_on desc);
