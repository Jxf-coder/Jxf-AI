/**
 * 模块一补充：出站工具授权（破坏性工具人工闸门）。
 *
 * 边界：
 * - 授权按「员工 + 连接器 + 工具」维度，不保存调用参数；
 * - 只有 L1（platform:settings）能查看与裁决；
 * - worker 在破坏性工具调用前检查 approved 授权，未授权只落 pending 单并阻塞本次调用；
 * - 裁决写审计；不提供删除，历史保留。
 */

import { auditInTx } from "@/lib/audit";
import type { UserContext } from "@/lib/db/user-context";
import { withUserContext } from "@/lib/db/user-context";
import { requireContextPermission } from "@/lib/permissions/server";

export type OutboundApprovalStatus = "pending" | "approved" | "rejected";

export interface OutboundApprovalView {
  id: string;
  employeeId: string;
  employeeName: string | null;
  serverId: string;
  serverName: string | null;
  toolName: string;
  status: OutboundApprovalStatus;
  note: string | null;
  requestedByName: string | null;
  decidedByName: string | null;
  createdAt: string;
  decidedAt: string | null;
}

interface ApprovalRow {
  id: string;
  employee_id: string;
  employee_name: string | null;
  server_id: string;
  server_name: string | null;
  tool_name: string;
  status: string;
  note: string | null;
  requested_by_name: string | null;
  decided_by_name: string | null;
  created_at: Date;
  decided_at: Date | null;
}

function toView(row: ApprovalRow): OutboundApprovalView {
  const status: OutboundApprovalStatus = (["pending", "approved", "rejected"] as const).includes(
    row.status as OutboundApprovalStatus,
  )
    ? (row.status as OutboundApprovalStatus)
    : "pending";
  return {
    id: row.id,
    employeeId: row.employee_id,
    employeeName: row.employee_name,
    serverId: row.server_id,
    serverName: row.server_name,
    toolName: row.tool_name,
    status,
    note: row.note,
    requestedByName: row.requested_by_name,
    decidedByName: row.decided_by_name,
    createdAt: row.created_at.toISOString(),
    decidedAt: row.decided_at ? row.decided_at.toISOString() : null,
  };
}

export async function listOutboundApprovals(
  context: UserContext,
  limit = 50,
): Promise<OutboundApprovalView[]> {
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 200);
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "platform:settings");
    const { rows } = await client.query<ApprovalRow>(
      `select a.id, a.employee_id, a.server_id, a.tool_name, a.status, a.note,
              a.created_at, a.decided_at,
              e.name as employee_name, s.name as server_name,
              ru.name as requested_by_name, du.name as decided_by_name
         from mcp_outbound_approvals a
         left join ai_employees e on e.id = a.employee_id
         left join mcp_servers s on s.id = a.server_id
         left join users ru on ru.id = a.requested_by
         left join users du on du.id = a.decided_by
        where a.tenant_id = $1
        order by (a.status = 'pending') desc, a.created_at desc
        limit $2`,
      [context.tenantId, safeLimit],
    );
    return rows.map(toView);
  });
}

export interface OutboundDecisionResult {
  status: "approved" | "rejected";
  message: string;
}

export async function decideOutboundApproval(
  context: UserContext,
  approvalId: string,
  decision: "approve" | "reject",
  note = "",
): Promise<OutboundDecisionResult> {
  const status = decision === "approve" ? "approved" : "rejected";
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "platform:settings");
    const { rows } = await client.query<{
      department_id: string;
      employee_id: string;
      tool_name: string;
    }>(
      `update mcp_outbound_approvals
          set status = $2, decided_by = $3, decided_at = now(),
              note = left(nullif(btrim(coalesce($4, '')), ''), 500)
        where id = $1 and tenant_id = $5 and status = 'pending'
        returning department_id, employee_id, tool_name`,
      [approvalId, status, context.userId, note, context.tenantId],
    );
    const row = rows[0];
    if (!row) {
      throw new Error("授权单不存在或已处理");
    }
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: decision === "approve" ? "mcp.outbound_tool_approved" : "mcp.outbound_tool_rejected",
      targetType: "mcp_outbound_approval",
      targetId: approvalId,
      departmentId: row.department_id,
      payload: { tool: row.tool_name, employee_id: row.employee_id },
    });
    return {
      status,
      message:
        decision === "approve"
          ? "已授权，该员工下次调用将直接执行"
          : "已驳回，该员工不能调用此工具",
    };
  });
}
