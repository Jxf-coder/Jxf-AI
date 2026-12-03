/**
 * 自动化产线：定义 + 派活 + 链式推进。
 *
 * 设计边界：
 * - 产线是「一组派活步骤」的模板，不新增执行引擎；每一步复用 assignWork，
 *   生成 work_item + kind='task' 的 run，沿用现有 worker 队列与人工验收；
 * - 运行一次只派出第一步，之后由上一步的结果驱动下一步（宿主机 runner 推进），
 *   这样后续步骤可以引用上一步交付物；
 * - 某一步失败时停止后续步骤；标记 optional 的步骤失败则跳过并继续；
 * - 产线可设置定时（间隔分钟数），由 runner 到点自动发起运行。
 */

import type { PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import { withUserContext, type UserContext } from "@/lib/db/user-context";
import { capturePipelineRunExperience } from "@/lib/knowledge/experience/collectors";
import { isArchiveFolder, type FolderKey } from "@/lib/knowledge/folders";
import { errorMessage, log } from "@/lib/logger";
import { requireContextPermission } from "@/lib/permissions/server";
import { validateSchema, type JsonSchema } from "@/lib/skills/schema";
import { applyParams, normalizeRunParams, validateRunParams } from "@/lib/pipelines-params";
import type { PermissionResource } from "@/types/permission";
import { assignWork } from "@/lib/work-items";

export class PipelineInputError extends Error {}

export type PipelineStepGate = "none" | "manual";
export type PipelineStepFailure = "stop" | "continue" | "retry";

export interface PipelineStep {
  title: string;
  brief: string;
  aiEmployeeId: string;
  /** 员工名称快照：员工改名/停用后仍能展示当时的产线定义 */
  aiEmployeeName: string;
  /** 可选步骤：失败时跳过并继续后续步骤，而不是整条产线停止 */
  optional?: boolean;
  /** manual = 派发前需要人工批准 */
  gate?: PipelineStepGate;
  /** 失败策略：stop 终止 / continue 跳过 / retry 退避重试 */
  onFailure?: PipelineStepFailure;
  /** 仅 onFailure = retry 生效，含首次最多 3 次 */
  maxAttempts?: number;
  retryBackoffSeconds?: number;
  timeoutMinutes?: number;
}

export interface PipelineStepInput {
  title: string;
  brief: string;
  aiEmployeeId: string;
  aiEmployeeName: string;
  optional?: boolean;
  gate?: PipelineStepGate;
  onFailure?: PipelineStepFailure;
  maxAttempts?: number;
  retryBackoffSeconds?: number;
  timeoutMinutes?: number;
}

export interface PipelineConfig {
  /** auto = 直接执行；confirm_plan = 派发前确认执行计划 */
  executionMode: "auto" | "confirm_plan";
  defaultTimeoutMinutes: number;
}

export type PipelineStatus = "draft" | "published" | "archived";

export const PIPELINE_PARAMS_DEFAULT: JsonSchema = {
  type: "object",
  properties: {},
  required: [],
};

export interface PipelineView {
  id: string;
  name: string;
  description: string;
  steps: PipelineStep[];
  enabled: boolean;
  /** 定时触发间隔（分钟）；null = 只手动触发 */
  scheduleIntervalMinutes: number | null;
  lastScheduledAt: string | null;
  /** 外部 Webhook 是否可用（令牌只存哈希，页面只显示末 4 位） */
  webhookEnabled: boolean;
  webhookTokenHint: string | null;
  /** 已订阅的内部事件类型 */
  eventTypes: string[];
  /** 收口时把交付物强制归档到的语义目录；null = 不归档 */
  archiveFolder: string | null;
  /** 运行参数 Schema（复用技能契约的 JSON Schema 子集） */
  params: JsonSchema;
  config: PipelineConfig;
  /** null = 草稿；非 null = 已发布 */
  publishedAt: string | null;
  archivedAt: string | null;
  definitionVersion: number;
  status: PipelineStatus;
  createdAt: string;
}

export type PipelineRunStatus = "running" | "waiting_review" | "done" | "partial" | "blocked";

export type PipelineTriggerKind = "manual" | "schedule" | "webhook" | "event";

export interface PipelineRunView {
  id: string;
  pipelineId: string;
  pipelineName: string;
  workItemIds: string[];
  activeCount: number;
  reviewCount: number;
  doneCount: number;
  failedCount: number;
  failedStep: string | null;
  /** 因失败被跳过的可选步骤 */
  skippedSteps: string[];
  /** manual / schedule / webhook / event */
  triggerKind: PipelineTriggerKind;
  /** 触发来源摘要（webhook 请求摘要 / 事件 ID） */
  triggerRef: string | null;
  /** 草稿试跑，不计入正式历史聚合 */
  isPreview: boolean;
  /** 因人工卡点停下的步骤标题；null = 未卡住 */
  pendingGateStep: string | null;
  /** 卡住的步骤下标；null = 未卡住 */
  blockedStepIndex: number | null;
  status: PipelineRunStatus;
  createdAt: string;
}

export interface CreatePipelineInput {
  name: string;
  description?: string;
  scheduleIntervalMinutes?: number | null;
  /** 收口时把交付物强制归档到的语义目录 */
  archiveFolder?: string | null;
  /** 运行参数 Schema；缺省为空对象 Schema */
  params?: unknown;
  config?: unknown;
  steps: PipelineStepInput[];
}

export const MAX_STEPS = 10;
export const MIN_SCHEDULE_MINUTES = 5;
export const MAX_SCHEDULE_MINUTES = 10_080;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface PipelineRow {
  id: string;
  name: string;
  description: string;
  steps: PipelineStep[] | null;
  enabled: boolean;
  schedule_interval_minutes: number | null;
  last_scheduled_at: Date | null;
  webhook_enabled: boolean;
  webhook_token_hint: string | null;
  event_types?: string[] | null;
  archive_folder: string | null;
  params: unknown;
  config: unknown;
  published_at: Date | null;
  archived_at: Date | null;
  definition_version: number;
  created_at: Date;
}

interface PipelineRunRow {
  id: string;
  pipeline_id: string;
  pipeline_name: string;
  work_item_ids: string[] | null;
  failed_step: string | null;
  skipped_steps: string[] | null;
  trigger_kind: string;
  trigger_ref: string | null;
  is_preview: boolean;
  created_at: Date;
  finished_at: Date | null;
  next_step_index: number;
  step_count: number;
  blocked_step_index: number | null;
  pending_gate_count: number;
  pending_gate_step: string | null;
  active_count: number;
  review_count: number;
  done_count: number;
  failed_count: number;
}

const PIPELINE_COLUMNS = `id, name, description, steps, enabled,
       schedule_interval_minutes, last_scheduled_at,
       webhook_enabled, webhook_token_hint, archive_folder,
       params, config, published_at, archived_at, definition_version, created_at`;

const TRIGGER_KINDS: readonly PipelineTriggerKind[] = ["manual", "schedule", "webhook", "event"];

function toTriggerKind(raw: string): PipelineTriggerKind {
  return (TRIGGER_KINDS as readonly string[]).includes(raw)
    ? (raw as PipelineTriggerKind)
    : "manual";
}

function departmentResource(context: UserContext): PermissionResource {
  const departmentId = context.activeDepartmentId;
  return { kind: "department", id: departmentId ?? undefined, departmentId };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** 运行参数 Schema：缺省为空对象；未支持的 Schema 关键字会作为错误返回 */
export function normalizePipelineParams(raw: unknown): JsonSchema {
  if (raw === undefined || raw === null) {
    return PIPELINE_PARAMS_DEFAULT;
  }
  if (!isPlainObject(raw)) {
    throw new PipelineInputError("运行参数 Schema 必须是 JSON 对象");
  }
  const issues = validateSchema(raw as JsonSchema, "params");
  if (issues.length > 0) {
    throw new PipelineInputError(
      `运行参数 Schema 不合法：${issues
        .slice(0, 3)
        .map((issue) => `${issue.path} ${issue.message}`)
        .join("；")}`,
    );
  }
  return raw as JsonSchema;
}

export function normalizePipelineConfig(raw: unknown): PipelineConfig {
  const record = isPlainObject(raw) ? raw : {};
  return {
    executionMode: record.executionMode === "confirm_plan" ? "confirm_plan" : "auto",
    defaultTimeoutMinutes: clampInt(record.defaultTimeoutMinutes, 1, 1440, 30),
  };
}

function pipelineStatus(row: PipelineRow): PipelineStatus {
  if (row.archived_at) {
    return "archived";
  }
  return row.published_at ? "published" : "draft";
}

function toPipelineView(row: PipelineRow): PipelineView {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    steps: Array.isArray(row.steps) ? row.steps : [],
    enabled: row.enabled,
    scheduleIntervalMinutes: row.schedule_interval_minutes ?? null,
    lastScheduledAt: row.last_scheduled_at ? row.last_scheduled_at.toISOString() : null,
    webhookEnabled: Boolean(row.webhook_enabled),
    webhookTokenHint: row.webhook_token_hint ?? null,
    eventTypes: Array.isArray(row.event_types) ? row.event_types : [],
    archiveFolder: row.archive_folder ?? null,
    params: normalizePipelineParams(row.params),
    config: normalizePipelineConfig(row.config),
    publishedAt: row.published_at ? row.published_at.toISOString() : null,
    archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
    definitionVersion: Number(row.definition_version ?? 1),
    status: pipelineStatus(row),
    createdAt: row.created_at.toISOString(),
  };
}

function runStatus(row: PipelineRunRow): PipelineRunStatus {
  if (row.pending_gate_count > 0) {
    return "blocked";
  }
  if (row.active_count > 0) {
    return "running";
  }
  // 已放行但尚未派发下一步：仍在运行中，避免误显示为已完成
  if (
    !row.finished_at &&
    row.review_count === 0 &&
    row.step_count > 0 &&
    row.next_step_index < row.step_count
  ) {
    return "running";
  }
  if (row.review_count > 0) {
    return "waiting_review";
  }
  // 可选步骤失败已被跳过并继续，不应把整条产线判定为有失败
  const skipped = row.skipped_steps?.length ?? 0;
  const effectiveFailed = Math.max(row.failed_count - skipped, 0);
  if (row.failed_step || effectiveFailed > 0) {
    return "partial";
  }
  return "done";
}

function normalizeSteps(raw: CreatePipelineInput["steps"]): PipelineStep[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new PipelineInputError("产线至少需要一步");
  }
  if (raw.length > MAX_STEPS) {
    throw new PipelineInputError(`产线最多 ${MAX_STEPS} 步`);
  }
  return raw.map((step, index) => {
    const title = String(step?.title ?? "").trim();
    const brief = String(step?.brief ?? "").trim();
    const aiEmployeeId = String(step?.aiEmployeeId ?? "").trim();
    const aiEmployeeName = String(step?.aiEmployeeName ?? "").trim();
    if (!title || title.length > 80) {
      throw new PipelineInputError(`第 ${index + 1} 步标题不能为空且不超过 80 字`);
    }
    if (!brief || brief.length > 2000) {
      throw new PipelineInputError(`第 ${index + 1} 步说明不能为空且不超过 2000 字`);
    }
    if (!UUID.test(aiEmployeeId)) {
      throw new PipelineInputError(`第 ${index + 1} 步未选择有效的 AI 员工`);
    }
    return {
      title,
      brief,
      aiEmployeeId,
      aiEmployeeName: aiEmployeeName.slice(0, 60) || "AI 员工",
      optional: step?.optional === true,
      gate: step?.gate === "manual" ? "manual" : "none",
      onFailure:
        step?.onFailure === "continue" || step?.onFailure === "retry"
          ? step.onFailure
          : "stop",
      maxAttempts: clampInt(step?.maxAttempts, 1, 3, 1),
      retryBackoffSeconds: clampInt(step?.retryBackoffSeconds, 0, 86_400, 300),
      timeoutMinutes: clampInt(step?.timeoutMinutes, 1, 1440, 30),
    };
  });
}

