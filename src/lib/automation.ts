/**
 * 定时任务：到点把一段提示词交给指定 AI 员工执行一轮。
 *
 * 设计边界：
 * - 定时任务不是「员工主动巡检」：员工不会自己醒来，只有到点任务与人工派发产生工作项；
 * - 派活复用 assignWork，使用任务创建人的上下文，沿用现有权限与 RLS；
 * - 宿主机 runner 先占用时间窗再派发，失败只记录与通知，不重试整轮；
 * - 任务属于部门资产，管理权限复用 pipeline:manage。
 */

import type { Client, PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import type { UserContext } from "@/lib/db/user-context";
import { withUserContext } from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";
import { requireContextPermission } from "@/lib/permissions/server";
import type { PermissionResource } from "@/types/permission";
import { assignWork } from "@/lib/work-items";

import { PipelineInputError } from "./pipelines";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PROMPT_CHARS = 8000;
const MIN_INTERVAL_MINUTES = 5;
const MAX_INTERVAL_MINUTES = 10_080;

export interface AutomationTaskView {
  id: string;
  name: string;
  employeeId: string;
  employeeName: string;
  prompt: string;
  scheduleIntervalMinutes: number;
  enabled: boolean;
  lastRunAt: string | null;
  createdAt: string;
}

export interface AutomationTaskInput {
  name: string;
  employeeId: string;
  prompt: string;
  scheduleIntervalMinutes: number;
}

interface AutomationTaskRow {
  id: string;
  name: string;
  employee_id: string;
  employee_name: string | null;
  prompt: string;
  schedule_interval_minutes: number;
  enabled: boolean;
  last_run_at: Date | null;
  created_at: Date;
}

function departmentResource(context: UserContext): PermissionResource {
  const departmentId = context.activeDepartmentId;
  return { kind: "department", id: departmentId ?? undefined, departmentId };
}

function toTaskView(row: AutomationTaskRow): AutomationTaskView {
  return {
    id: row.id,
    name: row.name,
    employeeId: row.employee_id,
    employeeName: row.employee_name ?? "（员工不可见）",
    prompt: row.prompt,
    scheduleIntervalMinutes: row.schedule_interval_minutes,
    enabled: row.enabled,
    lastRunAt: row.last_run_at ? row.last_run_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
  };
}

function normalizeTaskInput(input: AutomationTaskInput): AutomationTaskInput {
  const name = String(input.name ?? "").trim();
  if (!name || name.length > 60) {
    throw new PipelineInputError("任务名称不能为空且不超过 60 字");
  }
  const employeeId = String(input.employeeId ?? "").trim();
  if (!UUID.test(employeeId)) {
    throw new PipelineInputError("请选择要执行的 AI 员工");
  }
  const prompt = String(input.prompt ?? "").trim();
  if (!prompt) {
    throw new PipelineInputError("提示词不能为空");
  }
  if (prompt.length > MAX_PROMPT_CHARS) {
    throw new PipelineInputError(`提示词不能超过 ${MAX_PROMPT_CHARS} 字`);
  }
  const minutes = Number(input.scheduleIntervalMinutes);
  if (
    !Number.isInteger(minutes) ||
    minutes < MIN_INTERVAL_MINUTES ||
    minutes > MAX_INTERVAL_MINUTES
  ) {
    throw new PipelineInputError(
      `执行间隔必须是 ${MIN_INTERVAL_MINUTES}–${MAX_INTERVAL_MINUTES} 之间的整数分钟`,
    );
  }
  return { name, employeeId, prompt, scheduleIntervalMinutes: minutes };
}

async function assertActiveEmployee(client: PoolClient, employeeId: string): Promise<void> {
  // 可见性与在岗状态由 ai_employees RLS + status 共同判定
  const { rowCount } = await client.query(
    `select 1 from ai_employees where id = $1 and status = 'active'`,
    [employeeId],
  );
  if (!rowCount) {
    throw new PipelineInputError("所选 AI 员工不在岗或无权使用");
  }
}

export async function listAutomationTasks(context: UserContext): Promise<AutomationTaskView[]> {
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "pipeline:use", departmentResource(context));
    const { rows } = await client.query<AutomationTaskRow>(
      `select t.id, t.name, t.employee_id, e.name as employee_name, t.prompt,
              t.schedule_interval_minutes, t.enabled, t.last_run_at, t.created_at
         from automation_tasks t
         left join ai_employees e on e.id = t.employee_id
        where t.tenant_id = $1
        order by t.created_at desc
        limit 50`,
      [context.tenantId],
    );
    return rows.map(toTaskView);
  });
}

