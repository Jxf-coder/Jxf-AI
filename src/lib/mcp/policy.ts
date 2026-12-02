/**
 * M4：MCP 工具调用策略接口（首版只 allow / deny）。
 *
 * 判定依据（与 worker 的既有过滤保持一致）：
 * - 连接器停用 -> deny；
 * - 健康状态 down（已熔断）-> deny；degraded 仍允许；
 * - allowed_tools 非空且不含目标工具 -> deny。
 *
 * require_approval 仅为类型预留：出站审批在自动化阶段接入后才可能返回，
 * 本文件在当前版本不会返回该值。
 *
 * 约束：mcp_servers 的 RLS 目前只允许 L1（jxf_app）与 worker 读取，
 * 因此 decideToolCall 在用户上下文里天然只对 L1 生效；后续给 Skill /
 * 自动化复用时必须走 worker 快照或单独评审 RLS，不能在这里绕过。
 */
import type { ToolHealth, ToolPolicy } from "@/lib/contracts/tools";
import type { UserContext } from "@/lib/db/user-context";
import { withUserContext } from "@/lib/db/user-context";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TOOL_NAME = 200;

export interface ToolPolicyInput {
  toolName: string;
  enabled: boolean;
  health: ToolHealth;
  allowedTools: string[];
}

interface ConnectorPolicyRow {
  enabled: boolean;
  health_status: string;
  allowed_tools: string[] | null;
}

function toHealthStatus(raw: string): ToolHealth {
  return raw === "healthy" || raw === "degraded" || raw === "down" ? raw : "unknown";
}

/** 解析契约工具标识 mcp:<serverId>:<toolName>；不合法返回 null */
export function parseToolRef(toolRef: string): { serverId: string; toolName: string } | null {
  if (!toolRef.startsWith("mcp:")) {
    return null;
  }
  const rest = toolRef.slice(4);
  const index = rest.indexOf(":");
  if (index <= 0 || index === rest.length - 1) {
    return null;
  }
  const serverId = rest.slice(0, index).trim().toLowerCase();
  const toolName = rest.slice(index + 1).trim();
  if (!UUID_PATTERN.test(serverId) || !toolName || toolName.length > MAX_TOOL_NAME) {
    return null;
  }
  return { serverId, toolName };
}

/** 纯函数判定：供已持有连接器快照的调用方复用，避免二次查询 */
export function evaluateToolPolicy(input: ToolPolicyInput): ToolPolicy {
  const toolName = input.toolName.trim();
  if (!toolName) {
    return { decision: "deny", reason: "invalid_tool_name" };
  }
  if (!input.enabled) {
    return { decision: "deny", reason: "connector_disabled" };
  }
  if (input.health === "down") {
    return { decision: "deny", reason: "connector_down" };
  }
  if (input.allowedTools.length > 0 && !input.allowedTools.includes(toolName)) {
    return { decision: "deny", reason: "tool_not_in_allowlist" };
  }
  return { decision: "allow" };
}

/**
 * 契约入口：按工具标识读取连接器当前状态后给出策略。
 * 目前由 L1 的 RLS 兜底（非 L1 读到 0 行 -> connector_not_found）；
 * 未来的 Skill / 自动化应通过 worker 快照复用 evaluateToolPolicy。
 */
export async function decideToolCall(
  context: UserContext,
  toolRef: string,
): Promise<ToolPolicy> {
  const ref = parseToolRef(toolRef);
  if (!ref) {
    return { decision: "deny", reason: "invalid_tool_ref" };
  }

  return withUserContext(context, async (client) => {
    const { rows } = await client.query<ConnectorPolicyRow>(
      `select enabled, health_status, allowed_tools
         from mcp_servers
        where tenant_id = $1 and id = $2`,
      [context.tenantId, ref.serverId],
    );
    const row = rows[0];
    if (!row) {
      return { decision: "deny", reason: "connector_not_found" };
    }
    return evaluateToolPolicy({
      toolName: ref.toolName,
      enabled: row.enabled,
      health: toHealthStatus(row.health_status),
      allowedTools: row.allowed_tools ?? [],
    });
  });
}
