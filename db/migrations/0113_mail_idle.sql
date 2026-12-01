-- P2 IMAP IDLE：选主租约与账号级降级状态。
--
-- 1. mail_idle_leases：每个邮箱同一时刻只允许一个 runner 持有 IDLE 连接；
-- 2. mail_accounts 增加 idle_state / idle_fail_count / idle_backoff_until / idle_last_error；
-- 3. 0113 为纯加表/加列，回滚时置空租约并保留结构。

create table if not exists mail_idle_leases (
  account_id uuid primary key references mail_accounts(id) on delete cascade,
  owner_id text not null,
  expires_at timestamptz not null,
  updated_at timestamptz not null default now()
);
--> statement-breakpoint

create index if not exists mail_idle_leases_expires_idx
  on mail_idle_leases (expires_at);
--> statement-breakpoint

alter table mail_accounts
  add column if not exists idle_state text not null default 'supported',
  add column if not exists idle_fail_count integer not null default 0,
  add column if not exists idle_backoff_until timestamptz,
  add column if not exists idle_last_error text;
--> statement-breakpoint

alter table mail_accounts drop constraint if exists mail_accounts_idle_state_check;
--> statement-breakpoint

alter table mail_accounts add constraint mail_accounts_idle_state_check
  check (idle_state in ('supported', 'disabled', 'backoff'));
