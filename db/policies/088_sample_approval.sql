-- 088 寄样审批
--
-- 状态机新增 pending_approval / approved / rejected：
--   requested | rejected --提交--> pending_approval --通过--> approved
--                                            \--驳回--> rejected
-- L1 提交免审，直接 approved。
--
-- 约定：
--   1) 审批状态只能由本文件的 SECURITY DEFINER 函数写入，业务角色直接 update 时
--      在 RLS with check 层被拦截，避免绕过审批直接改成 approved；
--   2) 审批人不能审批自己提交的单据；L2 只能审批本部门 L3 提交；L1 可审批全部；
--   3) 审批通过/驳回都写 decided_by / decided_at / approval_note，驳回必须带原因。

drop policy if exists sample_shipments_update on sample_shipments;
--> statement-breakpoint
create policy sample_shipments_update on sample_shipments
  for update to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:sample_write')
    and (
      sales_user_id = app.current_user_id()
      or created_by = app.current_user_id()
      or app.can_write(department_id)
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:sample_write')
    and (
      sales_user_id = app.current_user_id()
      or created_by = app.current_user_id()
      or app.can_write(department_id)
    )
    -- 审批状态只允许通过 app.sample_shipment_submit / app.sample_shipment_decide 写入
    and status not in ('pending_approval', 'approved', 'rejected')
  );
--> statement-breakpoint

create or replace function app.sample_shipment_submit(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_user uuid := app.current_user_id();
  v_tenant uuid := app.current_tenant_id();
  v_level text := app.current_access_level();
  v_row record;
  v_status text;
begin
  if v_user is null or v_tenant is null then
    raise exception 'missing identity' using errcode = '42501';
  end if;

  select id, code, department_id, sales_user_id, created_by, status
    into v_row
    from sample_shipments
   where id = p_id and tenant_id = v_tenant
   for update;

  if not found then
    raise exception '寄样单不存在或你无权提交' using errcode = 'P0002';
  end if;
  if not app.has_permission_key('trade:sample_write') then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if not (
    v_row.sales_user_id = v_user
    or v_row.created_by = v_user
    or app.can_write(v_row.department_id)
  ) then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if v_row.status not in ('requested', 'rejected') then
    raise exception '当前状态不允许提交审批' using errcode = '23514';
  end if;

  if v_level = 'L1' then
    update sample_shipments
       set status = 'approved',
           submitted_by = v_user,
           submitted_level = v_level,
           submitted_at = now(),
           decided_by = v_user,
           decided_at = now(),
           approval_note = 'L1 免审直接通过',
           updated_at = now()
     where id = p_id and tenant_id = v_tenant;
  else
    update sample_shipments
       set status = 'pending_approval',
           submitted_by = v_user,
           submitted_level = v_level,
           submitted_at = now(),
           decided_by = null,
           decided_at = null,
           approval_note = null,
           updated_at = now()
     where id = p_id and tenant_id = v_tenant;
  end if;

  select status into v_status from sample_shipments where id = p_id and tenant_id = v_tenant;
  return jsonb_build_object(
    'id', p_id,
    'code', v_row.code,
    'status', v_status,
    'submitted_level', v_level
  );
end;
$fn$;
--> statement-breakpoint

create or replace function app.sample_shipment_decide(p_id uuid, p_approve boolean, p_note text)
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
  v_row record;
begin
  if v_user is null or v_tenant is null then
    raise exception 'missing identity' using errcode = '42501';
  end if;

  select id, code, department_id, status, submitted_by, submitted_level
    into v_row
    from sample_shipments
   where id = p_id and tenant_id = v_tenant
   for update;

  if not found then
    raise exception '寄样单不存在或你无权审批' using errcode = 'P0002';
  end if;
  if v_row.status <> 'pending_approval' then
    raise exception '当前状态不允许审批' using errcode = '23514';
  end if;
  if v_level not in ('L1', 'L2') then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if v_level = 'L2' and not app.can_write(v_row.department_id) then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if v_row.submitted_by = v_user then
    raise exception '不能审批自己提交的寄样单' using errcode = '42501';
  end if;
  if v_level = 'L2' and v_row.submitted_level is distinct from 'L3' then
    raise exception '本部门 L2 只能审批 L3 提交的寄样单' using errcode = '42501';
  end if;
  if not p_approve and v_note is null then
    raise exception '驳回必须填写原因' using errcode = '23514';
  end if;

  update sample_shipments
     set status = case when p_approve then 'approved' else 'rejected' end,
         decided_by = v_user,
         decided_at = now(),
         approval_note = v_note,
         updated_at = now()
   where id = p_id and tenant_id = v_tenant;

  return jsonb_build_object(
    'id', p_id,
    'code', v_row.code,
    'status', case when p_approve then 'approved' else 'rejected' end,
    'submitted_by', v_row.submitted_by,
    'submitted_level', v_row.submitted_level
  );
end;
$fn$;
--> statement-breakpoint

revoke all on function app.sample_shipment_submit(uuid) from public;
--> statement-breakpoint
revoke all on function app.sample_shipment_decide(uuid, boolean, text) from public;
--> statement-breakpoint
grant execute on function app.sample_shipment_submit(uuid) to jxf_app;
--> statement-breakpoint
grant execute on function app.sample_shipment_decide(uuid, boolean, text) to jxf_app;