/** 定时间隔：null = 不定时；数字必须在 5–10080 分钟之间 */
function normalizeSchedule(value: unknown): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const minutes = Number(value);
  if (!Number.isInteger(minutes) || minutes < MIN_SCHEDULE_MINUTES || minutes > MAX_SCHEDULE_MINUTES) {
    throw new PipelineInputError(
      `定时间隔必须是 ${MIN_SCHEDULE_MINUTES}–${MAX_SCHEDULE_MINUTES} 之间的整数分钟`,
    );
  }
  return minutes;
}

/** 归档目录：空 = 不归档；只接受语义目录白名单（03–08） */
function normalizeArchiveFolder(value: unknown): FolderKey | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const folder = String(value);
  if (!isArchiveFolder(folder)) {
    throw new PipelineInputError("归档目录必须是 03-标准规范 到 08-复盘归档 之间的语义目录");
  }
  return folder;
}

export async function listPipelines(context: UserContext): Promise<PipelineView[]> {
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "pipeline:use", departmentResource(context));
    const { rows } = await client.query<PipelineRow>(
      `select p.id, p.name, p.description, p.steps, p.enabled,
              p.schedule_interval_minutes, p.last_scheduled_at,
              p.webhook_enabled, p.webhook_token_hint, p.archive_folder,
              p.params, p.config, p.published_at, p.archived_at, p.definition_version,
              p.created_at,
              coalesce(
                array_agg(s.event_type) filter (where s.enabled),
                '{}'::text[]
              ) as event_types
         from pipelines p
         left join pipeline_event_subscriptions s on s.pipeline_id = p.id
        where p.tenant_id = $1
        group by p.id
        order by p.created_at desc
        limit 50`,
      [context.tenantId],
    );
    return rows.map(toPipelineView);
  });
}

