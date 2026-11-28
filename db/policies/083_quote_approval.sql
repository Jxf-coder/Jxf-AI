-- ============================================================================
-- 083 报价单分级审批：L3 → L2，L2 → L1；L1 免审直接生效
--
-- - 状态流转只经 SECURITY DEFINER 函数（提交 / 撤回 / 通过 / 驳回 / 改价重置）；
-- - 审批轨迹表只读，写入同样只经函数；
-- - 严格租户与部门边界：L2 只能审批本部门（可写范围）内 L3 提交的报价；
-- - 全部函数串行语句，无并发查询。
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 新列授权（quotes 原为列级授权，新增列必须显式授予）
-- ---------------------------------------------------------------------------
grant select (
  letterhead_snapshot, customer_info, approval_status, submitted_at, submitted_by,
  submitted_level, approved_by, approved_at, rejected_by, rejected_at, reject_reason
) on quotes to jxf_app;
grant insert (letterhead_snapshot, customer_info) on quotes to jxf_app;
grant update (letterhead_snapshot, customer_info) on quotes to jxf_app;

-- ---------------------------------------------------------------------------
-- 审批轨迹：只读
-- ---------------------------------------------------------------------------
alter table quote_approval_logs enable row level security;

revoke all on table quote_approval_logs from public;
grant select on table quote_approval_logs to jxf_app;
revoke insert, update, delete, truncate on quote_approval_logs from jxf_app;

drop policy if exists quote_approval_logs_read on quote_approval_logs;
create policy quote_approval_logs_read on quote_approval_logs
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (
      select 1 from quotes q
       where q.id = quote_id
         and (
           app.current_access_level() = 'L1'
           or (app.current_access_level() = 'L2' and app.can_read(q.department_id))
           or q.sales_user_id = app.current_user_id()
         )
    )
  );

