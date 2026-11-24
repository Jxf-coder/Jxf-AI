-- 提醒规则：按部门保存规则的开关、严重度与阈值覆盖。
--
-- 没有记录时由代码目录（src/lib/crm/reminder-rules.ts）提供默认值；
-- 这里只存被人工调整过的部门规则，避免为每个租户预置行。
-- 当前覆盖三条规则：mail.no_reply、contract.receivable_due、crm.next_follow_due。
create table if not exists reminder_rules (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  department_id uuid not null references departments(id) on delete cascade,
  rule_key text not null,
  enabled boolean not null default true,
  severity text not null default 'normal' check (severity in ('normal', 'high', 'critical')),
  threshold_minutes integer not null default 0
    check (threshold_minutes >= 0 and threshold_minutes <= 43200),
  updated_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint reminder_rules_unique unique (tenant_id, department_id, rule_key)
);
--> statement-breakpoint

create index if not exists reminder_rules_department_idx
  on reminder_rules (tenant_id, department_id);
