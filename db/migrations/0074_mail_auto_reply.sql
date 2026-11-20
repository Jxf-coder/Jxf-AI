-- 自动回复：每个发件邮箱一份配置；只对首次来信回复，并记录回复日志用于去重。
create table if not exists mail_auto_replies (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  department_id uuid not null references departments(id),
  account_id uuid not null unique references mail_accounts(id) on delete cascade,
  enabled boolean not null default false,
  schedule_mode text not null default 'off_hours'
    check (schedule_mode in ('off_hours', 'always', 'date_range')),
  work_start time not null default '09:00',
  work_end time not null default '18:00',
  range_start timestamptz,
  range_end timestamptz,
  subject text not null default '已收到您的邮件',
  body text not null default '',
  include_signature boolean not null default true,
  cooldown_hours integer not null default 24
    check (cooldown_hours between 1 and 720),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
--> statement-breakpoint

create table if not exists mail_auto_reply_log (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  account_id uuid not null references mail_accounts(id) on delete cascade,
  recipient_email text not null,
  inbound_message_id text not null,
  replied_at timestamptz not null default now()
);
--> statement-breakpoint

-- 同一封来信只回复一次
create unique index if not exists mail_auto_reply_log_message_uq
  on mail_auto_reply_log (account_id, inbound_message_id);
--> statement-breakpoint

-- 同一收件人在冷却窗口内只回复一次
create index if not exists mail_auto_reply_log_recipient_idx
  on mail_auto_reply_log (tenant_id, account_id, recipient_email, replied_at desc);
