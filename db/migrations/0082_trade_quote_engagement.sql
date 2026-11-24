-- P2 报价域增强：发送邮件、客户确认证据、转合同占位、明细扩展字段与相关文档

alter table quotes
  add column if not exists sent_to text,
  add column if not exists sent_mail_id uuid,
  add column if not exists contract_code varchar(40),
  add column if not exists converted_at timestamptz,
  add column if not exists converted_by uuid references users(id) on delete set null;

alter table quote_items
  add column if not exists model varchar(120),
  add column if not exists material varchar(120),
  add column if not exists brand varchar(120),
  add column if not exists lead_time varchar(80),
  add column if not exists moq varchar(80),
  add column if not exists carton_spec varchar(120);

create index if not exists quotes_contract_code_idx on quotes (tenant_id, contract_code);

-- 客户确认证据：报价进入 accepted 时留档，支持邮件回复、签字回传、聊天记录、附件或纯备注
create table if not exists quote_confirmations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  quote_id uuid not null references quotes(id) on delete cascade,
  evidence_type varchar(20) not null default 'note'
    check (evidence_type in ('email', 'signed', 'chat', 'file', 'note')),
  note text,
  mail_message_id uuid,
  file_storage_key varchar(400),
  file_name varchar(200),
  file_mime varchar(120),
  file_size_bytes integer,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists quote_confirmations_quote_idx
  on quote_confirmations (tenant_id, quote_id, created_at desc);

-- 报价相关文档：询价单、图纸、客户确认件等，跟随报价可见性与写权限
create table if not exists quote_documents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  quote_id uuid not null references quotes(id) on delete cascade,
  name varchar(200) not null,
  storage_key varchar(400) not null,
  mime varchar(120),
  size_bytes integer not null default 0,
  uploaded_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists quote_documents_quote_idx
  on quote_documents (tenant_id, quote_id, created_at desc);
