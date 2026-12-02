/**
 * 产线推进器（宿主机 runner 使用）。
 *
 * 手动/定时触发只派第一步；本模块在每一步结束后推进下一步：
 *   - 上一步 done / waiting_review → 派下一步，`{{previous}}` 替换为上一步交付文本；
 *   - 上一步 failed / returned / cancelled → 可选步骤跳过并继续，否则整条产线标记失败；
 *   - 上一步仍在 queued / running → 本轮不动。
 *
 * 运行在 owner 连接上：读运行记录与工作项状态不需要用户上下文；
 * 真正派活仍走 assignWork（jxf_app + RLS），使用产线发起人的上下文。
 */

import type { Client } from "pg";

import { errorMessage, log } from "@/lib/logger";
import type { UserContext } from "@/lib/db/user-context";
import { createPipelineReflection } from "@/lib/employee-reflections";
import { capturePipelineRunExperienceSafe } from "@/lib/knowledge/experience/collectors";
import { archivePipelineRunDeliverablesSafe } from "@/lib/knowledge/pipeline-archive";
import { assignWork } from "@/lib/work-items";

import { runPipeline, type PipelineStep } from "./pipelines";
import { applyParams, normalizeRunParams } from "./pipelines-params";

const PREVIOUS_TOKEN = "{{previous}}";
const PREVIOUS_MAX_CHARS = 1500;

export interface PipelineActorResolver {
  resolveContext(userId: string): Promise<UserContext>;
}

interface AdvanceRow {
  id: string;
  pipeline_id: string;
  tenant_id: string;
  department_id: string;
  work_item_ids: string[] | null;
  next_step_index: number;
  skipped_steps: string[] | null;
  params: unknown;
  next_retry_at: Date | null;
  step_attempts: unknown;
  blocked_step_index: number | null;
  pipeline_name: string;
  steps: PipelineStep[] | null;
  actor_id: string | null;
}

interface WorkItemState {
  status: string;
  text: string | null;
}

export interface AdvanceOutcome {
  runId: string;
  pipelineId: string;
  pipelineName: string;
  action: "waiting" | "dispatched" | "skipped" | "failed" | "completed" | "blocked" | "retry_scheduled";
  step: string | null;
  failedStep: string | null;
  error: string | null;
}

export interface AdvanceOptions {
  /** 只推进指定运行（测试或定向重试） */
  runIds?: string[];
  limit?: number;
}

/** 把上一步交付文本填进 `{{previous}}`；没有产物时给出显式说明，不编造内容 */
export function applyPrevious(brief: string, previousText: string | null): string {
  if (!brief.includes(PREVIOUS_TOKEN)) {
    return brief.slice(0, 4000);
  }
  const value = (previousText ?? "").trim();
  const clipped = value ? value.slice(0, PREVIOUS_MAX_CHARS) : "（上一步没有可用交付物）";
  return brief.split(PREVIOUS_TOKEN).join(clipped).slice(0, 4000);
}

interface FinishTarget {
  id: string;
  tenant_id: string;
  department_id: string;
  pipeline_id: string;
  pipeline_name: string;
  actor_id: string | null;
}

interface FailedStepRow {
  employee_id: string | null;
  step_index: number;
}

/** 失败步骤 → 反思草稿：只落结构化模板，不复制交付物；失败不影响收口 */
async function recordFailureReflection(
  owner: Client,
  row: FinishTarget,
  failedStep: string,
): Promise<void> {
  try {
    const { rows } = await owner.query<FailedStepRow>(
      `select s.value->>'aiEmployeeId' as employee_id, (s.ord - 1)::int as step_index
         from pipelines p
         cross join lateral jsonb_array_elements(coalesce(p.steps, '[]'::jsonb))
           with ordinality as s(value, ord)
        where p.id = $1 and s.value->>'title' = $2
        limit 1`,
      [row.pipeline_id, failedStep],
    );
    const employeeId = rows[0]?.employee_id ?? null;
    if (!employeeId) {
      return;
    }
    await createPipelineReflection(owner, {
      tenantId: row.tenant_id,
      departmentId: row.department_id,
      employeeId,
      runId: row.id,
      pipelineId: row.pipeline_id,
      pipelineName: row.pipeline_name,
      stepIndex: rows[0]?.step_index ?? 0,
      stepTitle: failedStep,
      reason: "执行失败",
      createdBy: row.actor_id,
    });
  } catch (caught) {
    log("warn", "pipeline_reflection_failed", {
      run_id: row.id,
      step: failedStep,
      error: errorMessage(caught),
    });
  }
}

