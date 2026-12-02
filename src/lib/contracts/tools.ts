/**
 * MCP 对外工具契约（供 Skill / 自动化只读消费）。
 *
 * 边界：
 * - 本文件只放类型与函数签名，不含实现，避免消费者反向依赖 mcp 内部模块；
 * - 实现分别在 src/lib/mcp/catalog.ts（listToolCatalog）与 src/lib/mcp/policy.ts（decideToolCall）；
 * - require_approval 为出站审批预留，首版执行路径只会返回 allow / deny。
 */
import type { UserContext } from "@/lib/db/user-context";

export type ToolRisk = "read" | "write" | "destructive";
export type ToolHealth = "healthy" | "degraded" | "down" | "unknown";

export interface ToolRef {
  /** mcp:<serverId>:<toolName> */
  id: string;
  serverId: string;
  toolName: string;
  title: string;
  description: string;
  inputSchema: unknown;
  risk: ToolRisk;
  readOnly: boolean;
  destructive: boolean;
  /** 连接器启用且工具在 allowed_tools 内（空白名单 = 全部放行） */
  enabled: boolean;
  health: ToolHealth;
}

export type ToolDecision = "allow" | "deny" | "require_approval";

export interface ToolPolicy {
  decision: ToolDecision;
  /** 机器可读的拒绝原因；allow 时为空 */
  reason?: string;
}

export type ListToolCatalog = (context: UserContext) => Promise<ToolRef[]>;
export type DecideToolCall = (context: UserContext, toolRef: string) => Promise<ToolPolicy>;
