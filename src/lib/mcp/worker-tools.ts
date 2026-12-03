/**
 * M4 切片 3：worker 侧的工具计划与执行。
 *
 * 边界：
 * - worker 只读 mcp_servers 快照（由 worker RLS 放行），不碰业务表；
 * - 员工 allowedTools 里的条目形如 mcp:<serverId>:<toolName>，模型看到的是单段别名；
 * - 内置知识检索工具由受理快照的作用域驱动，只在受限连接 + GUC 下只读访问知识表；
 * - 每次调用写 tool_calls（运行审计）；外部连接器另写 mcp_server_calls（账本 + 限流）。
 */

import type { Pool } from "pg";

import type { ToolDefinition } from "@/lib/ai/openai";
import {
  BUILTIN_KNOWLEDGE_ALIASES,
  BUILTIN_KNOWLEDGE_TOOL_NAMES,
  builtinKnowledgeDefinitions,
  runBuiltinKnowledgeTool,
  type WorkerKnowledgeScope,
} from "@/lib/mcp/builtin-knowledge-tools";
import { executeConnectorTool, resolveHeadersFrom, toTransport, type ConnectorCallConfig } from "@/lib/mcp/connectors";
import { riskFromAnnotations } from "@/lib/mcp/risk";
import { errorMessage, log } from "@/lib/logger";

export interface PlannedTool {
  alias: string;
  serverId: string;
  serverName: string;
  toolName: string;
  config: ConnectorCallConfig;
  rateLimitPerMin: number;
  /** 0 = 不设每日上限 */
  dailyQuota: number;
  /** 破坏性工具：调用前必须有 L1 的出站授权 */
  destructive: boolean;
}

/** 内置工具：只记录工具名，执行时由 worker 用受限连接完成 */
export interface PlannedBuiltinTool {
  alias: string;
  name: string;
}

export interface WorkerToolPlan {
  definitions: ToolDefinition[];
  tools: Map<string, PlannedTool>;
  builtin: Map<string, PlannedBuiltinTool>;
}

interface ServerRuntimeRow {
  id: string;
  name: string;
  transport: string;
  url: string | null;
  command: string | null;
  args: string[] | null;
  env: Record<string, string> | null;
  headers_from: Record<string, string> | null;
  timeout_ms: number;
  rate_limit_per_min: number;
  daily_quota: number;
  tools_cache: unknown;
}

interface CachedTool {
  name: string;
  description: string;
  inputSchema: unknown;
  annotations: Record<string, unknown> | null;
}

/** 工具别名必须满足 OpenAI function name 规则：字母数字下划线，单段 */
export function toolAlias(serverId: string, toolName: string): string {
  const server = serverId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8);
  const tool = toolName.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
  return `mcp_${server}_${tool}`;
}

export function parseToolRef(value: string): { serverId: string; toolName: string } | null {
  if (!value.startsWith("mcp:")) {
    return null;
  }
  const rest = value.slice(4);
  const index = rest.indexOf(":");
  if (index <= 0 || index === rest.length - 1) {
    return null;
  }
  return { serverId: rest.slice(0, index), toolName: rest.slice(index + 1) };
}

function cachedTools(raw: unknown): CachedTool[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.flatMap((item) => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const record = item as Record<string, unknown>;
    const name = typeof record.name === "string" ? record.name : "";
    if (!name) {
      return [];
    }
    return [
      {
        name,
        description: typeof record.description === "string" ? record.description : "",
        inputSchema: record.inputSchema ?? null,
        annotations:
          record.annotations && typeof record.annotations === "object" && !Array.isArray(record.annotations)
            ? (record.annotations as Record<string, unknown>)
            : null,
      },
    ];
  });
}