async function markFinished(
  owner: Client,
  row: FinishTarget,
  failedStep: string | null,
): Promise<void> {
  await owner.query(
    `update pipeline_runs
        set failed_step = $2, finished_at = now()
      where id = $1`,
    [row.id, failedStep],
  );
  if (failedStep) {
    await recordFailureReflection(owner, row, failedStep);
  }
  // 终态入队经验（失败 / 部分失败才产 job）；采集失败不影响产线收口
  await capturePipelineRunExperienceSafe(owner, row.id);
  // 产线声明了归档目录时，把交付物强制归档成待确认卡片
  await archivePipelineRunDeliverablesSafe(owner, row.id);
}

async function loadWorkItem(owner: Client, workItemId: string): Promise<WorkItemState | null> {
  const { rows } = await owner.query<{ status: string; text: string | null }>(
    `select status, deliverable->>'text' as text from work_items where id = $1`,
    [workItemId],
  );
  return rows[0] ?? null;
}

async function recordDispatch(
  owner: Client,
  row: AdvanceRow,
  step: PipelineStep,
  workItemId: string,
): Promise<void> {
  await owner.query(
    `insert into audit_events
       (tenant_id, actor_user_id, department_id, action, target_type, target_id, payload)
     values ($1, $2, $3, 'pipeline.step_dispatched', 'pipeline_run', $4, $5::jsonb)`,
    [
      row.tenant_id,
      row.actor_id,
      row.department_id,
      row.id,
      JSON.stringify({
        pipeline_id: row.pipeline_id,
        pipeline_name: row.pipeline_name,
        step: step.title,
        work_item_id: workItemId,
        index: row.next_step_index,
      }),
    ],
  );
}

/** 已完成的退避重试次数：key 为步骤下标 */
function attemptsOf(raw: unknown): Record<string, number> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "number" && Number.isFinite(value)) {
      out[key] = value;
    }
  }
  return out;
}

/** 读取某一步最近一条有效卡点状态；null = 还没有卡点 */
async function loadGateStatus(
  owner: Client,
  runId: string,
  stepIndex: number,
): Promise<string | null> {
  const { rows } = await owner.query<{ status: string }>(
    `select status from pipeline_run_gates
      where pipeline_run_id = $1 and step_index = $2 and status <> 'expired'
      order by requested_at desc
      limit 1`,
    [runId, stepIndex],
  );
  return rows[0]?.status ?? null;
}

async function requestGate(
  owner: Client,
  row: AdvanceRow,
  step: PipelineStep,
  stepIndex: number,
): Promise<void> {
  const inserted = await owner.query(
    `insert into pipeline_run_gates
       (tenant_id, department_id, pipeline_run_id, step_index, step_title)
     values ($1, $2, $3, $4, $5)
     on conflict (pipeline_run_id, step_index) where status = 'pending' do nothing
     returning id`,
    [row.tenant_id, row.department_id, row.id, stepIndex, step.title],
  );
  await owner.query(`update pipeline_runs set blocked_step_index = $2 where id = $1`, [
    row.id,
    stepIndex,
  ]);
  if ((inserted.rowCount ?? 0) === 0) {
    return;
  }
  await owner.query(
    `insert into audit_events
       (tenant_id, actor_user_id, department_id, action, target_type, target_id, payload)
     values ($1, $2, $3, 'pipeline.gate_requested', 'pipeline_run', $4, $5::jsonb)`,
    [
      row.tenant_id,
      row.actor_id,
      row.department_id,
      row.id,
      JSON.stringify({
        pipeline_id: row.pipeline_id,
        pipeline_name: row.pipeline_name,
        step: step.title,
        index: stepIndex,
      }),
    ],
  );
}

async function recordRetry(
  owner: Client,
  row: AdvanceRow,
  step: PipelineStep,
  attempt: number,
  backoffSeconds: number,
  stepIndex: number,
): Promise<void> {
  await owner.query(
    `insert into audit_events
       (tenant_id, actor_user_id, department_id, action, target_type, target_id, payload)
     values ($1, $2, $3, 'pipeline.step_retry', 'pipeline_run', $4, $5::jsonb)`,
    [
      row.tenant_id,
      row.actor_id,
      row.department_id,
      row.id,
      JSON.stringify({
        pipeline_id: row.pipeline_id,
        pipeline_name: row.pipeline_name,
        step: step.title,
        index: stepIndex,
        attempt,
        backoff_seconds: backoffSeconds,
      }),
    ],
  );
}