export async function createAutomationTask(
  context: UserContext,
  input: AutomationTaskInput,
): Promise<AutomationTaskView> {
  const normalized = normalizeTaskInput(input);
  const departmentId = context.activeDepartmentId;
  if (!departmentId) {
    throw new PipelineInputError("当前账号没有有效部门上下文");
  }
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "pipeline:manage", departmentResource(context));
    await assertActiveEmployee(client, normalized.employeeId);
    const { rows } = await client.query<AutomationTaskRow>(
      `insert into automation_tasks
         (tenant_id, department_id, name, employee_id, prompt, schedule_interval_minutes, created_by)
       values ($1, $2, $3, $4, $5, $6, $7)
       returning id, name, employee_id, null::text as employee_name, prompt,
                 schedule_interval_minutes, enabled, last_run_at, created_at`,
      [
        context.tenantId,
        departmentId,
        normalized.name,
        normalized.employeeId,
        normalized.prompt,
        normalized.scheduleIntervalMinutes,
        context.userId,
      ],
    );
    const row = rows[0];
    if (!row) {
      throw new PipelineInputError("定时任务创建失败");
    }
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "automation_task.created",
      targetType: "automation_task",
      targetId: row.id,
      departmentId,
      payload: { name: normalized.name, interval_minutes: normalized.scheduleIntervalMinutes },
    });
    const nameResult = await client.query<{ name: string }>(
      `select name from ai_employees where id = $1`,
      [normalized.employeeId],
    );
    return toTaskView({ ...row, employee_name: nameResult.rows[0]?.name ?? null });
  });
}

export async function updateAutomationTask(
  context: UserContext,
  taskId: string,
  input: AutomationTaskInput,
): Promise<void> {
  const normalized = normalizeTaskInput(input);
  await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "pipeline:manage", departmentResource(context));
    await assertActiveEmployee(client, normalized.employeeId);
    const updated = await client.query(
      `update automation_tasks
          set name = $3, employee_id = $4, prompt = $5,
              schedule_interval_minutes = $6, updated_at = now()
        where id = $1 and tenant_id = $2`,
      [
        taskId,
        context.tenantId,
        normalized.name,
        normalized.employeeId,
        normalized.prompt,
        normalized.scheduleIntervalMinutes,
      ],
    );
    if (updated.rowCount === 0) {
      throw new PipelineInputError("定时任务不存在或无权修改");
    }
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "automation_task.updated",
      targetType: "automation_task",
      targetId: taskId,
      departmentId: context.activeDepartmentId,
      payload: { name: normalized.name, interval_minutes: normalized.scheduleIntervalMinutes },
    });
  });
}

export async function setAutomationTaskEnabled(
  context: UserContext,
  taskId: string,
  enabled: boolean,
): Promise<void> {
  await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "pipeline:manage", departmentResource(context));
    const updated = await client.query(
      `update automation_tasks
          set enabled = $3, updated_at = now()
        where id = $1 and tenant_id = $2`,
      [taskId, context.tenantId, enabled],
    );
    if (updated.rowCount === 0) {
      throw new PipelineInputError("定时任务不存在或无权修改");
    }
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: enabled ? "automation_task.enabled" : "automation_task.disabled",
      targetType: "automation_task",
      targetId: taskId,
      departmentId: context.activeDepartmentId,
    });
  });
}

