-- 多签名：每人可维护多条签名，可绑定某个发件邮箱并设为该邮箱的默认签名。
-- 主键由 user_id 改为 id；user_id 保留用于「仅本人可见可改」的 RLS 判定。
alter table mail_signatures
  add column if not exists id uuid default gen_random_uuid(),
  add column if not exists name text not null default '默认签名',
  add column if not exists account_id uuid references mail_accounts(id) on delete set null,
  add column if not exists is_default boolean not null default false,
  add column if not exists created_at timestamptz not null default now();
--> statement-breakpoint

alter table mail_signatures drop constraint if exists mail_signatures_pkey;
--> statement-breakpoint

alter table mail_signatures alter column id set not null;
--> statement-breakpoint

alter table mail_signatures add constraint mail_signatures_pkey primary key (id);
--> statement-breakpoint

create index if not exists mail_signatures_user_idx
  on mail_signatures (tenant_id, user_id, created_at desc);
--> statement-breakpoint

-- 同一作用域（本人 + 同一绑定邮箱）最多一个默认签名
create unique index if not exists mail_signatures_default_account_idx
  on mail_signatures (user_id, account_id)
  where is_default and account_id is not null;
--> statement-breakpoint

create unique index if not exists mail_signatures_default_global_idx
  on mail_signatures (user_id)
  where is_default and account_id is null;
