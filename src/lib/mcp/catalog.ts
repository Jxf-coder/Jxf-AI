/**
 * MCP 工具目录（只读投影）。
 *
 * 约束：
 * - 只读：不改变连接器配置、不改变调用权限；
 * - 只消费 mcp_servers.tools_cache 与 mcp_server_calls，不新增表；
 * - 风险来自 MCP 协议 annotations：destructiveHint -> destructive，
 *   readOnlyHint -> read，其余按 write 保守处理；
 * - 仅 L1 可见（platform:settings）。
 */
import type { ToolRef, ToolRisk } from "@/lib/contracts/tools";
import type { UserContext } from "@/lib/db/user-context";
import { withUserContext } from "@/lib/db/user-context";
import {
  normalizeTools,
  type McpHealthStatus,
  type McpToolSummary,
} from "@/lib/mcp/connectors";
import { requireContextPermission } from "@/lib/permissions/server";

/** 界面沿用的命名；类型真源在 contracts/tools.ts */
export type McpToolRisk = ToolRisk;

export interface McpCatalogServerInput {
  id: string;
  name: string;
  enabled: boolean;
  healthStatus: McpHealthStatus;
  allowedTools: string[];
  tools: McpToolSummary[];
}

export interface McpCatalogCallStat {
  serverId: string;
  toolName: string;
  callCount: number;
  failureCount: number;
  avgDurationMs: number | null;
  /** 近 30 天延迟 P95；无有效耗时样本时为 null */
  p95DurationMs: number | null;
  lastCalledAt: string | null;
  lastError: string | null;
}

export interface McpToolCatalogEntry {
  /** mcp:<serverId>:<toolName> */
  id: string;
  serverId: string;
  serverName: string;
  serverEnabled: boolean;
  health: McpHealthStatus;
  toolName: string;
  title: string;
  description: string;
  inputSchema: unknown;
  risk: McpToolRisk;
  readOnly: boolean;
  destructive: boolean;
  idempotent: boolean;
  openWorld: boolean;
  /** 连接器 allowed_tools 是否放行；空白名单 = 全部放行 */
  allowed: boolean;
  callCount: number;
  failureCount: number;
  failureRate: number;
  avgDurationMs: number | null;
  p95DurationMs: number | null;
  lastCalledAt: string | null;
  lastError: string | null;
}

const RISK_ORDER: Record<McpToolRisk, number> = {
  destructive: 0,
  write: 1,
  read: 2,
};

function toHealthStatus(raw: string): McpHealthStatus {
  return raw === "healthy" || raw === "degraded" || raw === "down" ? raw : "unknown";
}

export function riskFromAnnotations(
  annotations: Record<string, unknown> | null | undefined,
): McpToolRisk {
  if (annotations?.destructiveHint === true) {
    return "destructive";
  }
  if (annotations?.readOnlyHint === true) {
    return "read";
  }
  return "write";
}

export function buildToolCatalogEntries(
  servers: McpCatalogServerInput[],
  stats: McpCatalogCallStat[],
): McpToolCatalogEntry[] {
  const statMap = new Map(
    stats.map((item) => [`${item.serverId}\u0000${item.toolName}`, item]),
  );
  const entries: McpToolCatalogEntry[] = [];

  for (const server of servers) {
    for (const tool of server.tools) {
      const annotations = tool.annotations ?? {};
      const risk = riskFromAnnotations(annotations);
      const stat = statMap.get(`${server.id}\u0000${tool.name}`);
      const callCount = stat?.callCount ?? 0;
      const failureCount = stat?.failureCount ?? 0;
      entries.push({
        id: `mcp:${server.id}:${tool.name}`,
        serverId: server.id,
        serverName: server.name,
        serverEnabled: server.enabled,
        health: server.healthStatus,
        toolName: tool.name,
        title: tool.title?.trim() || tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema ?? null,
        risk,
        readOnly: annotations.readOnlyHint === true,
        destructive: annotations.destructiveHint === true,
        idempotent: annotations.idempotentHint === true,
        openWorld: annotations.openWorldHint === true,
        allowed:
          server.allowedTools.length === 0 || server.allowedTools.includes(tool.name),
        callCount,
        failureCount,
        failureRate: callCount > 0 ? failureCount / callCount : 0,
        avgDurationMs: stat?.avgDurationMs ?? null,
        p95DurationMs: stat?.p95DurationMs ?? null,
        lastCalledAt: stat?.lastCalledAt ?? null,
        lastError: stat?.lastError ?? null,
      });
    }
  }

  return entries.sort((left, right) => {
    const risk = RISK_ORDER[left.risk] - RISK_ORDER[right.risk];
    if (risk !== 0) {
      return risk;
    }
    const server = left.serverName.localeCompare(right.serverName, "zh-CN");
    if (server !== 0) {
      return server;
    }
    return left.toolName.localeCompare(right.toolName, "zh-CN");
  });
}

