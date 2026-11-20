-- ============================================================================
-- 邮件域基础：邮箱账号、邮件、附件与独立加密凭据
--
-- 设计要点：
--   - mail_accounts 支持 Gmail 应用专用密码与通用 IMAP/SMTP 两种接入；
--     密码/应用专用密码只存密文，明文永不入库，前端只展示末 4 位；
--   - 首次接入只回拉最近 90 天（initial_window_days），sync_cursor 存同步游标；
--   - 邮件与附件本体走 public/uploads，库里只存相对 storage_key 与校验信息；
--   - crm_interactions.mail_message_id 加唯一索引，防止同一封邮件重复归档。
-- ============================================================================

create table if not exists mail_accounts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  department_id uuid not null references departments(id) on delete restrict,
  owner_user_id uuid references users(id) on delete set null,
  provider text not null check (provider in ('gmail', 'custom')),
  auth_type text not null default 'password' check (auth_type in ('password')),
  email text not null,
  display_name text,
  username text not null,
  secret_last4 text,
  imap_host text not null,
  imap_port integer not null default 993 check (imap_port between 1 and 65535),
  imap_tls boolean not null default true,
  smtp_host text not null,
  smtp_port integer not null default 465 check (smtp_port between 1 and 65535),
  smtp_tls boolean not null default true,
  charset text not null default 'UTF-8',
  visibility text not null default 'private' check (visibility in ('private', 'department', 'shared')),
  initial_window_days integer not null default 90 check (initial_window_days between 1 and 3650),
  sync_cursor text,
  last_sync_at timestamptz,
  last_tested_at timestamptz,
  last_error text,
  status text not null default 'active' check (status in ('active', 'disabled', 'error')),
  created_by uuid references users(id) on delete set null,
  updated_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- 强制安全传输：TLS/SSL 关闭的账号不允许入库
  constraint mail_accounts_tls_required check (imap_tls and smtp_tls)
);
--> statement-breakpoint

create unique index if not exists mail_accounts_email_idx
  on mail_accounts (tenant_id, lower(email));
--> statement-breakpoint

create index if not exists mail_accounts_department_idx
  on mail_accounts (tenant_id, department_id, status);
--> statement-breakpoint

create index if not exists mail_accounts_owner_idx
  on mail_accounts (tenant_id, owner_user_id);
--> statement-breakpoint

-- 独立加密凭据表：只由 SECURITY DEFINER 函数读写，业务角色没有任何直接权限
create table if not exists mail_account_secrets (
  account_id uuid primary key references mail_accounts(id) on delete cascade,
  tenant_id uuid not null,
  secret_enc text not null,
  updated_at timestamptz not null default now()
);
--> statement-breakpoint

create table if not exists mail_messages (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  account_id uuid not null references mail_accounts(id) on delete cascade,
  message_id text not null check (length(message_id) between 1 and 998),
  thread_key text,
  direction text not null default 'in' check (direction in ('in', 'out')),
  from_addr text,
  to_addrs text[] not null default '{}'::text[],
  cc_addrs text[] not null default '{}'::text[],
  bcc_addrs text[] not null default '{}'::text[],
  subject text,
  body_text text,
  body_html text,
  sent_at timestamptz,
  received_at timestamptz,
  is_read boolean not null default false,
  has_attachments boolean not null default false,
  raw_headers jsonb,
  created_at timestamptz not null default now()
);
--> statement-breakpoint

-- 同一账号下同一 Message-ID 只入库一次，重复拉取幂等
create unique index if not exists mail_messages_dedupe_idx
  on mail_messages (tenant_id, account_id, message_id);
--> statement-breakpoint

create index if not exists mail_messages_timeline_idx
  on mail_messages (tenant_id, account_id, sent_at desc);
--> statement-breakpoint

create table if not exists mail_attachments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  message_id uuid not null references mail_messages(id) on delete cascade,
  filename text not null,
  storage_key text not null,
  mime text,
  size_bytes bigint not null default 0 check (size_bytes >= 0),
  sha256 text,
  content_id text,
  created_at timestamptz not null default now()
);
--> statement-breakpoint

create index if not exists mail_attachments_message_idx
  on mail_attachments (tenant_id, message_id);
--> statement-breakpoint

-- 邮件归档到联系记录：一封邮件最多对应一条联系记录
alter table crm_interactions
  add column if not exists mail_message_id uuid references mail_messages(id) on delete set null;
--> statement-breakpoint

create unique index if not exists crm_interactions_mail_message_idx
  on crm_interactions (tenant_id, mail_message_id)
  where mail_message_id is not null;
