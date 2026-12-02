/**
 * 产线人工卡点：待审批列表与放行 / 驳回。
 *
 * 设计边界：
 * - 卡点由 runner 在派发前自动落库（pipeline_run_gates），应用层只做读取与裁决；
 * - 放行只清掉 blocked_step_index，下一步仍由 runner 用发起人上下文派发；
 * - 驳回直接把运行收口为失败，不派发该步骤，也不产生交付物；
 * - 审批权限由 RLS 收紧到 L1 / L2 / 运行发起人，这里再用 pipeline:use 守卫。
 */

import { auditInTx } from "@/lib/audit";
import { withUserContext, type UserContext } from "@/lib/db/user-context";
import { createPipelineReflection } from "@/lib/employee-reflections";
import { errorMessage, log } from "@/lib/logger";
import { requireContextPermission } from "@/lib/permissions/server";
import type { PermissionResource } from "@/types/permission";

import { PipelineInputError } from "./pipelines";

export type PipelineGateStatus = "pending" | "approved" | "rejected" | "expired";

export interface PipelineGateView {
  id: string;
  runId: string;
  pipelineId: string;
  pipelineName: string;
  stepIndex: number;
  stepTitle: string;
  status: PipelineGateStatus;
  note: string | null;
  requestedAt: string;
  decidedAt: string | null;
  requesterName: string | null;
  requesterLevel: string | null;
  departmentName: string | null;
}

interface GateRow {
  id: string;
  pipeline_run_id: string;
  pipeline_id: string;
  pipeline_name: string;
  step_index: number;
  step_title: string;
  status: string;
  note: string | null;
  requested_at: Date;
  decided_at: Date | null;
  requester_name: string | null;
  requester_level: string | null;
  department_name: string | null;
}

function departmentResource(context: UserContext): PermissionResource {
  const departmentId = context.activeDepartmentId;
  return { kind: "department", id: departmentId ?? undefined, departmentId };
}

function toGateView(row: GateRow): PipelineGateView {
  return {
    id: row.id,
    runId: row.pipeline_run_id,
    pipelineId: row.pipeline_id,
    pipelineName: row.pipeline_name,
    stepIndex: row.step_index,
    stepTitle: row.step_title,
    status: (row.status as PipelineGateStatus) ?? "pending",
    note: row.note,
    requestedAt: row.requested_at.toISOString(),
    decidedAt: row.decided_at ? row.decided_at.toISOString() : null,
    requesterName: row.requester_name,
    requesterLevel: row.requester_level,
    departmentName: row.department_name,
  };
}

/** 待我审批的产线卡点：可见范围由 RLS 与部门子树决定 */
export async function listPendingPipelineGates(context: UserContext): Promise<PipelineGateView[]> {
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "pipeline:use", departmentResource(context));
    const { rows } = await client.query<GateRow>(
      `select g.id, g.pipeline_run_id, r.pipeline_id, p.name as pipeline_name,
              g.step_index, g.step_title, g.status, g.note, g.requested_at, g.decided_at,
              u.name as requester_name,
              app.effective_access_level(r.requested_by) as requester_level,
              d.name as department_name
         from pipeline_run_gates g
         join pipeline_runs r on r.id = g.pipeline_run_id
         join pipelines p on p.id = r.pipeline_id
         left join users u on u.id = r.requested_by
         left join departments d on d.id = r.department_id
        where g.tenant_id = $1
          and g.status = 'pending'
          and r.finished_at is null
        order by g.requested_at`,
      [context.tenantId],
    );
    return rows.map(toGateView);
  });
}

interface GateDecisionRow {
  id: string;
  status: string;
  pipeline_run_id: string;
  pipeline_id: string;
  pipeline_name: string;
  steps: unknown;
  step_index: number;
  step_title: string;
  department_id: string;
  finished_at: Date | null;
}

/**
 * 裁决人工卡点。
 * approve：清掉阻塞标记，runner 下一轮用发起人上下文派发该步骤；
 * reject：运行直接收口为失败，失败步骤记为卡点步骤。
 * 运行表对应用角色只读，真正的状态变更由 app.pipeline_gate_decide 写入。
 */
export async function decidePipelineGate(
  context: UserContext,
  gateId: string,
  decision: "approve" | "reject",
  note = "",
): Promise<void> {
  const trimmed = note.trim().slice(0, 500);
  await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "pipeline:use", departmentResource(context));
    const { rows } = await client.query<GateDecisionRow>(
      `select g.id, g.status, g.pipeline_run_id, g.step_index, g.step_title,
              g.department_id, r.finished_at,
              p.id as pipeline_id, p.name as pipeline_name, p.steps
         from pipeline_run_gates g
         join pipeline_runs r on r.id = g.pipeline_run_id
         join pipelines p on p.id = r.pipeline_id
        where g.id = $1 and g.tenant_id = $2`,
      [gateId, context.tenantId],
    );
    const gate = rows[0];
    if (!gate) {
      throw new PipelineInputError("卡点不存在或无权处理");
    }
    if (gate.status !== "pending") {
      throw new PipelineInputError("该卡点已处理，请刷新后再看");
    }
    if (gate.finished_at) {
      throw new PipelineInputError("该产线运行已结束，卡点不再处理");
    }

    await client.query(`select app.pipeline_gate_decide($1, $2, $3)`, [
      gateId,
      decision === "approve",
      trimmed,
    ]);

    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: decision === "approve" ? "pipeline.gate_approved" : "pipeline.gate_rejected",
      targetType: "pipeline_run",
      targetId: gate.pipeline_run_id,
      departmentId: gate.department_id,
      payload: {
        gate_id: gateId,
        step: gate.step_title,
        index: gate.step_index,
        note: trimmed || null,
      },
    });

    // 驳回后为执行该步骤的员工生成反思草稿；失败不影响裁决本身
    if (decision === "reject") {
      const steps = Array.isArray(gate.steps) ? gate.steps : [];
      const step = steps[gate.step_index] as { aiEmployeeId?: unknown } | undefined;
      const employeeId = typeof step?.aiEmployeeId === "string" ? step.aiEmployeeId : null;
      if (employeeId) {
        await client.query("savepoint gate_reflection");
        try {
          await createPipelineReflection(client, {
            tenantId: context.tenantId,
            departmentId: gate.department_id,
            employeeId,
            runId: gate.pipeline_run_id,
            pipelineId: gate.pipeline_id,
            pipelineName: gate.pipeline_name,
            stepIndex: gate.step_index,
            stepTitle: gate.step_title,
            reason: "卡点驳回",
            createdBy: context.userId,
          });
          await client.query("release savepoint gate_reflection");
        } catch (caught) {
          await client.query("rollback to savepoint gate_reflection");
          log("warn", "gate_reflection_failed", {
            gate_id: gateId,
            error: errorMessage(caught),
          });
        }
      }
    }
  });
}