/** 读取单条产线；不存在或无权访问时返回 null */
export async function getPipeline(
  context: UserContext,
  pipelineId: string,
): Promise<PipelineView | null> {
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "pipeline:use", departmentResource(context));
    const { rows } = await client.query<PipelineRow>(
      `select p.id, p.name, p.description, p.steps, p.enabled,
              p.schedule_interval_minutes, p.last_scheduled_at,
              p.webhook_enabled, p.webhook_token_hint, p.archive_folder,
              p.params, p.config, p.published_at, p.archived_at, p.definition_version,
              p.created_at,
              coalesce(
                array_agg(s.event_type) filter (where s.enabled),
                '{}'::text[]
              ) as event_types
         from pipelines p
         left join pipeline_event_subscriptions s on s.pipeline_id = p.id
        where p.tenant_id = $1 and p.id = $2
        group by p.id
        limit 1`,
      [context.tenantId, pipelineId],
    );
    return rows.length > 0 ? toPipelineView(rows[0]) : null;
  });
}

export interface EmployeePipelineView {
  id: string;
  name: string;
  status: PipelineStatus;
}

/** 员工被哪些产线步骤引用；用于员工详情反查产线 */
export async function listEmployeePipelines(
  context: UserContext,
  employeeId: string,
): Promise<EmployeePipelineView[]> {
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "pipeline:use", departmentResource(context));
    const { rows } = await client.query<{
      id: string;
      name: string;
      published_at: Date | null;
      archived_at: Date | null;
    }>(
      `select distinct p.id, p.name, p.published_at, p.archived_at
         from pipelines p
         join lateral jsonb_array_elements(coalesce(p.steps, '[]'::jsonb)) as step on true
        where p.tenant_id = $1
          and step->>'aiEmployeeId' = $2
        order by p.name
        limit 20`,
      [context.tenantId, employeeId],
    );
    return rows.map((row) => {
      const status: PipelineStatus = row.archived_at
        ? "archived"
        : row.published_at
          ? "published"
          : "draft";
      return { id: row.id, name: row.name, status };
    });
  });
}

