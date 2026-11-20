-- ============================================================================
-- 邮件增强：未回复提醒去重 + 按域名历史补拉任务
--
-- mail_reply_reminders：每个入站客户邮件最多提醒一次，供后台提醒任务去重。
-- mail_backfill_tasks：一次性历史补拉任务；按邮箱串行（同一邮箱只允许 1 个
--   排队/运行中的任务），租户级并发上限由后台 runner 领取时保证（恒定 2）。
-- ============================================================================

create table if not exists mail_reply_reminders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  account_id uuid not null references mail_accounts(id) on delete cascade,
  message_id uuid not null references mail_messages(id) on delete cascade,
  reminded_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (tenant_id, message_id)
);

create index if not exists mail_reply_reminders_account_idx
  on mail_reply_reminders (tenant_id, account_id, reminded_at desc);

--> statement-breakpoint

create table if not exists mail_backfill_tasks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  account_id uuid not null references mail_accounts(id) on delete cascade,
  crm_account_id uuid references crm_accounts(id) on delete set null,
  created_by uuid references users(id) on delete set null,
  domain text not null check (length(domain) between 3 and 253),
  window_start timestamptz not null,
  window_end timestamptz not null,
  -- 阶段：先补收件箱（from 域名），再补已发送（to 域名）
  phase text not null default 'inbox' check (phase in ('inbox', 'sent')),
  status text not null default 'pending'
    check (status in ('pending', 'running', 'completed', 'failed', 'cancelled')),
  cursor_uid integer not null default 0,
  processed integer not null default 0,
  inserted integer not null default 0,
  skipped integer not null default 0,
  attempts integer not null default 0,
  error text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now()
);

-- 同一邮箱同一时刻只允许 1 个补拉任务（排队中或运行中）
create unique index if not exists mail_backfill_tasks_active_idx
  on mail_backfill_tasks (account_id)
  where status in ('pending', 'running');

create index if not exists mail_backfill_tasks_tenant_status_idx
  on mail_backfill_tasks (tenant_id, status, created_at);
