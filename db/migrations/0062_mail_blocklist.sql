-- 0062 邮件黑名单
--
-- 按租户保存被拦截的发件人邮箱或域名，收信同步时命中的来信直接进垃圾箱。
-- 表本身只存规则；RLS 与授权见 db/policies/058_mail_blocklist.sql。

create table if not exists mail_blocklist (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  department_id uuid not null references departments(id) on delete restrict,
  pattern text not null,
  note text,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
--> statement-breakpoint

create unique index if not exists mail_blocklist_pattern_unique
  on mail_blocklist (tenant_id, lower(pattern));
--> statement-breakpoint

create index if not exists mail_blocklist_tenant_idx
  on mail_blocklist (tenant_id, created_at desc);