async function scheduleRetry(
  owner: Client,
  row: AdvanceRow,
  step: PipelineStep,
  stepIndex: number,
  attempt: number,
  backoffSeconds: number,
): Promise<void> {
  // 截断该步及之后的工作项并回退指针：到点后由下一轮重新派发同一步
  await owner.query(
    `update pipeline_runs
        set step_attempts = jsonb_set(step_attempts, ARRAY[$2::text], to_jsonb($3::int), true),
            next_retry_at = now() + make_interval(secs => $4::int),
            work_item_ids = coalesce(work_item_ids[1:$5], '{}'::uuid[]),
            next_step_index = $5,
            failed_step = null,
            finished_at = null,
            blocked_step_index = null
      where id = $1`,
    [row.id, String(stepIndex), attempt, backoffSeconds, stepIndex],
  );
  await recordRetry(owner, row, step, attempt, backoffSeconds, stepIndex);
}

/** 推进所有未完成的产线运行；返回本轮每条运行的处理结果 */
export async function advancePipelineRuns(
  owner: Client,
  hooks: PipelineActorResolver,
  options: AdvanceOptions = {},
): Promise<AdvanceOutcome[]> {
  const limit = Math.min(Math.max(options.limit ?? 10, 1), 50);
  const params: unknown[] = [];
  let filter = "";
  if (options.runIds && options.runIds.length > 0) {
    params.push(options.runIds);
    filter = `and r.id = any($1::uuid[])`;
  }
  params.push(limit);

  const { rows } = await owner.query<AdvanceRow>(
    `select r.id, r.pipeline_id, r.tenant_id, r.department_id, r.work_item_ids,
            r.next_step_index, r.skipped_steps, r.params,
            r.next_retry_at, r.step_attempts, r.blocked_step_index,
            p.name as pipeline_name, p.steps,
            coalesce(r.requested_by, p.created_by) as actor_id
       from pipeline_runs r
       join pipelines p on p.id = r.pipeline_id
      where r.finished_at is null
        ${filter}
      order by r.created_at
      limit $${params.length}`,
    params,
  );

  const outcomes: AdvanceOutcome[] = [];

  for (const scanned of rows) {
    // 容器 mail-worker 与宿主机 ops-runner 会同时 sweep：先抢运行级 advisory lock，
    // 抢不到说明另一端正在推进；抢到后重读最新状态再决策，避免同一步被重复派发。
    const lock = await owner.query<{ ok: boolean }>(
      "select pg_try_advisory_lock(hashtext($1::text)) as ok",
      [scanned.id],
    );
    if (!lock.rows[0]?.ok) {
      continue;
    }
    try {
      const fresh = await loadRunRow(owner, scanned.id);
      if (!fresh) {
        continue;
      }
      await advanceRow(owner, fresh, hooks, outcomes);
    } finally {
      await owner.query("select pg_advisory_unlock(hashtext($1::text))", [scanned.id]);
    }
  }

  return outcomes;
}

/** 加锁后重读运行，避免使用扫描时的过期快照 */
async function loadRunRow(owner: Client, runId: string): Promise<AdvanceRow | null> {
  const { rows } = await owner.query<AdvanceRow>(
    `select r.id, r.pipeline_id, r.tenant_id, r.department_id, r.work_item_ids,
            r.next_step_index, r.skipped_steps, r.params,
            r.next_retry_at, r.step_attempts, r.blocked_step_index,
            p.name as pipeline_name, p.steps,
            coalesce(r.requested_by, p.created_by) as actor_id
       from pipeline_runs r
       join pipelines p on p.id = r.pipeline_id
      where r.id = $1
        and r.finished_at is null`,
    [runId],
  );
  return rows[0] ?? null;
}