interface ServerRow {
  id: string;
  name: string;
  enabled: boolean;
  health_status: string;
  allowed_tools: string[] | null;
  tools_cache: unknown;
}

interface CallStatRow {
  server_id: string;
  tool_name: string;
  call_count: number;
  failure_count: number;
  avg_duration_ms: number | null;
  p95_duration_ms: number | null;
  last_called_at: Date | null;
  last_error: string | null;
}

/** 只读工具目录：L1 可见；不触发任何连接器初始化或外部请求。 */
export async function listMcpToolCatalog(
  context: UserContext,
): Promise<McpToolCatalogEntry[]> {
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "platform:settings");

    const serverRows = await client.query<ServerRow>(
      `select id, name, enabled, health_status, allowed_tools, tools_cache
         from mcp_servers
        where tenant_id = $1
        order by name`,
      [context.tenantId],
    );

    const statRows = await client.query<CallStatRow>(
      `select server_id, tool_name,
              count(*)::int as call_count,
              count(*) filter (where status <> 'ok')::int as failure_count,
              avg(duration_ms)::float as avg_duration_ms,
              percentile_cont(0.95) within group (order by duration_ms) as p95_duration_ms,
              max(created_at) as last_called_at,
              (array_agg(error order by created_at desc) filter (where error is not null))[1] as last_error
         from mcp_server_calls
        where tenant_id = $1
          and created_at >= now() - interval '30 days'
        group by server_id, tool_name`,
      [context.tenantId],
    );

    return buildToolCatalogEntries(
      serverRows.rows.map((row) => ({
        id: row.id,
        name: row.name,
        enabled: row.enabled,
        healthStatus: toHealthStatus(row.health_status),
        allowedTools: row.allowed_tools ?? [],
        tools: normalizeTools(row.tools_cache),
      })),
      statRows.rows.map((row) => ({
        serverId: row.server_id,
        toolName: row.tool_name,
        callCount: Number(row.call_count) || 0,
        failureCount: Number(row.failure_count) || 0,
        avgDurationMs:
          row.avg_duration_ms === null ? null : Number(row.avg_duration_ms),
        p95DurationMs:
          row.p95_duration_ms === null ? null : Number(row.p95_duration_ms),
        lastCalledAt: row.last_called_at ? row.last_called_at.toISOString() : null,
        lastError: row.last_error,
      })),
    );
  });
}

/**
 * 契约适配：把面向界面的目录条目投影为 ToolRef。
 * 仍沿用 listMcpToolCatalog 的 L1 限制；给 Skill / 自动化复用前需单独评审可见范围。
 */
export async function listToolCatalog(context: UserContext): Promise<ToolRef[]> {
  const entries = await listMcpToolCatalog(context);
  return entries.map((entry) => ({
    id: entry.id,
    serverId: entry.serverId,
    toolName: entry.toolName,
    title: entry.title,
    description: entry.description,
    inputSchema: entry.inputSchema,
    risk: entry.risk,
    readOnly: entry.readOnly,
    destructive: entry.destructive,
    enabled: entry.serverEnabled,
    health: entry.health,
  }));
}
