-- ============================================================================
-- 0106 客户去重基础设施
--
-- 1) 归一列：邮箱统一小写去空白，电话类只保留数字，供查重与索引使用。
--    生成列随原列自动维护，业务写入无需关心。
-- 2) 免尾缀域名清单：这些公共邮箱域名不参与跨档案查重（gmail / qq / 163 等）。
--    每个租户独立一份，后续在 CRM 设置中维护。
-- ============================================================================

alter table crm_accounts
  add column if not exists email_norm text
    generated always as (lower(btrim(coalesce(email, '')))) stored,
  add column if not exists phone_norm text
    generated always as (regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g')) stored;
--> statement-breakpoint

alter table crm_contacts
  add column if not exists email_norm text
    generated always as (lower(btrim(coalesce(email, '')))) stored,
  add column if not exists mobile_norm text
    generated always as (regexp_replace(coalesce(mobile, ''), '[^0-9]', '', 'g')) stored,
  add column if not exists phone_norm text
    generated always as (regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g')) stored,
  add column if not exists whatsapp_norm text
    generated always as (regexp_replace(coalesce(whatsapp, ''), '[^0-9]', '', 'g')) stored;
--> statement-breakpoint

-- 查重只扫在用档案，用部分索引避免空值与归档档案占空间
create index if not exists crm_accounts_email_norm_idx
  on crm_accounts (tenant_id, email_norm)
  where email_norm <> '';
--> statement-breakpoint

create index if not exists crm_accounts_phone_norm_idx
  on crm_accounts (tenant_id, phone_norm)
  where phone_norm <> '';
--> statement-breakpoint

create index if not exists crm_contacts_email_norm_idx
  on crm_contacts (tenant_id, email_norm)
  where email_norm <> '';
--> statement-breakpoint

create index if not exists crm_contacts_mobile_norm_idx
  on crm_contacts (tenant_id, mobile_norm)
  where mobile_norm <> '';
--> statement-breakpoint

create index if not exists crm_contacts_phone_norm_idx
  on crm_contacts (tenant_id, phone_norm)
  where phone_norm <> '';
--> statement-breakpoint

create index if not exists crm_contacts_whatsapp_norm_idx
  on crm_contacts (tenant_id, whatsapp_norm)
  where whatsapp_norm <> '';
--> statement-breakpoint

create table if not exists trade_dedup_domains (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  domain text not null,
  enabled boolean not null default true,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint trade_dedup_domains_unique unique (tenant_id, domain),
  constraint trade_dedup_domains_lowercase check (domain = lower(domain) and domain <> '')
);
--> statement-breakpoint

create index if not exists trade_dedup_domains_tenant_idx
  on trade_dedup_domains (tenant_id)
  where enabled;
--> statement-breakpoint

-- 按现有租户预置默认免尾缀域名（公共邮箱不参与跨档案查重）
insert into trade_dedup_domains (tenant_id, domain)
select t.tenant_id, d.domain
  from (select distinct tenant_id from memberships) t
 cross join (
   values
     ('gmail.com'), ('outlook.com'), ('hotmail.com'), ('foxmail.com'),
     ('yahoo.com'), ('qq.com'), ('163.com'), ('126.com'), ('icloud.com'), ('me.com')
 ) as d(domain)
on conflict (tenant_id, domain) do nothing;
