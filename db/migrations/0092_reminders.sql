-- 提醒中心：提醒实例与提醒事件。
--
-- reminders        一条提醒对应一个规则命中的业务对象，dedupe_key 保证同一对象
--                  在同一时间窗内只生成一次；由后台 runner 以 owner 连接生成。
-- reminder_events  提醒的关键动作流水：created / sent / acked / snoozed / done。
--
-- 规则目录当前在代码侧维护（src/lib/crm/reminders.ts），只落地有真实数据源的三条：
--   mail.no_reply、contract.receivable_due、crm.next_follow_due。
create table if not exists reminders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  department_id uuid references departments(id) on delete set null,
  rule_key text not null,
  target_type text not null
    check (target_type in ('customer', 'mail', 'quote', 'contract', 'sample', 'receivable', 'interaction')),
  target_id uuid not null,
  summary text not null,
  severity text not null default 'normal' check (severity in ('normal', 'high', 'critical')),
  assignee_user_id uuid references users(id) on delete set null,
  due_at timestamptz,
  status text not null default 'open' check (status in ('open', 'snoozed', 'acked', 'done')),
  dedupe_key text not null,
  sent_at timestamptz,
  acked_at timestamptz,
  snoozed_until timestamptz,
  escalated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint reminders_dedupe_unique unique (tenant_id, dedupe_key)
);
--> statement-breakpoint

-- 未处理清单：按严重度与到期日排序
create index if not exists reminders_open_idx
  on reminders (tenant_id, status, severity, due_at)
  where status in ('open', 'snoozed');
--> statement-breakpoint

-- 我的提醒：按负责人过滤未处理项
create index if not exists reminders_assignee_idx
  on reminders (tenant_id, assignee_user_id, status, due_at);
--> statement-breakpoint

create table if not exists reminder_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  reminder_id uuid not null references reminders(id) on delete cascade,
  event text not null check (event in ('created', 'sent', 'acked', 'snoozed', 'done')),
  actor_user_id uuid references users(id) on delete set null,
  note text,
  created_at timestamptz not null default now()
);
--> statement-breakpoint

create index if not exists reminder_events_reminder_idx
  on reminder_events (tenant_id, reminder_id, created_at desc);