/** 推进单条运行：一次只处理一步，后续由下一轮 sweep 继续 */
async function advanceRow(
  owner: Client,
  row: AdvanceRow,
  hooks: PipelineActorResolver,
  outcomes: AdvanceOutcome[],
): Promise<void> {
  const steps = Array.isArray(row.steps) ? row.steps : [];
  const nextIndex = row.next_step_index;
  const base = {
    runId: row.id,
    pipelineId: row.pipeline_id,
    pipelineName: row.pipeline_name,
  };

  if (steps.length === 0) {
    await markFinished(owner, row, null);
    outcomes.push({ ...base, action: "completed", step: null, failedStep: null, error: null });
    return;
  }

  // 退避窗口内不派发；下一轮 sweep 到点后再重试同一步
  if (row.next_retry_at && row.next_retry_at.getTime() > Date.now()) {
    outcomes.push({
      ...base,
      action: "waiting",
      step: steps[Math.min(nextIndex, steps.length - 1)]?.title ?? null,
      failedStep: null,
      error: null,
    });
    return;
  }

  if (nextIndex >= steps.length) {
    // 最后一步已派出：等工作项进入终态后收口；失败时同样先走退避重试
    const lastId = row.work_item_ids?.[nextIndex - 1];
    const lastState = lastId ? await loadWorkItem(owner, lastId) : null;
    const terminal =
      !lastState ||
      ["done", "waiting_review", "failed", "cancelled", "returned"].includes(lastState.status);
    if (terminal) {
      const lastStep = steps[steps.length - 1];
      const lastFailed =
        Boolean(lastState) &&
        ["failed", "cancelled", "returned"].includes(lastState?.status ?? "");
      if (lastFailed && lastStep.optional !== true) {
        const lastIndex = steps.length - 1;
        const retried = attemptsOf(row.step_attempts)[String(lastIndex)] ?? 0;
        const maxAttempts = Math.max(1, lastStep.maxAttempts ?? 1);
        if (lastStep.onFailure === "retry" && retried + 1 < maxAttempts) {
          const attempt = retried + 1;
          const backoff = Math.max(0, lastStep.retryBackoffSeconds ?? 300);
          await scheduleRetry(owner, row, lastStep, lastIndex, attempt, backoff);
          outcomes.push({
            ...base,
            action: "retry_scheduled",
            step: lastStep.title,
            failedStep: null,
            error: null,
          });
          return;
        }
      }
      await markFinished(owner, row, null);
      outcomes.push({ ...base, action: "completed", step: null, failedStep: null, error: null });
    } else {
      outcomes.push({
        ...base,
        action: "waiting",
        step: steps[steps.length - 1]?.title ?? null,
        failedStep: null,
        error: null,
      });
    }
    return;
  }

  let currentStep: PipelineStep | null = null;
  let state: WorkItemState | null = null;
  let stepFailed = false;
  let skippedSteps = row.skipped_steps ?? [];

  if (nextIndex > 0) {
    currentStep = steps[nextIndex - 1];
    const lastWorkItemId = row.work_item_ids?.[nextIndex - 1];
    if (!lastWorkItemId) {
      await markFinished(owner, row, currentStep.title);
      outcomes.push({
        ...base,
        action: "failed",
        step: currentStep.title,
        failedStep: currentStep.title,
        error: "上一步工作项缺失",
      });
      return;
    }

    state = await loadWorkItem(owner, lastWorkItemId);
    if (!state) {
      await markFinished(owner, row, currentStep.title);
      outcomes.push({
        ...base,
        action: "failed",
        step: currentStep.title,
        failedStep: currentStep.title,
        error: "上一步工作项不存在",
      });
      return;
    }

    if (state.status === "queued" || state.status === "running" || state.status === "draft") {
      outcomes.push({ ...base, action: "waiting", step: currentStep.title, failedStep: null, error: null });
      return;
    }

    stepFailed = ["failed", "cancelled", "returned"].includes(state.status);
    if (stepFailed && currentStep.optional !== true) {
      const retried = attemptsOf(row.step_attempts)[String(nextIndex - 1)] ?? 0;
      const maxAttempts = Math.max(1, currentStep.maxAttempts ?? 1);
      // 退避重派：到点后由下一轮重新派发同一步
      if (currentStep.onFailure === "retry" && retried + 1 < maxAttempts) {
        const attempt = retried + 1;
        const backoff = Math.max(0, currentStep.retryBackoffSeconds ?? 300);
        await scheduleRetry(owner, row, currentStep, nextIndex - 1, attempt, backoff);
        outcomes.push({
          ...base,
          action: "retry_scheduled",
          step: currentStep.title,
          failedStep: null,
          error: null,
        });
        return;
      }
      await markFinished(owner, row, currentStep.title);
      outcomes.push({
        ...base,
        action: "failed",
        step: currentStep.title,
        failedStep: currentStep.title,
        error: `上一步状态为 ${state.status}`,
      });
      return;
    }

    if (stepFailed) {
      // 可选步骤失败：记入跳过清单，继续下一步（不引用上一步产物）
      skippedSteps = [...skippedSteps, currentStep.title];
    }
  }

  const nextStep = steps[nextIndex];

  // 人工卡点：没有批准记录就落卡点并停下，审批通过后才继续派发
  if (nextStep.gate === "manual") {
    const gateStatus = await loadGateStatus(owner, row.id, nextIndex);
    if (gateStatus === "rejected") {
      await markFinished(owner, row, nextStep.title);
      outcomes.push({
        ...base,
        action: "failed",
        step: nextStep.title,
        failedStep: nextStep.title,
        error: "人工卡点已驳回",
      });
      return;
    }
    if (gateStatus !== "approved") {
      await requestGate(owner, row, nextStep, nextIndex);
      outcomes.push({
        ...base,
        action: "blocked",
        step: nextStep.title,
        failedStep: null,
        error: null,
      });
      return;
    }
  }

  if (!row.actor_id) {
    await markFinished(owner, row, nextStep.title);
    outcomes.push({
      ...base,
      action: "failed",
      step: nextStep.title,
      failedStep: nextStep.title,
      error: "产线没有发起人，无法派发下一步",
    });
    return;
  }

  let workItemId: string;
  try {
    const context = await hooks.resolveContext(row.actor_id);
    if (!context.activeDepartmentId) {
      throw new Error("发起人已无有效任用");
    }
    const brief = applyPrevious(
      applyParams(nextStep.brief, normalizeRunParams(row.params)),
      stepFailed ? null : state?.text ?? null,
    );
    const assigned = await assignWork(context, {
      title: nextStep.title,
      brief,
      aiEmployeeId: nextStep.aiEmployeeId,
    });
    workItemId = assigned.workItemId;
  } catch (caught) {
    const message = errorMessage(caught);
    await markFinished(owner, row, nextStep.title);
    outcomes.push({
      ...base,
      action: "failed",
      step: nextStep.title,
      failedStep: nextStep.title,
      error: message,
    });
    return;
  }

  await owner.query(
    `update pipeline_runs
        set work_item_ids = array_append(work_item_ids, $2::uuid),
            next_step_index = $3,
            skipped_steps = $4::text[],
            failed_step = null,
            finished_at = null,
            next_retry_at = null,
            blocked_step_index = null
      where id = $1`,
    [row.id, workItemId, nextIndex + 1, skippedSteps],
  );
  await recordDispatch(owner, row, nextStep, workItemId);

  outcomes.push({
    ...base,
    action: stepFailed ? "skipped" : "dispatched",
    step: nextStep.title,
    failedStep: null,
    error: null,
  });
}

