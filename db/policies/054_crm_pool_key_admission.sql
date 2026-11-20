-- 054 重点池准入：规则打分落库 + 自动进候选 + 候选超时回落
--
-- 设计要点：
--   - 分数由应用层纯函数计算后传入，数据库只负责阈值比较与状态流转，
--     避免同一套权重在 TS 与 SQL 里各写一遍
--   - 只有 public（无负责人）才可能进候选；已有负责人的私海只更新分数
--   - 系统永远只置 key_pending，key 必须由 L2 确认（crm_pool_confirm_key）
--   - 超时回落由宿主 runner 周期调用，写 key_expired 流水与审计

-- ---------------------------------------------------------------------------
-- 准入：写入 ICP 分数，达到部门阈值则转 key_pending
-- 返回流转后的 pool_status（'public' / 'key_pending' / 原状态）
-- ---------------------------------------------------------------------------
create or replace function app.crm_pool_admit_key(p_account_id uuid, p_score integer)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_user uuid := app.current_user_id();
  v_tenant uuid := app.current_tenant_id();
  v_account record;
  v_threshold integer;
  v_score integer := greatest(0, least(100, coalesce(p_score, 0)));
begin
  if v_user is null or v_tenant is null then
    raise exception 'missing identity' using errcode = '42501';
  end if;

  select a.id, a.department_id, a.pool_status, a.owner_user_id
    into v_account
    from crm_accounts a
   where a.id = p_account_id
     and a.tenant_id = v_tenant
     and a.archived_at is null
   for update;
  if not found then
    raise exception 'account not found' using errcode = 'P0002';
  end if;

  if not app.can_write(v_account.department_id) then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  select p.key_grade_threshold
    into v_threshold
    from crm_pool_policies p
   where p.tenant_id = v_tenant
     and p.department_id = v_account.department_id;
  v_threshold := coalesce(v_threshold, 80);

  -- 只有空归属的公海客户才可能进候选，私海只记录分数
  if v_account.pool_status <> 'public' or v_account.owner_user_id is not null then
    update crm_accounts
       set icp_score = v_score,
           updated_at = now()
     where id = p_account_id;
    return v_account.pool_status;
  end if;

  if v_score < v_threshold then
    update crm_accounts
       set icp_score = v_score,
           updated_at = now()
     where id = p_account_id;
    return 'public';
  end if;

  update crm_accounts
     set pool_status = 'key_pending',
         icp_score = v_score,
         key_pending_at = now(),
         owner_user_id = null,
         protection_until = null,
         updated_at = now()
   where id = p_account_id;

  insert into crm_assignments
    (tenant_id, account_id, action, from_user_id, to_user_id,
     from_pool_status, to_pool_status, reason, operated_by)
  values
    (v_tenant, p_account_id, 'key_promote', null, null,
     'public', 'key_pending', 'ICP ' || v_score || ' ≥ ' || v_threshold, v_user);

  return 'key_pending';
end;
$fn$;

revoke all on function app.crm_pool_admit_key(uuid, integer) from public;
grant execute on function app.crm_pool_admit_key(uuid, integer) to jxf_app;

-- ---------------------------------------------------------------------------
-- 超时回落：key_pending 停留超过部门 key_pending_ttl_days（默认 7 天）
-- 未被确认，自动降级回 public，并写 key_expired 流水与审计。
-- 由宿主机 ops-runner 周期调用（连接即 owner 角色）。
-- ---------------------------------------------------------------------------
create or replace function app.crm_pool_expire_key_pending()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  r record;
  v_count integer := 0;
begin
  for r in
    select a.id,
           a.tenant_id,
           a.department_id,
           coalesce(a.key_pending_at, a.updated_at) as since,
           coalesce(
             (
               select p.key_pending_ttl_days
                 from crm_pool_policies p
                where p.tenant_id = a.tenant_id
                  and p.department_id = a.department_id
             ),
             7
           ) as ttl_days
      from crm_accounts a
     where a.pool_status = 'key_pending'
       and a.archived_at is null
     for update of a
  loop
    if r.since + make_interval(days => r.ttl_days) >= now() then
      continue;
    end if;

    update crm_accounts
       set pool_status = 'public',
           key_pending_at = null,
           owner_user_id = null,
           protection_until = null,
           updated_at = now()
     where id = r.id;

    insert into crm_assignments
      (tenant_id, account_id, action, from_user_id, to_user_id,
       from_pool_status, to_pool_status, reason)
    values
      (r.tenant_id, r.id, 'key_expired', null, null,
       'key_pending', 'public', '候选超时未确认');

    insert into audit_events (tenant_id, department_id, action, target_type, target_id, payload)
    values
      (r.tenant_id, r.department_id, 'crm.pool.key_expired', 'crm_account', r.id,
       jsonb_build_object('ttl_days', r.ttl_days));

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$fn$;

revoke all on function app.crm_pool_expire_key_pending() from public;
grant execute on function app.crm_pool_expire_key_pending() to jxf_app;
