-- 081 客户去重：查重探针、并发锁与免尾缀域名可见性
--
-- 口径（阶段 1）：
--   - 邮箱（企业域）跨档案重复 = 硬拦截；命中免尾缀清单的公共邮箱不参与查重
--   - 同一档案内两个联系人邮箱相同 = 硬拦截
--   - 电话 / 手机 / WhatsApp 归一为纯数字后完全相等（含国码区号）= 硬拦截
--   - 7–10 位纯短号且无 + 前缀 = 强提醒
--   - 名称 + 国家 / 地区相同 = 强提醒；名称单独重复不提示
--   - 只扫在用档案（archived_at 为空且未被合并）
--
-- 隐私：跨档案命中只返回负责人掩码（首字 + *），不返回客户名、编码、联系方式。
-- 全函数只做串行语句，由调用方事务包裹。

create or replace function app.crm_dedup_normalize_phone(p_value text) returns text
language sql
immutable
as $fn$
  select regexp_replace(coalesce(p_value, ''), '[^0-9]', '', 'g')
$fn$;

create or replace function app.crm_dedup_normalize_name(p_value text) returns text
language sql
immutable
as $fn$
  select regexp_replace(
           regexp_replace(lower(coalesce(p_value, '')), '[[:space:]　]+', '', 'g'),
           '[()（）【】\[\]·.,，。\-_/\\]', '', 'g'
         )
$fn$;

create or replace function app.crm_dedup_mask(p_name text) returns text
language sql
immutable
as $fn$
  select case
           when coalesce(btrim(p_name), '') = '' then '*'
           else left(btrim(p_name), 1) || '*'
         end
$fn$;

