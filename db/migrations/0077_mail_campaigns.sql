-- 邮件群发：后台异步任务、收件人明细与批次附件。
--
-- - 任务按收件人逐封发送，runner 每轮只推进少量收件人，支持暂停/继续/取消；
-- - 附件在提交任务时统一落 storage，按批次复用 storage_key，不再每封重复上传；
-- - 定时发送由 scheduled_at 控制，未到点不领取；区间发送由 next_send_at 控制节奏。
create table if not exists mail_campaigns (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  created_by uuid not null references users(id),
  department_id uuid references departments(id) on delete set null,
  -- 轮流发件账号；runner 按收件人顺序取模分配
  account_ids uuid[] not null,
  subject text not null,
  body_text text not null,
  body_html text,
  reply_to text,
  signature_id uuid references mail_signatures(id) on delete set null,
  dsn_requested boolean not null default true,
  mdn_requested boolean not null default false,
  interval_seconds integer not null default 5
    check (interval_seconds between 0 and 3600),
  scheduled_at timestamptz,
  status text not null default 'pending'
    check (status in ('pending', 'running', 'paused', 'done', 'cancelled')),
  total_count integer not null default 0,
  sent_count integer not null default 0,
  failed_count integer not null default 0,
  skipped_count integer not null default 0,
  last_error text,
  -- 下一封最早发送时间：区间节流与异常重试都用它
  next_send_at timestamptz,
  last_run_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
--> statement-breakpoint

create index if not exists mail_campaigns_tenant_idx
  on mail_campaigns (tenant_id, created_at desc);
--> statement-breakpoint

-- runner 只扫待发/运行中的任务，部分索引避免全表扫描
create index if not exists mail_campaigns_due_idx
  on mail_campaigns (next_send_at, scheduled_at)
  where status in ('pending', 'running');
--> statement-breakpoint

create table if not exists mail_campaign_recipients (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  campaign_id uuid not null references mail_campaigns(id) on delete cascade,
  email text not null,
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  -- 实际使用的发件账号与生成的已发送邮件
  account_id uuid references mail_accounts(id) on delete set null,
  message_id uuid,
  reason text,
  attempts integer not null default 0,
  claimed_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (campaign_id, email)
);
--> statement-breakpoint

create index if not exists mail_campaign_recipients_pick_idx
  on mail_campaign_recipients (campaign_id, status, created_at);
--> statement-breakpoint

-- 崩溃恢复：超过阈值仍停在 sending 的收件人会被 sweep 回 pending
create index if not exists mail_campaign_recipients_sending_idx
  on mail_campaign_recipients (claimed_at)
  where status = 'sending';
--> statement-breakpoint

create table if not exists mail_campaign_attachments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  campaign_id uuid not null references mail_campaigns(id) on delete cascade,
  filename text not null,
  storage_key text not null,
  mime text not null,
  size_bytes integer not null,
  sha256 text not null,
  created_at timestamptz not null default now()
);
--> statement-breakpoint

create index if not exists mail_campaign_attachments_campaign_idx
  on mail_campaign_attachments (campaign_id, created_at);
--> statement-breakpoint

-- 群发统计按「收件人地址 + 发件账号 + 时间」回查来信，补一个入站索引避免全表扫描
create index if not exists mail_messages_inbound_from_idx
  on mail_messages (tenant_id, account_id, lower(from_addr), received_at desc)
  where direction = 'in';
