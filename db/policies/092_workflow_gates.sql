-- 模块三：产线人工卡点的裁决函数
--
-- pipeline_runs 对应用角色只授予 select/insert（029），因此卡点放行/驳回带来的
-- 运行状态变更必须经 SECURITY DEFINER 函数写入，避免应用层改写历史运行。
-- 权限口径与 091 的 update 策略一致：L1 / L2 或运行发起人，且卡点部门可读。

create or replace function app.pipeline_gate_decide(
  p_gate_id uuid,
  p_approve boolean,
  p_note text default ''
) returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_gate record;
begin
  select g.id, g.tenant_id, g.department_id, g.status, g.step_title,
         g.pipeline_run_id, r.requested_by, r.finished_at
    into v_gate
    from pipeline_run_gates g
    join pipeline_runs r on r.id = g.pipeline_run_id
   where g.id = p_gate_id;

  if not found then
    raise exception '卡点不存在或无权处理' using errcode = 'P0002';
  end if;
  if v_gate.tenant_id <> app.current_tenant_id() then
    raise exception '卡点不存在或无权处理' using errcode = '42501';
  end if;
  if not app.can_read(v_gate.department_id) then
    raise exception '无权处理该卡点' using errcode = '42501';
  end if;
  if not (
    app.current_access_level() in ('L1', 'L2')
    or v_gate.requested_by = app.current_user_id()
  ) then
    raise exception '无权处理该卡点' using errcode = '42501';
  end if;
  if v_gate.status <> 'pending' then
    raise exception '该卡点已处理，请刷新后再看' using errcode = 'P0002';
  end if;
  if v_gate.finished_at is not null then
    raise exception '该产线运行已结束，卡点不再处理' using errcode = 'P0002';
  end if;

  update pipeline_run_gates
     set status = case when p_approve then 'approved' else 'rejected' end,
         note = left(nullif(btrim(coalesce(p_note, '')), ''), 500),
         decided_at = now(),
         decided_by = app.current_user_id()
   where id = p_gate_id;

  if p_approve then
    update pipeline_runs
       set blocked_step_index = null
     where id = v_gate.pipeline_run_id;
  else
    update pipeline_runs
       set blocked_step_index = null,
           failed_step = v_gate.step_title,
           finished_at = now()
     where id = v_gate.pipeline_run_id;
  end if;
end $$;

revoke all on function app.pipeline_gate_decide(uuid, boolean, text) from public;
grant execute on function app.pipeline_gate_decide(uuid, boolean, text) to jxf_app;