export async function createPipeline(
  context: UserContext,
  input: CreatePipelineInput,
): Promise<PipelineView> {
  const name = String(input.name ?? "").trim();
  if (!name || name.length > 60) {
    throw new PipelineInputError("产线名称不能为空且不超过 60 字");
  }
  const description = String(input.description ?? "").trim();
  if (description.length > 300) {
    throw new PipelineInputError("产线说明不能超过 300 字");
  }
  const steps = normalizeSteps(input.steps);
  const scheduleIntervalMinutes = normalizeSchedule(input.scheduleIntervalMinutes);
  const archiveFolder = normalizeArchiveFolder(input.archiveFolder);
  const params = normalizePipelineParams(input.params);
  const config = normalizePipelineConfig(input.config);
  const departmentId = context.activeDepartmentId;
  if (!departmentId) {
    throw new PipelineInputError("当前账号没有有效部门上下文");
  }

  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "pipeline:manage", departmentResource(context));
    const { rows } = await client.query<PipelineRow>(
      `insert into pipelines
         (tenant_id, department_id, name, description, steps, schedule_interval_minutes,
          archive_folder, params, config, created_by)
       values ($1, $2, $3, $4, $5::jsonb, $6, $7, $8::jsonb, $9::jsonb, $10)
       returning ${PIPELINE_COLUMNS}`,
      [
        context.tenantId,
        departmentId,
        name,
        description,
        JSON.stringify(steps),
        scheduleIntervalMinutes,
        archiveFolder,
        JSON.stringify(params),
        JSON.stringify(config),
        context.userId,
      ],
    );
    const row = rows[0];
    if (!row) {
      throw new PipelineInputError("产线创建失败");
    }
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "pipeline.created",
      targetType: "pipeline",
      targetId: row.id,
      departmentId,
      payload: { name, step_count: steps.length, archive_folder: archiveFolder },
    });
    return toPipelineView(row);
  });
}

/** 发布：推进定义版本并清除归档；草稿发布后才能定时 / Webhook / 事件触发 */
export async function publishPipeline(
  context: UserContext,
  pipelineId: string,
): Promise<PipelineView> {
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "pipeline:manage", departmentResource(context));
    const { rows } = await client.query<PipelineRow>(
      `update pipelines
          set published_at = coalesce(published_at, now()),
              archived_at = null,
              definition_version = case when published_at is null
                                        then definition_version + 1
                                        else definition_version
                                   end,
              updated_at = now()
        where id = $1 and tenant_id = $2
        returning ${PIPELINE_COLUMNS}`,
      [pipelineId, context.tenantId],
    );
    const row = rows[0];
    if (!row) {
      throw new PipelineInputError("产线不存在或无权操作");
    }
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "pipeline.published",
      targetType: "pipeline",
      targetId: pipelineId,
      departmentId: context.activeDepartmentId,
      payload: { definition_version: row.definition_version },
    });
    return toPipelineView(row);
  });
}

