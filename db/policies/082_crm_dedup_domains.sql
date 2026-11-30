-- 082 邮箱免尾缀域名维护
--
-- 域名清单在 0106_crm_dedup.sql 建表，081_crm_dedup.sql 已对 jxf_app 只授予 select；
-- 这里提供 security definer 写入函数，保持「写入只经函数」的收口方式。
--
-- 归一规则与应用层一致：小写、去协议、去 @ 前缀、去首尾斜杠与空格；
-- 校验：必填、≤120 字符、必须包含点、不能含空白。

create or replace function app.crm_dedup_domain_save(
  p_id uuid,
  p_domain text,
  p_enabled boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_tenant uuid := app.current_tenant_id();
  v_domain text := lower(btrim(coalesce(p_domain, '')));
  v_row trade_dedup_domains;
begin
  if v_tenant is null then
    raise exception 'missing identity' using errcode = '42501';
  end if;

  -- 应用层已归一一次，这里兜底，避免直接调用函数时写入脏值
  v_domain := regexp_replace(v_domain, '^https?://', '');
  v_domain := regexp_replace(v_domain, '^@+', '');
  v_domain := btrim(v_domain, '/ ');
  v_domain := lower(btrim(v_domain));

  if v_domain = '' then
    raise exception 'domain is required' using errcode = '22023';
  end if;
  if length(v_domain) > 120 then
    raise exception 'domain too long' using errcode = '22023';
  end if;
  if position('.' in v_domain) = 0 or v_domain ~ '[[:space:]]' then
    raise exception 'invalid domain' using errcode = '22023';
  end if;

  if p_id is null then
    insert into trade_dedup_domains (tenant_id, domain, enabled)
    values (v_tenant, v_domain, coalesce(p_enabled, true))
    returning * into v_row;
  else
    update trade_dedup_domains
       set domain = v_domain,
           enabled = coalesce(p_enabled, enabled)
     where id = p_id
       and tenant_id = v_tenant
    returning * into v_row;

    if not found then
      raise exception 'domain not found' using errcode = 'P0002';
    end if;
  end if;

  return jsonb_build_object(
    'id', v_row.id,
    'domain', v_row.domain,
    'enabled', v_row.enabled
  );
exception
  when unique_violation then
    raise exception 'domain already exists' using errcode = '23505';
end;
$fn$;

create or replace function app.crm_dedup_domain_delete(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_tenant uuid := app.current_tenant_id();
begin
  if v_tenant is null then
    raise exception 'missing identity' using errcode = '42501';
  end if;

  delete from trade_dedup_domains
   where id = p_id
     and tenant_id = v_tenant;

  if not found then
    raise exception 'domain not found' using errcode = 'P0002';
  end if;
end;
$fn$;

revoke all on function app.crm_dedup_domain_save(uuid, text, boolean) from public;
revoke all on function app.crm_dedup_domain_delete(uuid) from public;

grant execute on function app.crm_dedup_domain_save(uuid, text, boolean) to jxf_app;
grant execute on function app.crm_dedup_domain_delete(uuid) to jxf_app;