-- ---------------------------------------------------------------------------
-- 提交审批（L1 直接通过）
-- ---------------------------------------------------------------------------
create or replace function app.quote_submit(p_quote_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_user uuid := app.current_user_id();
  v_tenant uuid := app.current_tenant_id();
  v_level text := app.current_access_level();
  q record;
  v_status text;
begin
  if v_user is null or v_tenant is null then
    raise exception 'missing identity' using errcode = '42501';
  end if;
  if v_level not in ('L1', 'L2', 'L3') then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  select id, department_id, sales_user_id, status, approval_status
    into q
    from quotes
   where id = p_quote_id and tenant_id = v_tenant
   for update;
  if not found then
    raise exception '报价单不存在' using errcode = 'P0002';
  end if;
  if not (
    v_level = 'L1'
    or q.sales_user_id = v_user
    or (app.has_permission_key('trade:quote_write') and app.can_write(q.department_id))
  ) then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if q.status in ('archived', 'converted') then
    raise exception '该报价已作废或转合同，不能提交审批' using errcode = '23514';
  end if;
  if q.approval_status = 'pending' then
    raise exception '报价已在审批中，请先撤回' using errcode = '23514';
  end if;

  if v_level = 'L1' then
    update quotes
       set approval_status = 'approved',
           submitted_at = now(), submitted_by = v_user, submitted_level = 'L1',
           approved_by = v_user, approved_at = now(),
           rejected_by = null, rejected_at = null, reject_reason = null,
           updated_at = now()
     where id = q.id;
    insert into quote_approval_logs
      (tenant_id, quote_id, action, from_status, to_status, actor_user_id, actor_level, note)
    values
      (v_tenant, q.id, 'approve', q.approval_status, 'approved', v_user, v_level, 'L1 免审直接生效');
    v_status := 'approved';
    return jsonb_build_object('approval_status', 'approved', 'required_approver_level', null);
  end if;

  update quotes
     set approval_status = 'pending',
         submitted_at = now(), submitted_by = v_user, submitted_level = v_level,
         approved_by = null, approved_at = null,
         rejected_by = null, rejected_at = null, reject_reason = null,
         updated_at = now()
   where id = q.id;
  insert into quote_approval_logs
    (tenant_id, quote_id, action, from_status, to_status, actor_user_id, actor_level, note)
  values
    (v_tenant, q.id, 'submit', q.approval_status, 'pending', v_user, v_level, null);

  v_status := 'pending';
  return jsonb_build_object(
    'approval_status', 'pending',
    'required_approver_level', case when v_level = 'L3' then 'L2' else 'L1' end
  );
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 撤回：仅提交人本人（或 L1）可撤回待审批报价
-- ---------------------------------------------------------------------------
create or replace function app.quote_withdraw(p_quote_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_user uuid := app.current_user_id();
  v_tenant uuid := app.current_tenant_id();
  v_level text := app.current_access_level();
  q record;
begin
  if v_user is null or v_tenant is null then
    raise exception 'missing identity' using errcode = '42501';
  end if;

  select id, submitted_by, approval_status
    into q
    from quotes
   where id = p_quote_id and tenant_id = v_tenant
   for update;
  if not found then
    raise exception '报价单不存在' using errcode = 'P0002';
  end if;
  if q.approval_status <> 'pending' then
    raise exception '只有待审批的报价可以撤回' using errcode = '23514';
  end if;
  if v_level <> 'L1' and q.submitted_by is distinct from v_user then
    raise exception '只能撤回自己提交的报价' using errcode = '42501';
  end if;

  update quotes
     set approval_status = 'draft',
         submitted_at = null, submitted_by = null, submitted_level = null,
         approved_by = null, approved_at = null,
         rejected_by = null, rejected_at = null, reject_reason = null,
         updated_at = now()
   where id = q.id;
  insert into quote_approval_logs
    (tenant_id, quote_id, action, from_status, to_status, actor_user_id, actor_level, note)
  values
    (v_tenant, q.id, 'withdraw', 'pending', 'draft', v_user, v_level, null);

  return jsonb_build_object('approval_status', 'draft');
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 审批：L3 提交由 L2 批复，L2 提交由 L1 批复；不能审批自己提交的报价
-- ---------------------------------------------------------------------------
create or replace function app.quote_decide(p_quote_id uuid, p_approve boolean, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_user uuid := app.current_user_id();
  v_tenant uuid := app.current_tenant_id();
  v_level text := app.current_access_level();
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  q record;
  v_required text;
begin
  if v_user is null or v_tenant is null then
    raise exception 'missing identity' using errcode = '42501';
  end if;

  select id, department_id, sales_user_id, submitted_by, submitted_level, approval_status
    into q
    from quotes
   where id = p_quote_id and tenant_id = v_tenant
   for update;
  if not found then
    raise exception '报价单不存在' using errcode = 'P0002';
  end if;
  if q.approval_status <> 'pending' then
    raise exception '该报价当前不在待审批状态' using errcode = '23514';
  end if;

  v_required := case q.submitted_level
    when 'L3' then 'L2'
    when 'L2' then 'L1'
    else null
  end;
  if v_required is null then
    raise exception '提交人等级异常，无法确定审批人' using errcode = '23514';
  end if;
  if v_level <> v_required then
    raise exception '该报价需要 % 审批', v_required using errcode = '42501';
  end if;
  if q.submitted_by = v_user then
    raise exception '不能审批自己提交的报价' using errcode = '42501';
  end if;
  if v_required = 'L2' and not app.can_write(q.department_id) then
    raise exception '只能审批本部门范围内的报价' using errcode = '42501';
  end if;
  if not p_approve and v_note is null then
    raise exception '驳回必须填写原因' using errcode = '22023';
  end if;

  if p_approve then
    update quotes
       set approval_status = 'approved',
           approved_by = v_user, approved_at = now(),
           rejected_by = null, rejected_at = null, reject_reason = null,
           updated_at = now()
     where id = q.id;
    insert into quote_approval_logs
      (tenant_id, quote_id, action, from_status, to_status, actor_user_id, actor_level, note)
    values
      (v_tenant, q.id, 'approve', 'pending', 'approved', v_user, v_level, v_note);
    return jsonb_build_object('approval_status', 'approved');
  end if;

  update quotes
     set approval_status = 'rejected',
         rejected_by = v_user, rejected_at = now(), reject_reason = v_note,
         approved_by = null, approved_at = null,
         updated_at = now()
   where id = q.id;
  insert into quote_approval_logs
    (tenant_id, quote_id, action, from_status, to_status, actor_user_id, actor_level, note)
  values
    (v_tenant, q.id, 'reject', 'pending', 'rejected', v_user, v_level, v_note);
  return jsonb_build_object('approval_status', 'rejected', 'reject_reason', v_note);
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 改价重置：审批通过/待审批/已驳回后修改核心条款，自动退回待提交
-- ---------------------------------------------------------------------------
create or replace function app.quote_reset_approval(p_quote_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_user uuid := app.current_user_id();
  v_tenant uuid := app.current_tenant_id();
  v_level text := app.current_access_level();
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  q record;
begin
  if v_user is null or v_tenant is null then
    raise exception 'missing identity' using errcode = '42501';
  end if;

  select id, department_id, sales_user_id, approval_status
    into q
    from quotes
   where id = p_quote_id and tenant_id = v_tenant
   for update;
  if not found then
    raise exception '报价单不存在' using errcode = 'P0002';
  end if;
  if q.approval_status = 'draft' then
    return jsonb_build_object('approval_status', 'draft', 'changed', false);
  end if;
  if not (
    v_level = 'L1'
    or q.sales_user_id = v_user
    or (app.has_permission_key('trade:quote_write') and app.can_write(q.department_id))
  ) then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  update quotes
     set approval_status = 'draft',
         submitted_at = null, submitted_by = null, submitted_level = null,
         approved_by = null, approved_at = null,
         rejected_by = null, rejected_at = null, reject_reason = null,
         updated_at = now()
   where id = q.id;
  insert into quote_approval_logs
    (tenant_id, quote_id, action, from_status, to_status, actor_user_id, actor_level, note)
  values
    (v_tenant, q.id, 'reset', q.approval_status, 'draft', v_user, v_level,
     coalesce(v_reason, '核心报价条款变更，需重新审批'));

  return jsonb_build_object('approval_status', 'draft', 'changed', true);
end;
$fn$;

revoke all on function app.quote_submit(uuid) from public;
revoke all on function app.quote_withdraw(uuid) from public;
revoke all on function app.quote_decide(uuid, boolean, text) from public;
revoke all on function app.quote_reset_approval(uuid, text) from public;

grant execute on function app.quote_submit(uuid) to jxf_app;
grant execute on function app.quote_withdraw(uuid) to jxf_app;
grant execute on function app.quote_decide(uuid, boolean, text) to jxf_app;
grant execute on function app.quote_reset_approval(uuid, text) to jxf_app;