/** 归档：不可再发起新的正式运行；历史运行保留 */
export async function archivePipeline(
  context: UserContext,
  pipelineId: string,
): Promise<PipelineView> {
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "pipeline:manage", departmentResource(context));
    const { rows } = await client.query<PipelineRow>(
      `update pipelines
          set archived_at = now(), updated_at = now()
        where id = $1 and tenant_id = $2
        returning ${PIPELINE_COLUMNS}`,
      [pipelineId, context.tenantId],
    );
    const row = rows[0];
    if (!row) {
      throw new PipelineInputError("产线不存在或无权操作");
    }
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "pipeline.archived",
      targetType: "pipeline",
      targetId: pipelineId,
      departmentId: context.activeDepartmentId,
    });
    return toPipelineView(row);
  });
}

export async function setPipelineEnabled(
  context: UserContext,
  pipelineId: string,
  enabled: boolean,
): Promise<void> {
  await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "pipeline:manage", departmentResource(context));
    const updated = await client.query(
      `update pipelines
          set enabled = $3, updated_at = now()
        where id = $1 and tenant_id = $2`,
      [pipelineId, context.tenantId, enabled],
    );
    if (updated.rowCount === 0) {
      throw new PipelineInputError("产线不存在或无权操作");
    }
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: enabled ? "pipeline.enabled" : "pipeline.disabled",
      targetType: "pipeline",
      targetId: pipelineId,
      departmentId: context.activeDepartmentId,
    });
  });
}

/** 修改归档目录：null = 停止强制归档；只接受 03–08 语义目录 */
export async function setPipelineArchiveFolder(
  context: UserContext,
  pipelineId: string,
  folder: string | null,
): Promise<void> {
  const archiveFolder = normalizeArchiveFolder(folder);
  await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "pipeline:manage", departmentResource(context));
    const updated = await client.query(
      `update pipelines
          set archive_folder = $3, updated_at = now()
        where id = $1 and tenant_id = $2`,
      [pipelineId, context.tenantId, archiveFolder],
    );
    if (updated.rowCount === 0) {
      throw new PipelineInputError("产线不存在或无权操作");
    }
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "pipeline.archive_folder_changed",
      targetType: "pipeline",
      targetId: pipelineId,
      departmentId: context.activeDepartmentId,
      payload: { archive_folder: archiveFolder },
    });
  });
}

export type PipelineTrigger = PipelineTriggerKind;

export interface PipelineRunResult {
  runId: string;
  pipelineName: string;
  workItemIds: string[];
  failedStep: string | null;
  /** 下一个待派步骤下标；等于步骤总数表示已全部派出 */
  nextStepIndex: number;
  trigger: PipelineTrigger;
  /** 草稿试跑：不计入正式历史聚合 */
  preview: boolean;
  /** 停在人工卡点的步骤下标；null = 已派出 */
  blockedStepIndex: number | null;
}

export interface RunPipelineOptions {
  trigger?: PipelineTrigger;
  /** 触发来源摘要（Webhook 请求摘要 / 事件 ID），落库便于追溯 */
  triggerRef?: string | null;
  /** 本次运行参数；按 pipelines.params 校验后注入步骤说明 */
  params?: Record<string, unknown>;
  /** 草稿试跑；仅 manual 触发可用，需要 pipeline:manage */
  preview?: boolean;
}

