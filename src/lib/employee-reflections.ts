/**
 * 产线运行 → 员工反思资产。
 *
 * 边界：
 * - 只落结构化反思草稿（现象/根因/触发条件/下次规避/证据），根因与规避留给人工补充；
 * - 不复制交付物与经验正文，只用 source_type + source_id 回指运行；
 * - 同一运行 + 标题只生成一次；失败只记录日志，不影响产线收口或卡点裁决。
 */

import type { Queryable } from "@/lib/knowledge/experience/capture";

export type PipelineReflectionReason = "卡点驳回" | "执行失败";

export interface PipelineReflectionInput {
  tenantId: string;
  departmentId: string;
  employeeId: string;
  runId: string;
  pipelineId: string;
  pipelineName: string;
  stepIndex: number;
  stepTitle: string;
  reason: PipelineReflectionReason;
  /** 裁决人 / 发起人；系统自动生成时可为空 */
  createdBy: string | null;
}

/** 生成一条反思草稿；已存在同运行同标题时返回 null */
export async function createPipelineReflection(
  client: Queryable,
  input: PipelineReflectionInput,
): Promise<string | null> {
  const title = `${input.reason}：${input.stepTitle}`.slice(0, 120);
  const existing = await client.query(
    `select id from employee_assets
      where tenant_id = $1
        and kind = 'reflection'
        and source_type = 'pipeline_run'
        and source_id = $2
        and title = $3
      limit 1`,
    [input.tenantId, input.runId, title],
  );
  if (existing.rows.length > 0) {
    return null;
  }

  const body = [
    `现象：步骤「${input.stepTitle}」${input.reason}（产线「${input.pipelineName}」）。`,
    "根因：待补充。",
    "触发条件：该步骤配置了人工卡点或执行失败，本次运行已停止。",
    "下次规避：待补充。",
    `证据：产线 ${input.pipelineId} / 运行 ${input.runId} / 步骤 ${input.stepIndex + 1}。`,
  ].join("\n");
  const evidence = [
    { type: "pipeline_run", id: input.runId },
    { type: "pipeline", id: input.pipelineId },
    { type: "step_index", value: input.stepIndex },
  ];

  const inserted = await client.query(
    `insert into employee_assets
       (tenant_id, department_id, employee_id, kind, title, body, evidence,
        status, source_type, source_id, created_by)
     values ($1, $2, $3, 'reflection', $4, $5, $6::jsonb, 'draft', 'pipeline_run', $7, $8)
     returning id`,
    [
      input.tenantId,
      input.departmentId,
      input.employeeId,
      title,
      body,
      JSON.stringify(evidence),
      input.runId,
      input.createdBy,
    ],
  );
  const assetId = inserted.rows[0]?.id as string | undefined;
  if (!assetId) {
    return null;
  }

  await client.query(
    `insert into audit_events
       (tenant_id, actor_user_id, department_id, action, target_type, target_id, payload)
     values ($1, $2, $3, 'employee_asset.created', 'employee_asset', $4, $5::jsonb)`,
    [
      input.tenantId,
      input.createdBy,
      input.departmentId,
      assetId,
      JSON.stringify({
        employee_id: input.employeeId,
        kind: "reflection",
        source_type: "pipeline_run",
        source_id: input.runId,
        step: input.stepTitle,
      }),
    ],
  );
  return assetId;
}
