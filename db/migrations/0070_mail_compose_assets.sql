-- 邮件写作资产：模板（团队共用）、签名与常用语（个人）。
-- 模板由 L1/L2 维护，签名与常用语仅本人可见可改。
create table if not exists mail_templates (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  department_id uuid not null references departments(id),
  name text not null check (length(btrim(name)) between 1 and 120),
  subject text not null default '',
  body text not null default '',
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
--> statement-breakpoint

create index if not exists mail_templates_tenant_idx
  on mail_templates (tenant_id, updated_at desc);
--> statement-breakpoint

create table if not exists mail_signatures (
  user_id uuid primary key references users(id) on delete cascade,
  tenant_id uuid not null,
  content text not null default '',
  updated_at timestamptz not null default now()
);
--> statement-breakpoint

create table if not exists mail_quick_replies (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  user_id uuid not null references users(id) on delete cascade,
  title text not null check (length(btrim(title)) between 1 and 60),
  content text not null,
  created_at timestamptz not null default now()
);
--> statement-breakpoint

create index if not exists mail_quick_replies_user_idx
  on mail_quick_replies (tenant_id, user_id, created_at desc);