export async function runPipeline(
  context: UserContext,
  pipelineId: string,
  options: RunPipelineOptions = {},
): Promise<PipelineRunResult> {
  const trigger: PipelineTrigger = TRIGGER_KINDS.includes(options.trigger as PipelineTrigger)
    ? (options.trigger as PipelineTrigger)
    : "manual";
  const triggerRef = options.triggerRef?.slice(0, 200) || null;
  const preview = options.preview === true;
  const pipeline = await withUserContext(context, async (client: PoolClient) => {
    await requireContextPermission(client, context, "pipeline:use", departmentResource(context));
    if (preview) {
      await requireContextPermission(client, context, "pipeline:manage", departmentResource(context));
    }
    const { rows } = await client.query<PipelineRow>(
      `select ${PIPELINE_COLUMNS}
         from pipelines
        where id = $1 and tenant_id = $2`,
      [pipelineId, context.tenantId],
    );
    const row = rows[0];
    if (!row) {
      throw new PipelineInputError("产线不存在或无权操作");
    }
    if (row.archived_at) {
      throw new PipelineInputError("产线已归档，不能发起新运行");
    }
    if (!row.enabled) {
      throw new PipelineInputError("产线已停用，请先启用");
    }
    if (!preview && !row.published_at) {
      throw new PipelineInputError("产线尚未发布，只能试跑；请先发布定义");
    }
    if (preview && trigger !== "manual") {
      throw new PipelineInputError("只有手动试跑可以执行未发布草稿");
    }
    if (!Array.isArray(row.steps) || row.steps.length === 0) {
      throw new PipelineInputError("产线没有可执行的步骤");
    }
    return row;
  });

  const runParams = normalizeRunParams(options.params);
  const paramIssues = validateRunParams(normalizePipelineParams(pipeline.params), runParams);
  if (paramIssues.length > 0) {
    throw new PipelineInputError(
      `运行参数不合法：${paramIssues
        .slice(0, 3)
        .map((issue) => `${issue.path} ${issue.message}`)
        .join("；")}`,
    );
  }

  const steps = pipeline.steps ?? [];
  const first = steps[0];
  // 人工卡点：首步也要先停下，由审批中心放行后 runner 再派发
  const startGated = first.gate === "manual";
  const workItemIds: string[] = [];
  let failedStep: string | null = null;

  // 只派第一步：后续步骤等上一步结束后由 runner 推进，便于引用上一步产物
  if (!startGated) {
    try {
      const assigned = await assignWork(context, {
        title: first.title,
        brief: applyParams(first.brief, runParams),
        aiEmployeeId: first.aiEmployeeId,
      });
      workItemIds.push(assigned.workItemId);
    } catch {
      failedStep = first.title;
    }
  }

  const nextStepIndex = startGated || failedStep ? 0 : 1;
  const blockedStepIndex = startGated ? 0 : null;

  const run = await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "pipeline:use", departmentResource(context));
    const departmentId = context.activeDepartmentId ?? null;
    if (!departmentId) {
      throw new PipelineInputError("当前账号没有有效部门上下文");
    }
    const { rows } = await client.query<{ id: string }>(
      `insert into pipeline_runs
         (pipeline_id, tenant_id, department_id, work_item_ids, failed_step,
          trigger_kind, trigger_ref, next_step_index, finished_at, requested_by,
          params, is_preview, blocked_step_index)
       values ($1, $2, $3, $4::uuid[], $5, $6, $7, $8,
               case when $9 then now() else null end, $10, $11::jsonb, $12, $13)
       returning id`,
      [
        pipeline.id,
        context.tenantId,
        departmentId,
        workItemIds,
        failedStep,
        trigger,
        triggerRef,
        nextStepIndex,
        failedStep !== null,
        context.userId,
        JSON.stringify(runParams),
        preview,
        blockedStepIndex,
      ],
    );
    const runId = rows[0]?.id;
    if (!runId) {
      throw new PipelineInputError("产线运行记录写入失败");
    }
    if (startGated) {
      await client.query(
        `insert into pipeline_run_gates
           (tenant_id, department_id, pipeline_run_id, step_index, step_title)
         values ($1, $2, $3, 0, $4)
         on conflict (pipeline_run_id, step_index) where status = 'pending' do nothing`,
        [context.tenantId, departmentId, runId, first.title],
      );
      await auditInTx(client, context, {
        actorUserId: context.userId,
        action: "pipeline.gate_requested",
        targetType: "pipeline_run",
        targetId: runId,
        departmentId,
        payload: { pipeline_id: pipeline.id, step: first.title, index: 0 },
      });
    }
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: Object.keys(runParams).length > 0 ? "pipeline.param_run" : "pipeline.run",
      targetType: "pipeline_run",
      targetId: runId,
      departmentId,
      payload: {
        pipeline_id: pipeline.id,
        pipeline_name: pipeline.name,
        created: workItemIds.length,
        failed_step: failedStep,
        trigger,
        trigger_ref: triggerRef,
        preview,
        param_keys: Object.keys(runParams),
        blocked_step_index: blockedStepIndex,
      },
    });

    if (failedStep) {
      // 首步派发失败即为终态：入队经验；采集失败不影响产线记录
      await client.query("savepoint experience_capture");
      try {
        await capturePipelineRunExperience(client, runId);
        await client.query("release savepoint experience_capture");
      } catch (error) {
        await client.query("rollback to savepoint experience_capture");
        log("warn", "experience_capture_failed", {
          run_id: runId,
          error: errorMessage(error),
        });
      }
    }

    return runId;
  });

  return {
    runId: run,
    pipelineName: pipeline.name,
    workItemIds,
    failedStep,
    nextStepIndex,
    trigger,
    preview,
    blockedStepIndex,
  };
}