export async function loadWorkerToolPlan(
  pool: Pool,
  tenantId: string,
  allowedTools: string[],
  options: { knowledgeScope?: WorkerKnowledgeScope | null } = {},
): Promise<WorkerToolPlan> {
  const plan: WorkerToolPlan = { definitions: [], tools: new Map(), builtin: new Map() };

  // 内置知识检索：只读工具，作用域来自受理快照；不依赖 mcp_servers 配置
  if (options.knowledgeScope) {
    for (const definition of builtinKnowledgeDefinitions()) {
      const alias = definition.function.name;
      const name = BUILTIN_KNOWLEDGE_TOOL_NAMES.find(
        (item) => BUILTIN_KNOWLEDGE_ALIASES[item] === alias,
      );
      if (!name) {
        continue;
      }
      plan.builtin.set(alias, { alias, name });
      plan.definitions.push(definition);
    }
  }

  const refs = allowedTools.map(parseToolRef).filter((item): item is NonNullable<typeof item> => item !== null);
  if (refs.length === 0) {
    return plan;
  }

  const serverIds = Array.from(new Set(refs.map((ref) => ref.serverId)));
  const { rows } = await pool.query<ServerRuntimeRow>(
    `select id, name, transport, url, command, args, env, headers_from, timeout_ms, rate_limit_per_min,
            daily_quota, tools_cache
       from mcp_servers
      where tenant_id = $1 and enabled and health_status <> 'down'
        and id = any($2::uuid[])`,
    [tenantId, serverIds],
  );
  if (rows.length === 0) {
    return plan;
  }

  const byId = new Map(rows.map((row) => [row.id, row]));
  const tools = plan.tools;
  const definitions = plan.definitions;

  for (const ref of refs) {
    const server = byId.get(ref.serverId);
    if (!server) {
      continue;
    }
    const tool = cachedTools(server.tools_cache).find((item) => item.name === ref.toolName);
    if (!tool) {
      continue;
    }
    const alias = toolAlias(server.id, tool.name);
    if (tools.has(alias)) {
      continue;
    }
    tools.set(alias, {
      alias,
      serverId: server.id,
      serverName: server.name,
      toolName: tool.name,
      rateLimitPerMin: server.rate_limit_per_min,
      dailyQuota: server.daily_quota,
      destructive: riskFromAnnotations(tool.annotations) === "destructive",
      config: {
        transport: toTransport(server.transport),
        url: server.url,
        command: server.command,
        args: server.args ?? [],
        env: server.env ?? {},
        headers: resolveHeadersFrom(server.headers_from),
        timeoutMs: server.timeout_ms,
      },
    });
    definitions.push({
      type: "function",
      function: {
        name: alias,
        description: `${server.name}：${tool.description || tool.name}`,
        parameters:
          tool.inputSchema && typeof tool.inputSchema === "object"
            ? (tool.inputSchema as Record<string, unknown>)
            : { type: "object", properties: {} },
      },
    });
    if (tools.size >= 20) {
      break;
    }
  }

  return plan;
}

function redactArgs(args: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args).slice(0, 20)) {
    result[key] = /token|key|secret|password|authorization/i.test(key) ? "***" : value;
  }
  return result;
}

export interface ToolExecutionMeta {
  tenantId: string;
  departmentId: string;
  runId: string;
  stepId: string | null;
  /** 发起本次运行的员工与用户；破坏性工具授权按员工维度判定 */
  employeeId: string | null;
  principalId: string | null;
  /** 内置知识工具（只读）的作用域快照；缺失时拒绝执行 */
  knowledgeScope?: WorkerKnowledgeScope | null;
}

function recordToolCall(
  pool: Pool,
  meta: ToolExecutionMeta,
  toolName: string,
  args: Record<string, unknown>,
  status: string,
  text: string,
  durationMs: number,
  error: string | null,
): Promise<void> {
  return pool
    .query(
      `insert into tool_calls
         (run_id, step_id, department_id, tool_name, args_redacted, status,
          result_chars, result_preview, duration_ms, error)
       values ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10)`,
      [
        meta.runId,
        meta.stepId,
        meta.departmentId,
        toolName,
        JSON.stringify(redactArgs(args)),
        status,
        text.length,
        text.slice(0, 500),
        durationMs,
        error?.slice(0, 500) ?? null,
      ],
    )
    .then(
      () => undefined,
      (caught) => {
        log("warn", "tool_call_record_failed", { error: errorMessage(caught) });
      },
    );
}

/**
 * 破坏性工具的出站授权闸门。
 *
 * - 已有 approved 授权 -> 放行；
 * - 否则落一条待审批单（同一员工同一工具只保留一条 pending），本次调用阻塞；
 * - 不保存调用参数，授权是「员工 + 连接器 + 工具」维度的长期许可，避免密钥落库。
 */
export async function ensureOutboundApproval(
  pool: Pool,
  tool: PlannedTool,
  meta: ToolExecutionMeta,
): Promise<string | null> {
  if (!tool.destructive) {
    return null;
  }
  if (!meta.employeeId) {
    return "该工具属于破坏性操作，缺少员工上下文，已拒绝执行";
  }

  const approved = await pool.query<{ id: string }>(
    `select id from mcp_outbound_approvals
      where tenant_id = $1 and employee_id = $2 and server_id = $3 and tool_name = $4
        and status = 'approved'
      limit 1`,
    [meta.tenantId, meta.employeeId, tool.serverId, tool.toolName],
  );
  if ((approved.rowCount ?? 0) > 0) {
    return null;
  }

  try {
    const inserted = await pool.query<{ id: string }>(
      `insert into mcp_outbound_approvals
         (tenant_id, department_id, employee_id, server_id, tool_name, requested_by)
       select $1, $2, $3, $4, $5, $6
        where not exists (
          select 1 from mcp_outbound_approvals
           where tenant_id = $1 and employee_id = $3 and server_id = $4 and tool_name = $5
             and status = 'pending'
        )
       returning id`,
      [meta.tenantId, meta.departmentId, meta.employeeId, tool.serverId, tool.toolName, meta.principalId],
    );
    const id = inserted.rows[0]?.id;
    return id
      ? `该工具属于破坏性操作，已提交人工授权（单号 ${id}），本次未执行；授权通过后重试即可。`
      : "该工具属于破坏性操作，授权申请已存在，等待人工处理；本次未执行。";
  } catch (error) {
    log("warn", "mcp_outbound_approval_request_failed", {
      run_id: meta.runId,
      tool: tool.toolName,
      error: errorMessage(error),
    });
    return "该工具属于破坏性操作，授权申请提交失败，本次未执行。";
  }
}

