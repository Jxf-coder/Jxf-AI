-- P0 邮件同步运行态：账号级租约、待同步请求与失败退避。
--
-- 目标：同一邮箱在任意时刻只被一个执行者同步（多标签页、前后台、runner 共用同一把锁），
-- 页面打开只登记请求而不等待 IMAP，失败按退避重试而不是每轮硬顶。
--
-- 时间一律用数据库 now()，避免应用进程间时钟偏差；0111 为纯加列，回滚时保留不动。

alter table mail_accounts
  add column if not exists sync_lock_owner uuid,
  add column if not exists sync_lock_until timestamptz,
  add column if not exists sync_requested_at timestamptz,
  add column if not exists sync_backoff_until timestamptz;
--> statement-breakpoint

-- 后台每轮先领取「有人主动请求」的邮箱，再按 last_sync_at 补到期邮箱
create index if not exists mail_accounts_sync_requested_idx
  on mail_accounts (status, sync_requested_at)
  where sync_requested_at is not null;
--> statement-breakpoint

create index if not exists mail_accounts_last_sync_idx
  on mail_accounts (status, last_sync_at);