export interface PipelineRunStepDetail {
  index: number;
  title: string;
  aiEmployeeName: string;
  optional: boolean;
  gate: PipelineStepGate;
  onFailure: PipelineStepFailure;
  maxAttempts: number;
  /** 已派出的工作项；null = 尚未派发 */
  workItemId: string | null;
  /** 工作项状态；null = 尚未派发 */
  workItemStatus: string | null;
  /** 已完成的退避重试次数 */
  attempts: number;
  /** 该步骤最近一条卡点状态；null = 无卡点 */
  gateStatus: string | null;
  gateNote: string | null;
  /** 交付文本（截断展示） */
  deliverable: string | null;
  skipped: boolean;
}

export interface PipelineRunDetailView {
  id: string;
  pipelineId: string;
  pipelineName: string;
  status: PipelineRunStatus;
  triggerKind: PipelineTriggerKind;
  triggerRef: string | null;
  isPreview: boolean;
  params: Record<string, unknown>;
  failedStep: string | null;
  skippedSteps: string[];
  blockedStepIndex: number | null;
  createdAt: string;
  finishedAt: string | null;
  steps: PipelineRunStepDetail[];
}

interface RunDetailRow {
  id: string;
  pipeline_id: string;
  pipeline_name: string;
  steps: PipelineStep[] | null;
  work_item_ids: string[] | null;
  params: unknown;
  trigger_kind: string;
  trigger_ref: string | null;
  is_preview: boolean;
  failed_step: string | null;
  skipped_steps: string[] | null;
  blocked_step_index: number | null;
  next_step_index: number;
  step_attempts: unknown;
  created_at: Date;
  finished_at: Date | null;
}

interface RunItemRow {
  id: string;
  status: string;
  text: string | null;
}

interface RunGateRow {
  step_index: number;
  status: string;
  note: string | null;
}

/** 运行详情：参数快照、逐步状态、卡点、重试与产物；可见范围由 pipeline_runs RLS 裁剪 */
export async function getPipelineRunDetail(
  context: UserContext,
  runId: string,
): Promise<PipelineRunDetailView | null> {
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "pipeline:use", departmentResource(context));
    const { rows } = await client.query<RunDetailRow>(
      `select r.id, r.pipeline_id, p.name as pipeline_name, p.steps,
              r.work_item_ids, r.params, r.trigger_kind, r.trigger_ref, r.is_preview,
              r.failed_step, r.skipped_steps, r.blocked_step_index, r.next_step_index,
              r.step_attempts, r.created_at, r.finished_at
         from pipeline_runs r
         join pipelines p on p.id = r.pipeline_id
        where r.id = $1 and r.tenant_id = $2`,
      [runId, context.tenantId],
    );
    const row = rows[0];
    if (!row) {
      return null;
    }

    const steps = Array.isArray(row.steps) ? row.steps : [];
    const workItemIds = row.work_item_ids ?? [];
    const itemResult =
      workItemIds.length > 0
        ? await client.query<RunItemRow>(
            `select id, status, deliverable->>'text' as text from work_items where id = any($1::uuid[])`,
            [workItemIds],
          )
        : { rows: [] as RunItemRow[] };
    const itemsById = new Map(itemResult.rows.map((item) => [item.id, item]));

    const gateResult = await client.query<RunGateRow>(
      `select step_index, status, note
         from pipeline_run_gates
        where pipeline_run_id = $1
        order by requested_at desc`,
      [runId],
    );
    // 每个步骤只取最近一条卡点
    const gateByStep = new Map<number, RunGateRow>();
    for (const gate of gateResult.rows) {
      if (!gateByStep.has(gate.step_index)) {
        gateByStep.set(gate.step_index, gate);
      }
    }

    const attempts =
      row.step_attempts !== null &&
      typeof row.step_attempts === "object" &&
      !Array.isArray(row.step_attempts)
        ? (row.step_attempts as Record<string, unknown>)
        : {};
    const skippedSteps = row.skipped_steps ?? [];

    let active = 0;
    let review = 0;
    let done = 0;
    let failed = 0;
    for (const item of itemsById.values()) {
      if (item.status === "queued" || item.status === "running") {
        active += 1;
      } else if (item.status === "waiting_review") {
        review += 1;
      } else if (item.status === "done") {
        done += 1;
      } else if (["failed", "cancelled", "returned"].includes(item.status)) {
        failed += 1;
      }
    }
    const pendingGate = gateResult.rows.some((gate) => gate.status === "pending");
    const status = runStatus({
      id: row.id,
      pipeline_id: row.pipeline_id,
      pipeline_name: row.pipeline_name,
      work_item_ids: workItemIds,
      failed_step: row.failed_step,
      skipped_steps: skippedSteps,
      trigger_kind: row.trigger_kind,
      trigger_ref: row.trigger_ref,
      is_preview: row.is_preview,
      created_at: row.created_at,
      finished_at: row.finished_at,
      next_step_index: row.next_step_index,
      step_count: steps.length,
      blocked_step_index: row.blocked_step_index,
      pending_gate_count: pendingGate ? 1 : 0,
      pending_gate_step: null,
      active_count: active,
      review_count: review,
      done_count: done,
      failed_count: failed,
    });

    return {
      id: row.id,
      pipelineId: row.pipeline_id,
      pipelineName: row.pipeline_name,
      status,
      triggerKind: toTriggerKind(row.trigger_kind),
      triggerRef: row.trigger_ref,
      isPreview: Boolean(row.is_preview),
      params: normalizeRunParams(row.params),
      failedStep: row.failed_step,
      skippedSteps,
      blockedStepIndex: row.blocked_step_index,
      createdAt: row.created_at.toISOString(),
      finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
      steps: steps.map((step, index) => {
        const itemId = workItemIds[index] ?? null;
        const item = itemId ? itemsById.get(itemId) : undefined;
        const gate = gateByStep.get(index);
        const attempt = attempts[String(index)];
        return {
          index,
          title: step.title,
          aiEmployeeName: step.aiEmployeeName,
          optional: step.optional === true,
          gate: step.gate === "manual" ? "manual" : "none",
          onFailure:
            step.onFailure === "continue" || step.onFailure === "retry" ? step.onFailure : "stop",
          maxAttempts: step.maxAttempts ?? 1,
          workItemId: itemId,
          workItemStatus: item?.status ?? null,
          attempts: typeof attempt === "number" ? attempt : 0,
          gateStatus: gate?.status ?? null,
          gateNote: gate?.note ?? null,
          deliverable: item?.text ? item.text.slice(0, 2000) : null,
          skipped: skippedSteps.includes(step.title),
        };
      }),
    };
  });
}