create or replace function app.crm_dedup_probe(
  p_scope text,
  p_email text default null,
  p_phone text default null,
  p_mobile text default null,
  p_whatsapp text default null,
  p_name text default null,
  p_region text default null,
  p_exclude_account uuid default null,
  p_exclude_contact uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_tenant uuid := app.current_tenant_id();
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_domain text;
  v_free boolean := false;
  v_block jsonb := '[]'::jsonb;
  v_warn jsonb := '[]'::jsonb;
  v_owner text;
  v_phone text;
  v_raw text;
  v_phone_blocked boolean := false;
begin
  if v_tenant is null then
    raise exception 'missing identity' using errcode = '42501';
  end if;

  -- 免尾缀域名：命中的邮箱完全不参与查重（不拦截、不提醒）
  if v_email <> '' and position('@' in v_email) > 1 then
    v_domain := split_part(v_email, '@', 2);
    select exists (
             select 1
               from trade_dedup_domains d
              where d.tenant_id = v_tenant
                and d.domain = v_domain
                and d.enabled
           )
      into v_free;
  end if;

  -- 1. 邮箱跨档案：先查档案邮箱，再查联系人邮箱
  if v_email <> '' and not v_free then
    select app.crm_dedup_mask(u.name)
      into v_owner
      from crm_accounts a
      left join users u on u.id = a.owner_user_id
     where a.tenant_id = v_tenant
       and a.archived_at is null
       and a.merged_into_id is null
       and a.email_norm = v_email
       and (p_exclude_account is null or a.id <> p_exclude_account)
     limit 1;

    if v_owner is null then
      select app.crm_dedup_mask(u.name)
        into v_owner
        from crm_contacts c
        join crm_accounts a on a.id = c.account_id
        left join users u on u.id = a.owner_user_id
       where c.tenant_id = v_tenant
         and a.archived_at is null
         and a.merged_into_id is null
         and c.email_norm = v_email
         and (p_exclude_account is null or c.account_id <> p_exclude_account)
         and (p_exclude_contact is null or c.id <> p_exclude_contact)
       limit 1;
    end if;

    if v_owner is not null then
      v_block := v_block || jsonb_build_array(
        jsonb_build_object('reason', 'email', 'owner', v_owner, 'key', 'email')
      );
    end if;
  end if;

  -- 2. 同一档案内联系人邮箱重复（仅联系人作用域）
  if p_scope = 'contact' and v_email <> '' and p_exclude_account is not null then
    if exists (
      select 1
        from crm_contacts c
       where c.account_id = p_exclude_account
         and c.email_norm = v_email
         and (p_exclude_contact is null or c.id <> p_exclude_contact)
    ) then
      v_block := v_block || jsonb_build_array(
        jsonb_build_object('reason', 'same_account_email', 'owner', null, 'key', 'email')
      );
    end if;
  end if;

  -- 3. 电话 / 手机 / WhatsApp 跨档案（归一为纯数字后完全相等）
  foreach v_raw in array array[p_phone, p_mobile, p_whatsapp] loop
    v_phone := app.crm_dedup_normalize_phone(v_raw);
    continue when v_phone = '';

    -- 纯短号：7–10 位且输入里没有 + 国码前缀，判重不可靠，只强提醒
    if position('+' in btrim(coalesce(v_raw, ''))) = 0
       and length(v_phone) between 7 and 10
       and not exists (
         select 1 from jsonb_array_elements(v_warn) e where e->>'reason' = 'short_phone'
       ) then
      v_warn := v_warn || jsonb_build_array(
        jsonb_build_object(
          'reason', 'short_phone',
          'owner', null,
          'key', case
                   when v_raw is not distinct from p_phone then 'phone'
                   when v_raw is not distinct from p_mobile then 'mobile'
                   else 'whatsapp'
                 end
        )
      );
    end if;

    continue when v_phone_blocked;

    select app.crm_dedup_mask(u.name)
      into v_owner
      from crm_accounts a
      left join users u on u.id = a.owner_user_id
     where a.tenant_id = v_tenant
       and a.archived_at is null
       and a.merged_into_id is null
       and a.phone_norm = v_phone
       and (p_exclude_account is null or a.id <> p_exclude_account)
     limit 1;

    if v_owner is null then
      select app.crm_dedup_mask(u.name)
        into v_owner
        from crm_contacts c
        join crm_accounts a on a.id = c.account_id
        left join users u on u.id = a.owner_user_id
       where c.tenant_id = v_tenant
         and a.archived_at is null
         and a.merged_into_id is null
         and (
           c.mobile_norm = v_phone
           or c.phone_norm = v_phone
           or c.whatsapp_norm = v_phone
         )
         and (p_exclude_account is null or c.account_id <> p_exclude_account)
         and (p_exclude_contact is null or c.id <> p_exclude_contact)
       limit 1;
    end if;

    if v_owner is not null then
      v_phone_blocked := true;
      v_block := v_block || jsonb_build_array(
        jsonb_build_object(
          'reason', 'phone',
          'owner', v_owner,
          'key', case
                   when v_raw is not distinct from p_phone then 'phone'
                   when v_raw is not distinct from p_mobile then 'mobile'
                   else 'whatsapp'
                 end
        )
      );
    end if;
  end loop;

  -- 4. 名称 + 国家 / 地区相同（仅档案作用域，强提醒）
  if p_scope = 'account'
     and coalesce(btrim(p_name), '') <> ''
     and coalesce(btrim(p_region), '') <> '' then
    select app.crm_dedup_mask(u.name)
      into v_owner
      from crm_accounts a
      left join users u on u.id = a.owner_user_id
     where a.tenant_id = v_tenant
       and a.archived_at is null
       and a.merged_into_id is null
       and a.name_norm = app.crm_dedup_normalize_name(p_name)
       and a.region = btrim(p_region)
       and (p_exclude_account is null or a.id <> p_exclude_account)
     limit 1;

    if v_owner is not null then
      v_warn := v_warn || jsonb_build_array(
        jsonb_build_object('reason', 'name_country', 'owner', v_owner, 'key', 'name')
      );
    end if;
  end if;

  return jsonb_build_object('block', v_block, 'warn', v_warn);
end;
$fn$;

-- 查重并发锁：同一租户下相同邮箱/电话键串行，避免预览通过后并发写入重复档案
create or replace function app.crm_dedup_lock(p_tenant uuid, p_keys text[])
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_key text;
begin
  if p_tenant is null or p_keys is null then
    return;
  end if;

  for v_key in
    select distinct k
      from unnest(p_keys) as k
     where coalesce(btrim(k), '') <> ''
     order by 1
  loop
    perform pg_advisory_xact_lock(hashtextextended(p_tenant::text || ':' || v_key, 0));
  end loop;
end;
$fn$;

-- 批量邮箱归属查询（导入预览用）：security definer 越过部门可见范围，
-- 只返回归一邮箱与负责人掩码，不回传客户名、编码与联系方式。
create or replace function app.crm_dedup_email_owners(p_emails text[])
returns table(email_norm text, owner_mask text)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select a.email_norm, app.crm_dedup_mask(u.name)
    from crm_accounts a
    left join users u on u.id = a.owner_user_id
   where a.tenant_id = app.current_tenant_id()
     and a.archived_at is null
     and a.merged_into_id is null
     and a.email_norm = any(p_emails)
  union all
  select c.email_norm, app.crm_dedup_mask(u.name)
    from crm_contacts c
    join crm_accounts a on a.id = c.account_id
    left join users u on u.id = a.owner_user_id
   where c.tenant_id = app.current_tenant_id()
     and a.archived_at is null
     and a.merged_into_id is null
     and c.email_norm = any(p_emails)
$fn$;

revoke all on function app.crm_dedup_normalize_phone(text) from public;
revoke all on function app.crm_dedup_normalize_name(text) from public;
revoke all on function app.crm_dedup_mask(text) from public;
revoke all on function app.crm_dedup_probe(text, text, text, text, text, text, text, uuid, uuid) from public;
revoke all on function app.crm_dedup_lock(uuid, text[]) from public;
revoke all on function app.crm_dedup_email_owners(text[]) from public;

grant execute on function app.crm_dedup_probe(text, text, text, text, text, text, text, uuid, uuid) to jxf_app;
grant execute on function app.crm_dedup_lock(uuid, text[]) to jxf_app;
grant execute on function app.crm_dedup_email_owners(text[]) to jxf_app;

-- ---------------------------------------------------------------------------
-- 免尾缀域名：可见性跟随当前租户；阶段 1 只读，写入留到设置页批次
-- ---------------------------------------------------------------------------
alter table trade_dedup_domains enable row level security;

drop policy if exists trade_dedup_domains_read on trade_dedup_domains;
create policy trade_dedup_domains_read on trade_dedup_domains
  for select
  to jxf_app
  using (tenant_id = app.current_tenant_id());

revoke insert, update, delete, truncate on trade_dedup_domains from jxf_app;
grant select on trade_dedup_domains to jxf_app;
