-- 退信抑制：硬退信地址与手动抑制名单，发信前统一拦截，避免持续向无效地址发信。
-- 系统自动写入走 app.record_mail_suppression()（SECURITY DEFINER），人工维护走邮件设置。
create table if not exists mail_suppressions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  department_id uuid references departments(id),
  email text not null check (length(btrim(email)) between 3 and 320),
  reason text not null default 'manual'
    check (reason in ('hard_bounce', 'manual')),
  note text,
  source_account_id uuid references mail_accounts(id) on delete set null,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
--> statement-breakpoint

-- 邮箱一律以小写存储，同租户内同一地址只保留一条
create unique index if not exists mail_suppressions_email_uq
  on mail_suppressions (tenant_id, email);
--> statement-breakpoint

create index if not exists mail_suppressions_tenant_idx
  on mail_suppressions (tenant_id, created_at desc);