export async function listPipelineRuns(
  context: UserContext,
  limit = 10,
  pipelineId: string | null = null,
): Promise<PipelineRunView[]> {
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 50);
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "pipeline:use", departmentResource(context));
    const { rows } = await client.query<PipelineRunRow>(
      `select r.id, r.pipeline_id, p.name as pipeline_name, r.work_item_ids,
              r.failed_step, r.skipped_steps, r.trigger_kind, r.trigger_ref,
              r.is_preview, r.created_at, r.finished_at, r.next_step_index,
              r.blocked_step_index,
              jsonb_array_length(coalesce(p.steps, '[]'::jsonb)) as step_count,
              (select count(*)::int from pipeline_run_gates g
                where g.pipeline_run_id = r.id and g.status = 'pending') as pending_gate_count,
              (select g.step_title from pipeline_run_gates g
                where g.pipeline_run_id = r.id and g.status = 'pending'
                order by g.step_index limit 1) as pending_gate_step,
              coalesce(sum(case when wi.status in ('queued', 'running') then 1 else 0 end), 0)::int as active_count,
              coalesce(sum(case when wi.status = 'waiting_review' then 1 else 0 end), 0)::int as review_count,
              coalesce(sum(case when wi.status = 'done' then 1 else 0 end), 0)::int as done_count,
              coalesce(sum(case when wi.status in ('failed', 'cancelled', 'returned') then 1 else 0 end), 0)::int as failed_count
         from pipeline_runs r
         join pipelines p on p.id = r.pipeline_id
         left join work_items wi on wi.id = any(r.work_item_ids)
        where r.tenant_id = $1
          and ($3::uuid is null or r.pipeline_id = $3)
        group by r.id, p.name, p.steps
        order by r.created_at desc
        limit $2`,
      [context.tenantId, safeLimit, pipelineId],
    );
    return rows.map((row) => ({
      id: row.id,
      pipelineId: row.pipeline_id,
      pipelineName: row.pipeline_name,
      workItemIds: row.work_item_ids ?? [],
      activeCount: row.active_count,
      reviewCount: row.review_count,
      doneCount: row.done_count,
      failedCount: row.failed_count,
      failedStep: row.failed_step,
      skippedSteps: row.skipped_steps ?? [],
      triggerKind: toTriggerKind(row.trigger_kind),
      triggerRef: row.trigger_ref ?? null,
      isPreview: Boolean(row.is_preview),
      pendingGateStep: row.pending_gate_step,
      blockedStepIndex: row.blocked_step_index,
      status: runStatus(row),
      createdAt: row.created_at.toISOString(),
    }));
  });
}
