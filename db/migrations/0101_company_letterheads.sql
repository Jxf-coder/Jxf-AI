-- 企业抬头库：租户级多份公司抬头，供报价单等单据信纸复用。
--
-- - 一个租户可维护多份抬头（多主体 / 多出口公司 / 多品牌），并指定一份默认抬头；
-- - 默认抬头的唯一性由部分唯一索引兜底，应用层在「设默认 / 停用 / 删除」时保证顺延；
-- - LOGO 只存相对 key（uploads/<租户ID>/company-logos/...），文件走 storage 层统一校验。

create table if not exists company_letterheads (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  -- 抬头名称 / 标识：用于列表与下拉框区分（如「主公司」「出口主体」）
  name text not null,
  -- 英文公司名称（报价单信纸使用）
  company_name text not null,
  address text,
  tel text,
  email text,
  logo_key text,
  logo_mime text,
  logo_name text,
  logo_size_bytes integer not null default 0,
  is_default boolean not null default false,
  status text not null default 'active' check (status in ('active', 'inactive')),
  sort_order integer not null default 0,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint company_letterheads_name_unique unique (tenant_id, name)
);
--> statement-breakpoint

create index if not exists company_letterheads_list_idx
  on company_letterheads (tenant_id, status, is_default desc, sort_order, created_at);
--> statement-breakpoint

-- 同一租户同一时刻只能有一份默认抬头
create unique index if not exists company_letterheads_default_unique
  on company_letterheads (tenant_id)
  where is_default;