/** 执行一次模型请求的工具调用，返回给模型看的文本 */
export async function executePlannedTool(
  pool: Pool,
  plan: WorkerToolPlan,
  alias: string,
  rawArguments: string,
  meta: ToolExecutionMeta,
): Promise<string> {
  const builtin = plan.builtin.get(alias) ?? null;
  const tool = plan.tools.get(alias) ?? null;
  if (!builtin && !tool) {
    return `工具不可用：${alias}`;
  }

  let args: Record<string, unknown> = {};
  if (rawArguments.trim()) {
    try {
      const parsed = JSON.parse(rawArguments);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        args = parsed as Record<string, unknown>;
      }
    } catch {
      return "工具参数不是合法 JSON，请修正后重试";
    }
  }

  const startedAt = Date.now();
  let status: "ok" | "error" | "timeout" | "denied" = "ok";
  let error: string | null = null;
  let text = "";

  // 内置只读工具：使用受理快照的作用域 + 受限连接，不经过外部 MCP 连接器
  if (builtin) {
    try {
      if (!meta.knowledgeScope) {
        status = "denied";
        error = "缺少知识检索作用域";
        return "工具不可用：缺少知识检索作用域";
      }
      text = await runBuiltinKnowledgeTool(pool, builtin.name, args, meta.knowledgeScope);
      return text;
    } catch (caught) {
      const message = errorMessage(caught);
      status = /timeout|aborted|超时/i.test(message) ? "timeout" : "error";
      error = message;
      return `工具调用失败：${message}`;
    } finally {
      await recordToolCall(pool, meta, builtin.name, args, status, text, Date.now() - startedAt, error);
    }
  }

  if (!tool) {
    return `工具不可用：${alias}`;
  }

  const blocked = await ensureOutboundApproval(pool, tool, meta);
  if (blocked) {
    status = "denied";
    error = "pending_outbound_approval";
    await recordToolCall(pool, meta, tool.toolName, args, status, text, Date.now() - startedAt, error);
    return blocked;
  }

  try {
    const { rows } = await pool.query<{ minute_count: number; day_count: number }>(
      `select
         (select count(*) from mcp_server_calls
           where server_id = $1 and created_at > now() - interval '1 minute')::int as minute_count,
         (select count(*) from mcp_server_calls
           where server_id = $1 and created_at >= date_trunc('day', now()))::int as day_count`,
      [tool.serverId],
    );
    const usage = rows[0] ?? { minute_count: 0, day_count: 0 };
    if (Number(usage.minute_count) >= tool.rateLimitPerMin) {
      status = "denied";
      error = "超出每分钟调用上限";
      return error;
    }
    if (tool.dailyQuota > 0 && Number(usage.day_count) >= tool.dailyQuota) {
      status = "denied";
      error = `超出每日调用配额（${tool.dailyQuota} 次）`;
      return error;
    }

    const result = await executeConnectorTool(tool.config, tool.toolName, args);
    text = result.text;
    if (result.isError) {
      status = "error";
      error = result.text.slice(0, 300);
    }
    return result.isError ? `工具返回错误：${result.text}` : result.text;
  } catch (caught) {
    const message = errorMessage(caught);
    status = /timeout|aborted|超时/i.test(message) ? "timeout" : "error";
    error = message;
    return `工具调用失败：${message}`;
  } finally {
    const durationMs = Date.now() - startedAt;
    await recordToolCall(pool, meta, tool.toolName, args, status, text, durationMs, error);
    await pool
      .query(
        `insert into mcp_server_calls (tenant_id, server_id, tool_name, status, duration_ms, error)
         values ($1, $2, $3, $4, $5, $6)`,
        [meta.tenantId, tool.serverId, tool.toolName, status, durationMs, error?.slice(0, 500) ?? null],
      )
      .catch((caught) => {
        log("warn", "mcp_server_call_record_failed", { error: errorMessage(caught) });
      });
  }
}