export interface ScheduledOutcome {
  pipelineId: string;
  pipelineName: string;
  runId: string | null;
  error: string | null;
}

/**
 * 定时触发：到点的产线发起一次运行。
 * 先占用本次窗口再执行，避免同一时间窗内重复触发（失败也要等下一个间隔）。
 */
export async function sweepScheduledPipelines(
  owner: Client,
  hooks: PipelineActorResolver,
  limit = 5,
): Promise<ScheduledOutcome[]> {
  const { rows } = await owner.query<{ id: string; name: string; created_by: string | null }>(
    `select id, name, created_by
       from pipelines
      where enabled
        and published_at is not null
        and archived_at is null
        and schedule_interval_minutes is not null
        and created_by is not null
        and (last_scheduled_at is null
             or last_scheduled_at <= now() - make_interval(mins => schedule_interval_minutes))
      order by last_scheduled_at nulls first
      limit $1`,
    [Math.min(Math.max(limit, 1), 20)],
  );

  const outcomes: ScheduledOutcome[] = [];
  for (const row of rows) {
    await owner.query(
      "update pipelines set last_scheduled_at = now(), updated_at = now() where id = $1",
      [row.id],
    );
    try {
      const context = await hooks.resolveContext(row.created_by as string);
      if (!context.activeDepartmentId) {
        throw new Error("发起人已无有效任用");
      }
      const result = await runPipeline(context, row.id, { trigger: "schedule" });
      outcomes.push({
        pipelineId: row.id,
        pipelineName: row.name,
        runId: result.runId,
        error: result.failedStep ? `首步派发失败：${result.failedStep}` : null,
      });
    } catch (caught) {
      outcomes.push({
        pipelineId: row.id,
        pipelineName: row.name,
        runId: null,
        error: errorMessage(caught),
      });
    }
  }
  return outcomes;
}
