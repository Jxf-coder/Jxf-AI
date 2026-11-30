-- 080 客户合并申请：L2 / L3 提交、上级审批后执行
--
-- 提交（app.crm_merge_request）只登记申请与字段选择，不触碰真实档案。
-- 审批（app.crm_merge_decide）在同一事务内调用 app.crm_merge_accounts 完成字段更新与关联数据迁移；
--   驳回只改申请状态，原档案不做任何改动。
-- 审批权限：
--   L1 可审批任意申请（不能审批自己的）；
--   L2 只能审批 L3 提交、且属于自己管辖部门的申请（不能审批自己的）。
-- 全函数串行语句，无并发查询、不等待外部服务。

create or replace function app.crm_merge_request(
  p_source_id uuid,
  p_target_id uuid,
  p_reason text,
  p_field_choices jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_user uuid := app.current_user_id();
  v_tenant uuid := app.current_tenant_id();
  v_level text := app.current_access_level();
  v_source record;
  v_target record;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_raw_choices jsonb := case
    when jsonb_typeof(p_field_choices) = 'object' then p_field_choices
    else '{}'::jsonb
  end;
  v_choices jsonb := '{}'::jsonb;
  v_id uuid;
begin
  if v_user is null or v_tenant is null then
    raise exception 'missing identity' using errcode = '42501';
  end if;
  if v_level not in ('L2', 'L3') then
    raise exception 'L1 should merge directly' using errcode = '42501';
  end if;
  if p_source_id is null or p_target_id is null or p_source_id = p_target_id then
    raise exception 'source and target must be different' using errcode = '22023';
  end if;
  if v_reason is null then
    raise exception 'merge reason is required' using errcode = '22023';
  end if;
  if length(v_reason) > 200 then
    raise exception 'merge reason too long' using errcode = '22023';
  end if;

  -- 字段选择归一化：联系方式按组存储。phone / email 单列折叠为 contact，
  -- 避免历史或异常单据只采用半组联系方式（电话取一侧、邮箱取另一侧）。
  v_choices := v_raw_choices - 'phone' - 'email' - 'contact';
  if v_raw_choices->>'contact' in ('target', 'source', 'keep_both') then
    v_choices := v_choices || jsonb_build_object('contact', v_raw_choices->>'contact');
  elsif v_raw_choices->>'phone' = 'source' or v_raw_choices->>'email' = 'source' then
    v_choices := v_choices || '{"contact":"source"}'::jsonb;
  end if;

  select a.id, a.code, a.name, a.department_id, a.owner_user_id, a.archived_at, a.merged_into_id
    into v_source
    from crm_accounts a
   where a.id = p_source_id
     and a.tenant_id = v_tenant;
  if not found then
    raise exception 'source account not found' using errcode = 'P0002';
  end if;

  select a.id, a.code, a.name, a.department_id, a.archived_at, a.merged_into_id
    into v_target
    from crm_accounts a
   where a.id = p_target_id
     and a.tenant_id = v_tenant;
  if not found then
    raise exception 'target account not found' using errcode = 'P0002';
  end if;

  if v_source.archived_at is not null or v_target.archived_at is not null then
    raise exception 'account already archived' using errcode = '23514';
  end if;
  if v_source.merged_into_id is not null or v_target.merged_into_id is not null then
    raise exception 'account already merged' using errcode = '23514';
  end if;
  if not app.can_write(v_source.department_id) then
    raise exception 'permission denied on source' using errcode = '42501';
  end if;
  -- L3 只能就本人负责的客户发起合并申请（与 crm_accounts 的写策略一致）
  if v_level = 'L3' and v_source.owner_user_id is distinct from v_user then
    raise exception 'permission denied on source' using errcode = '42501';
  end if;
  if not app.can_read(v_target.department_id) then
    raise exception 'target out of your scope' using errcode = '42501';
  end if;

  insert into crm_merge_requests (
    tenant_id, department_id, source_account_id, target_account_id,
    source_code, source_name, target_code, target_name,
    reason, field_choices, requester_user_id, requester_level
  ) values (
    v_tenant, v_source.department_id, p_source_id, p_target_id,
    v_source.code, v_source.name, v_target.code, v_target.name,
    v_reason, v_choices, v_user, v_level
  )
  returning id into v_id;

  return jsonb_build_object(
    'request_id', v_id,
    'source_code', v_source.code,
    'target_code', v_target.code
  );
exception
  when unique_violation then
    raise exception '该客户已有待审批的合并申请' using errcode = '23505';
end;
$fn$;

create or replace function app.crm_merge_decide(
  p_request_id uuid,
  p_approve boolean,
  p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_user uuid := app.current_user_id();
  v_tenant uuid := app.current_tenant_id();
  v_level text := app.current_access_level();
  v_req record;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_result jsonb;
  v_merge_id uuid;
begin
  if v_user is null or v_tenant is null then
    raise exception 'missing identity' using errcode = '42501';
  end if;
  if v_level not in ('L1', 'L2') then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'missing request id' using errcode = '22023';
  end if;

  select *
    into v_req
    from crm_merge_requests r
   where r.id = p_request_id
     and r.tenant_id = v_tenant
   for update;
  if not found then
    raise exception 'merge request not found' using errcode = 'P0002';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'request is not pending' using errcode = '23514';
  end if;
  if v_req.requester_user_id = v_user then
    raise exception 'cannot decide your own request' using errcode = '42501';
  end if;

  if v_level = 'L2' then
    if v_req.requester_level <> 'L3' then
      raise exception 'L2 can only approve L3 requests' using errcode = '42501';
    end if;
    if not app.can_write(v_req.department_id) then
      raise exception 'permission denied on request' using errcode = '42501';
    end if;
  end if;

  if p_approve then
    -- 与申请同一个事务：失败时申请状态与档案迁移一起回滚
    -- 第五参数为兜底归属人：主档案与被合并档案都无负责人时，归发起申请的申请人
    v_result := app.crm_merge_accounts(
      v_req.source_account_id,
      v_req.target_account_id,
      v_req.reason,
      v_req.field_choices,
      v_req.requester_user_id
    );
    v_merge_id := (v_result->>'merge_id')::uuid;

    update crm_merge_requests
       set status = 'approved',
           decided_by = v_user,
           decided_at = now(),
           decision_note = v_note,
           merge_id = v_merge_id
     where id = p_request_id;
  else
    update crm_merge_requests
       set status = 'rejected',
           decided_by = v_user,
           decided_at = now(),
           decision_note = v_note
     where id = p_request_id;
  end if;

  return jsonb_build_object(
    'status', case when p_approve then 'approved' else 'rejected' end,
    'merge_id', v_merge_id,
    'source_id', v_req.source_account_id,
    'target_id', v_req.target_account_id,
    'source_code', v_req.source_code,
    'target_code', v_req.target_code,
    'reason', v_req.reason,
    'field_choices', v_req.field_choices,
    'requester_user_id', v_req.requester_user_id,
    'requester_level', v_req.requester_level,
    'result', v_result
  );
end;
$fn$;

revoke all on function app.crm_merge_request(uuid, uuid, text, jsonb) from public;
revoke all on function app.crm_merge_decide(uuid, boolean, text) from public;
grant execute on function app.crm_merge_request(uuid, uuid, text, jsonb) to jxf_app;
grant execute on function app.crm_merge_decide(uuid, boolean, text) to jxf_app;

-- ---------------------------------------------------------------------------
-- 合并申请：只读策略；写入只经上面的 security definer 函数
-- ---------------------------------------------------------------------------
alter table crm_merge_requests enable row level security;

-- 表权限显式授予：默认权限只对 jxf_owner 创建的表生效，
-- 若迁移由其他角色执行（或历史库补建）会缺少 SELECT，导致页面加载报 permission denied
revoke all on table crm_merge_requests from public;
grant select on table crm_merge_requests to jxf_app;
revoke insert, update, delete, truncate on crm_merge_requests from jxf_app;

drop policy if exists crm_merge_requests_read on crm_merge_requests;
create policy crm_merge_requests_read on crm_merge_requests
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      requester_user_id = app.current_user_id()
      or app.current_access_level() = 'L1'
      or (app.current_access_level() = 'L2' and app.can_read(department_id))
    )
  );
