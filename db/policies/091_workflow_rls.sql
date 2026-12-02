-- 模块三：流程卡点与定时任务的行级安全
--
-- pipeline_run_gates：
--   读 / 写跟随产线运行的部门可见性；
--   审批写（update）收紧到 L1 / L2 / 运行发起人，应用层再用 pipeline:use 守卫；
--   卡点不允许删除，历史记录只追加。
-- automation_tasks：
--   跟随部门可见性；插入必须由当前用户创建；启停与编辑走 update。

alter table pipeline_run_gates enable row level security;
alter table automation_tasks enable row level security;

drop policy if exists pipeline_run_gates_read on pipeline_run_gates;
create policy pipeline_run_gates_read on pipeline_run_gates
  for select using (
    tenant_id = app.current_tenant_id()
    and app.can_read(department_id)
  );

drop policy if exists pipeline_run_gates_insert on pipeline_run_gates;
create policy pipeline_run_gates_insert on pipeline_run_gates
  for insert with check (
    tenant_id = app.current_tenant_id()
    and app.can_read(department_id)
    and exists (
      select 1 from pipeline_runs r
       where r.id = pipeline_run_id
         and r.tenant_id = app.current_tenant_id()
    )
  );

drop policy if exists pipeline_run_gates_update on pipeline_run_gates;
create policy pipeline_run_gates_update on pipeline_run_gates
  for update using (
    tenant_id = app.current_tenant_id()
    and app.can_read(department_id)
    and (
      app.current_access_level() in ('L1', 'L2')
      or exists (
        select 1 from pipeline_runs r
         where r.id = pipeline_run_id
           and r.requested_by = app.current_user_id()
      )
    )
  ) with check (
    tenant_id = app.current_tenant_id()
    and app.can_read(department_id)
  );

grant select, insert, update on pipeline_run_gates to jxf_app;
revoke delete on pipeline_run_gates from jxf_app;

drop policy if exists automation_tasks_read on automation_tasks;
create policy automation_tasks_read on automation_tasks
  for select using (
    tenant_id = app.current_tenant_id()
    and app.can_read(department_id)
  );

drop policy if exists automation_tasks_insert on automation_tasks;
create policy automation_tasks_insert on automation_tasks
  for insert with check (
    tenant_id = app.current_tenant_id()
    and app.can_read(department_id)
    and created_by = app.current_user_id()
  );

drop policy if exists automation_tasks_update on automation_tasks;
create policy automation_tasks_update on automation_tasks
  for update using (
    tenant_id = app.current_tenant_id()
    and app.can_read(department_id)
  ) with check (
    tenant_id = app.current_tenant_id()
    and app.can_read(department_id)
  );

drop policy if exists automation_tasks_delete on automation_tasks;
create policy automation_tasks_delete on automation_tasks
  for delete using (
    tenant_id = app.current_tenant_id()
    and app.can_read(department_id)
  );

grant select, insert, update, delete on automation_tasks to jxf_app;
