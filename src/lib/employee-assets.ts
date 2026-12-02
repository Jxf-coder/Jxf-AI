/**
 * 员工资产：画像 / 反思 / 经验三类。
 *
 * 边界：
 * - 不复制经验正文：experience 只存指针（source_type + source_id），原文仍在知识库；
 * - 首版资产不注入系统提示、不进检索，只读展示 + 人工转正；
 * - 转正只能经 app.employee_asset_promote（L1 或 knowledge:confirm）；
 * - 可见范围由员工可见性与部门 RLS 共同决定。
 */

import { auditInTx } from "@/lib/audit";
import { withUserContext, type UserContext } from "@/lib/db/user-context";
import { PermissionDeniedError } from "@/lib/permissions/guard";

import { PipelineInputError } from "./pipelines";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BODY_CHARS = 8000;

/** 入口守卫：无有效任用直接拒绝；数据范围仍由 RLS 的 can_read / can_write 决定 */
function assertActiveMember(context: UserContext): void {
  if (!context.accessLevel) {
    throw new PermissionDeniedError({ allowed: false, reason: "当前账号没有有效任用" });
  }
}

export type EmployeeAssetKind = "profile" | "reflection" | "experience";
export type EmployeeAssetStatus = "draft" | "pending" | "active" | "archived";
export type EmployeeAssetSource =
  | "manual"
  | "work_item"
  | "pipeline_run"
  | "skill_run"
  | "knowledge_card";

export interface EmployeeAssetView {
  id: string;
  employeeId: string;
  employeeName: string;
  kind: EmployeeAssetKind;
  title: string;
  body: string;
  evidence: unknown[];
  status: EmployeeAssetStatus;
  sourceType: EmployeeAssetSource;
  sourceId: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface EmployeeAssetInput {
  employeeId: string;
  kind: EmployeeAssetKind;
  title: string;
  body: string;
  evidence?: unknown[];
  sourceType?: EmployeeAssetSource;
  sourceId?: string | null;
}

interface EmployeeAssetRow {
  id: string;
  employee_id: string;
  employee_name: string | null;
  kind: string;
  title: string;
  body: string;
  evidence: unknown;
  status: string;
  source_type: string;
  source_id: string | null;
  created_at: Date;
  decided_at: Date | null;
}

const KINDS: readonly EmployeeAssetKind[] = ["profile", "reflection", "experience"];
const SOURCES: readonly EmployeeAssetSource[] = [
  "manual",
  "work_item",
  "pipeline_run",
  "skill_run",
  "knowledge_card",
];

function toAssetView(row: EmployeeAssetRow): EmployeeAssetView {
  return {
    id: row.id,
    employeeId: row.employee_id,
    employeeName: row.employee_name ?? "（员工不可见）",
    kind: (KINDS.includes(row.kind as EmployeeAssetKind)
      ? row.kind
      : "reflection") as EmployeeAssetKind,
    title: row.title,
    body: row.body,
    evidence: Array.isArray(row.evidence) ? row.evidence : [],
    status: row.status as EmployeeAssetStatus,
    sourceType: (SOURCES.includes(row.source_type as EmployeeAssetSource)
      ? row.source_type
      : "manual") as EmployeeAssetSource,
    sourceId: row.source_id,
    createdAt: row.created_at.toISOString(),
    decidedAt: row.decided_at ? row.decided_at.toISOString() : null,
  };
}

function normalizeInput(input: EmployeeAssetInput): EmployeeAssetInput {
  const employeeId = String(input.employeeId ?? "").trim();
  if (!UUID.test(employeeId)) {
    throw new PipelineInputError("请选择 AI 员工");
  }
  if (!KINDS.includes(input.kind)) {
    throw new PipelineInputError("资产类型不正确");
  }
  const title = String(input.title ?? "").trim();
  if (!title || title.length > 120) {
    throw new PipelineInputError("资产标题不能为空且不超过 120 字");
  }
  const body = String(input.body ?? "").trim();
  if (body.length > MAX_BODY_CHARS) {
    throw new PipelineInputError(`资产正文不能超过 ${MAX_BODY_CHARS} 字`);
  }
  const evidence = Array.isArray(input.evidence) ? input.evidence : [];
  const sourceType = input.sourceType ?? "manual";
  if (!SOURCES.includes(sourceType)) {
    throw new PipelineInputError("资产来源类型不正确");
  }
  const sourceId = input.sourceId ? String(input.sourceId) : null;
  if (sourceId && !UUID.test(sourceId)) {
    throw new PipelineInputError("资产来源 ID 不正确");
  }
  return { employeeId, kind: input.kind, title, body, evidence, sourceType, sourceId };
}

export async function listEmployeeAssets(
  context: UserContext,
  employeeId: string,
): Promise<EmployeeAssetView[]> {
  assertActiveMember(context);
  return withUserContext(context, async (client) => {
    const { rows } = await client.query<EmployeeAssetRow>(
      `select a.id, a.employee_id, e.name as employee_name, a.kind, a.title, a.body,
              a.evidence, a.status, a.source_type, a.source_id, a.created_at, a.decided_at
         from employee_assets a
         join ai_employees e on e.id = a.employee_id
        where a.tenant_id = $1 and a.employee_id = $2
        order by a.created_at desc
        limit 50`,
      [context.tenantId, employeeId],
    );
    return rows.map(toAssetView);
  });
}

export async function createEmployeeAsset(
  context: UserContext,
  input: EmployeeAssetInput,
): Promise<EmployeeAssetView> {
  assertActiveMember(context);
  const normalized = normalizeInput(input);
  const departmentId = context.activeDepartmentId;
  if (!departmentId) {
    throw new PipelineInputError("当前账号没有有效部门上下文");
  }
  return withUserContext(context, async (client) => {
    const employee = await client.query<{ id: string }>(
      `select id from ai_employees where id = $1`,
      [normalized.employeeId],
    );
    if (employee.rowCount === 0) {
      throw new PipelineInputError("AI 员工不存在或无权访问");
    }

    const { rows } = await client.query<EmployeeAssetRow>(
      `with inserted as (
         insert into employee_assets
           (tenant_id, department_id, employee_id, kind, title, body, evidence,
            status, source_type, source_id, created_by)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb, 'draft', $8, $9, $10)
         returning *
       )
       select a.id, a.employee_id, e.name as employee_name, a.kind, a.title, a.body,
              a.evidence, a.status, a.source_type, a.source_id, a.created_at, a.decided_at
         from inserted a
         join ai_employees e on e.id = a.employee_id`,
      [
        context.tenantId,
        departmentId,
        normalized.employeeId,
        normalized.kind,
        normalized.title,
        normalized.body,
        JSON.stringify(normalized.evidence),
        normalized.sourceType,
        normalized.sourceId,
        context.userId,
      ],
    );
    const row = rows[0];
    if (!row) {
      throw new PipelineInputError("员工资产创建失败");
    }
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "employee_asset.created",
      targetType: "employee_asset",
      targetId: row.id,
      departmentId,
      payload: { employee_id: normalized.employeeId, kind: normalized.kind },
    });
    return toAssetView(row);
  });
}

