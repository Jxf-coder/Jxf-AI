-- P1 静默增量更新：范围版本与分页冻结所需的更新时间戳。
--
-- 1. mail_accounts.last_new_at：最近一次有新邮件入库的时间，供状态展示；
-- 2. mail_messages.updated_at：pulse 的版本来源，也是第 2 页起 snapshot 冻结的依据；
-- 3. BEFORE UPDATE 触发器只维护时间戳，不改业务字段；触发器幂等创建。
--
-- 0112 为纯加列/加触发器，对旧代码无副作用，回滚时保留不动。

alter table mail_accounts
  add column if not exists last_new_at timestamptz;
--> statement-breakpoint

alter table mail_messages
  add column if not exists updated_at timestamptz not null default now();
--> statement-breakpoint

create or replace function app.mail_messages_touch_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
begin
  new.updated_at := now();
  return new;
end;
$fn$;
--> statement-breakpoint

drop trigger if exists mail_messages_touch_updated_at on mail_messages;
--> statement-breakpoint

create trigger mail_messages_touch_updated_at
  before update on mail_messages
  for each row
  execute function app.mail_messages_touch_updated_at();
--> statement-breakpoint

-- pulse 版本按「租户 + 文件夹」聚合 updated_at
create index if not exists mail_messages_folder_updated_idx
  on mail_messages (tenant_id, folder, updated_at);
--> statement-breakpoint

-- 按邮箱筛选时的同维度索引
create index if not exists mail_messages_account_folder_updated_idx
  on mail_messages (account_id, folder, updated_at);