export async function deleteAutomationTask(
  context: UserContext,
  taskId: string,
): Promise<void> {
  await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "pipeline:manage", departmentResource(context));
    const removed = await client.query(
      `delete from automation_tasks where id = $1 and tenant_id = $2`,
      [taskId, context.tenantId],
    );
    if (removed.rowCount === 0) {
      throw new PipelineInputError("定时任务不存在或无权删除");
    }
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "automation_task.deleted",
      targetType: "automation_task",
      targetId: taskId,
      departmentId: context.activeDepartmentId,
    });
  });
}

export interface AutomationActorResolver {
  resolveContext(userId: string): Promise<UserContext>;
}

export interface AutomationOutcome {
  taskId: string;
  name: string;
  workItemId: string | null;
  error: string | null;
}

interface DueTaskRow {
  id: string;
  tenant_id: string;
  department_id: string;
  name: string;
  prompt: string;
  employee_id: string;
  created_by: string;
}

async function recordTaskAudit(
  owner: Client,
  task: DueTaskRow,
  action: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await owner.query(
    `insert into audit_events
       (tenant_id, actor_user_id, department_id, action, target_type, target_id, payload)
     values ($1, $2, $3, $4, 'automation_task', $5, $6::jsonb)`,
    [
      task.tenant_id,
      task.created_by,
      task.department_id,
      action,
      task.id,
      JSON.stringify({ name: task.name, ...payload }),
    ],
  );
}

/**
 * 定时任务调度：到点任务先生成工作项。
 * 运行在 owner 连接上读取到期任务，派活仍走 assignWork（jxf_app + RLS）。
 */
export async function sweepAutomationTasks(
  owner: Client,
  hooks: AutomationActorResolver,
  limit = 5,
  options: { taskIds?: string[] } = {},
): Promise<AutomationOutcome[]> {
  const params: unknown[] = [];
  let filter = "";
  if (options.taskIds && options.taskIds.length > 0) {
    params.push(options.taskIds);
    filter = `and t.id = any($${params.length}::uuid[])`;
  }
  params.push(Math.min(Math.max(limit, 1), 20));
  const { rows } = await owner.query<DueTaskRow>(
    `select t.id, t.tenant_id, t.department_id, t.name, t.prompt, t.employee_id, t.created_by
       from automation_tasks t
       join ai_employees e on e.id = t.employee_id and e.status = 'active'
      where t.enabled
        and t.created_by is not null
        and (
          t.last_run_at is null
          or t.last_run_at <= now() - make_interval(mins => t.schedule_interval_minutes)
        )
        ${filter}
      order by t.last_run_at nulls first
      limit $${params.length}`,
    params,
  );

  const outcomes: AutomationOutcome[] = [];
  for (const task of rows) {
    // 先占用时间窗，失败也等下一个间隔
    await owner.query(
      "update automation_tasks set last_run_at = now(), updated_at = now() where id = $1",
      [task.id],
    );
    try {
      const context = await hooks.resolveContext(task.created_by);
      if (!context.activeDepartmentId) {
        throw new Error("创建人已无有效任用");
      }
      const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
      const assigned = await assignWork(context, {
        title: `${task.name} · ${stamp}`.slice(0, 120),
        brief: task.prompt.slice(0, MAX_PROMPT_CHARS),
        aiEmployeeId: task.employee_id,
      });
      await recordTaskAudit(owner, task, "automation_task.run", {
        work_item_id: assigned.workItemId,
      });
      outcomes.push({
        taskId: task.id,
        name: task.name,
        workItemId: assigned.workItemId,
        error: null,
      });
    } catch (caught) {
      const message = errorMessage(caught);
      log("warn", "automation_task_run_failed", { task_id: task.id, error: message });
      await recordTaskAudit(owner, task, "automation_task.run_failed", { error: message }).catch(
        () => undefined,
      );
      outcomes.push({ taskId: task.id, name: task.name, workItemId: null, error: message });
    }
  }
  return outcomes;
}