export async function updateEmployeeAsset(
  context: UserContext,
  assetId: string,
  input: Pick<EmployeeAssetInput, "title" | "body" | "evidence">,
): Promise<void> {
  assertActiveMember(context);
  const title = String(input.title ?? "").trim();
  if (!title || title.length > 120) {
    throw new PipelineInputError("资产标题不能为空且不超过 120 字");
  }
  const body = String(input.body ?? "").trim();
  if (body.length > MAX_BODY_CHARS) {
    throw new PipelineInputError(`资产正文不能超过 ${MAX_BODY_CHARS} 字`);
  }
  const evidence = Array.isArray(input.evidence) ? input.evidence : [];
  await withUserContext(context, async (client) => {
    const updated = await client.query(
      `update employee_assets
          set title = $3, body = $4, evidence = $5::jsonb
        where id = $1 and tenant_id = $2 and status in ('draft', 'pending')`,
      [assetId, context.tenantId, title, body, JSON.stringify(evidence)],
    );
    if (updated.rowCount === 0) {
      throw new PipelineInputError("只有草稿或待转正资产可以编辑");
    }
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "employee_asset.updated",
      targetType: "employee_asset",
      targetId: assetId,
      departmentId: context.activeDepartmentId,
    });
  });
}

export async function archiveEmployeeAsset(
  context: UserContext,
  assetId: string,
): Promise<void> {
  assertActiveMember(context);
  await withUserContext(context, async (client) => {
    const updated = await client.query(
      `update employee_assets
          set status = 'archived'
        where id = $1 and tenant_id = $2 and status <> 'archived'`,
      [assetId, context.tenantId],
    );
    if (updated.rowCount === 0) {
      throw new PipelineInputError("资产不存在或已归档");
    }
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "employee_asset.archived",
      targetType: "employee_asset",
      targetId: assetId,
      departmentId: context.activeDepartmentId,
    });
  });
}

export async function promoteEmployeeAsset(
  context: UserContext,
  assetId: string,
): Promise<void> {
  assertActiveMember(context);
  await withUserContext(context, async (client) => {
    try {
      await client.query(`select app.employee_asset_promote($1)`, [assetId]);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "42501") {
        throw new PipelineInputError("无权转正该员工资产");
      }
      if (code === "22023") {
        throw new PipelineInputError("只有草稿或待转正资产可以转正");
      }
      if (code === "P0002") {
        throw new PipelineInputError("员工资产不存在或无权处理");
      }
      throw error;
    }
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "employee_asset.promoted",
      targetType: "employee_asset",
      targetId: assetId,
      departmentId: context.activeDepartmentId,
    });
  });
}
