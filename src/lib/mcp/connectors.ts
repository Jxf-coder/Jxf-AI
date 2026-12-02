/**
 * M4 切片 2：外部 MCP 连接器（JXF 作为客户端）。
 *
 * 红线：
 * - 仅 L1 可管理（platform:settings）；
 * - http 连接器必须通过 SSRF 校验，重定向一律拒绝；
 * - stdio 只允许 MCP_STDIO_ALLOWED_COMMANDS 白名单内的可执行文件，且不使用 shell；
 * - 每次调用写 mcp_server_calls（既是审计，也是每分钟限流账本）。
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { auditInTx } from "@/lib/audit";
import type { UserContext } from "@/lib/db/user-context";
import { withUserContext } from "@/lib/db/user-context";
import { log } from "@/lib/logger";
import { evaluateToolPolicy } from "@/lib/mcp/policy";
import { truncateToolText } from "@/lib/mcp/result-budget";
import { assertSafeHttpUrl } from "@/lib/mcp/ssrf";
import { requireContextPermission } from "@/lib/permissions/server";

export type McpTransport = "http" | "stdio" | "sse";
export type McpDirection = "inbound" | "outbound";

/** 数据库中的 transport 是 text，统一收敛到支持的三种协议 */
export function toTransport(raw: string): McpTransport {
  return raw === "stdio" ? "stdio" : raw === "sse" ? "sse" : "http";
}

export type McpHealthStatus = "unknown" | "healthy" | "degraded" | "down";

export interface McpServerView {
  id: string;
  nodeKey: string;
  name: string;
  direction: McpDirection;
  roles: string[];
  transport: McpTransport;
  target: string;
  enabled: boolean;
  allowedTools: string[];
  timeoutMs: number;
  rateLimitPerMin: number;
  dailyQuota: number;
  toolCount: number;
  /** 已登记的环境变量名（值不在库内） */
  envNames: string[];
  /** 已登记的请求头名（值从环境变量读取） */
  headerNames: string[];
  /** 历史数据里仍存在非空 env 值；仅提示，不阻断 */
  hasLegacyEnvValues: boolean;
  lastCheckedAt: string | null;
  lastError: string | null;
  healthStatus: McpHealthStatus;
  healthCheckedAt: string | null;
  healthLatencyMs: number | null;
  healthConsecutiveFailures: number;
  healthLastError: string | null;
  createdAt: string;
}

export interface McpToolSummary {
  name: string;
  title?: string;
  description: string;
  inputSchema?: unknown;
  /** MCP 协议 annotations：readOnlyHint / destructiveHint / idempotentHint / openWorldHint */
  annotations?: Record<string, unknown>;
}

export interface McpServerCallView {
  id: string;
  serverName: string;
  toolName: string;
  status: string;
  durationMs: number | null;
  error: string | null;
  createdAt: string;
}

export interface CreateMcpServerInput {
  nodeKey?: string;
  name: string;
  direction?: McpDirection;
  roles?: string[];
  transport: McpTransport;
  url?: string;
  command?: string;
  args?: string[];
  /** 只接受环境变量名；键会落库，值一律丢弃 */
  env?: Record<string, string>;
  /** Header 名 -> 环境变量名；只落映射，不落真实值 */
  headersFrom?: Record<string, string>;
  timeoutMs?: number;
  rateLimitPerMin?: number;
  dailyQuota?: number;
  allowedTools?: string[];
}

const MAX_TIMEOUT_MS = 120_000;
const MAX_DAILY_QUOTA = 1_000_000;
const MAX_TOOLS = 100;
const MAX_TOOL_NAME = 100;

interface ServerRow {
  id: string;
  node_key: string;
  name: string;
  direction: string;
  roles: string[] | null;
  transport: string;
  url: string | null;
  command: string | null;
  args: string[] | null;
  env: Record<string, string> | null;
  headers_from: Record<string, string> | null;
  enabled: boolean;
  allowed_tools: string[];
  timeout_ms: number;
  rate_limit_per_min: number;
  daily_quota: number;
  tools_cache: unknown;
  last_checked_at: Date | null;
  last_error: string | null;
  health_status: string;
  health_checked_at: Date | null;
  health_latency_ms: number | null;
  health_consecutive_failures: number;
  health_last_error: string | null;
  created_at: Date;
}

/** SDK 会话的最小封装：listTools 与 callTool */
interface SdkSession {
  listTools: () => Promise<McpToolSummary[]>;
  callTool: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>;
}

/** 调用外部工具所需的运行时配置（不依赖数据库会话） */
export interface ConnectorCallConfig {
  transport: McpTransport;
  url: string | null;
  command: string | null;
  args: string[];
  env: Record<string, string>;
  /** 已从环境变量解析出的请求头；stdio 连接器为空 */
  headers: Record<string, string>;
  timeoutMs: number;
}

function toIso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function toHealthStatus(raw: string): McpHealthStatus {
  return raw === "healthy" || raw === "degraded" || raw === "down" ? raw : "unknown";
}

function toView(row: ServerRow): McpServerView {
  const transport = toTransport(row.transport);
  const env = row.env ?? {};
  const headersFrom = row.headers_from ?? {};
  return {
    id: row.id,
    nodeKey: row.node_key,
    name: row.name,
    direction: row.direction === "outbound" ? "outbound" : "inbound",
    roles: row.roles ?? [],
    transport,
    target: (transport === "stdio" ? row.command : row.url) ?? "",
    enabled: row.enabled,
    allowedTools: row.allowed_tools ?? [],
    timeoutMs: row.timeout_ms,
    rateLimitPerMin: row.rate_limit_per_min,
    dailyQuota: row.daily_quota,
    toolCount: Array.isArray(row.tools_cache) ? row.tools_cache.length : 0,
    envNames: Object.keys(env).slice(0, 20),
    headerNames: Object.keys(headersFrom).slice(0, 20),
    hasLegacyEnvValues: Object.values(env).some(
      (value) => typeof value === "string" && value.trim().length > 0,
    ),
    lastCheckedAt: toIso(row.last_checked_at),
    lastError: row.last_error,
    healthStatus: toHealthStatus(row.health_status),
    healthCheckedAt: toIso(row.health_checked_at),
    healthLatencyMs: row.health_latency_ms,
    healthConsecutiveFailures: row.health_consecutive_failures,
    healthLastError: row.health_last_error,
    createdAt: row.created_at.toISOString(),
  };
}

const SERVER_COLUMNS = `id, node_key, name, direction, roles, transport, url, command, args, env, headers_from, enabled, allowed_tools,
       timeout_ms, rate_limit_per_min, daily_quota, tools_cache,
       last_checked_at, last_error, health_status, health_checked_at, health_latency_ms,
       health_consecutive_failures, health_last_error, created_at`;

async function requireSettings(context: UserContext): Promise<void> {
  await withUserContext(context, (client) =>
    requireContextPermission(client, context, "platform:settings"),
  );
}

export async function listMcpServers(context: UserContext): Promise<McpServerView[]> {
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "platform:settings");
    const { rows } = await client.query<ServerRow>(
      `select ${SERVER_COLUMNS}
         from mcp_servers
        where tenant_id = $1
        order by created_at desc
        limit 50`,
      [context.tenantId],
    );
    return rows.map(toView);
  });
}

export async function listMcpServerCalls(
  context: UserContext,
  limit = 20,
): Promise<McpServerCallView[]> {
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 100);
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "platform:settings");
    const { rows } = await client.query<{
      id: string;
      server_name: string | null;
      tool_name: string;
      status: string;
      duration_ms: number | null;
      error: string | null;
      created_at: Date;
    }>(
      `select c.id, s.name as server_name, c.tool_name, c.status, c.duration_ms, c.error, c.created_at
         from mcp_server_calls c
         left join mcp_servers s on s.id = c.server_id
        where c.tenant_id = $1
        order by c.created_at desc
        limit $2`,
      [context.tenantId, safeLimit],
    );
    return rows.map((row) => ({
      id: row.id,
      serverName: row.server_name ?? "已移除",
      toolName: row.tool_name,
      status: row.status,
      durationMs: row.duration_ms,
      error: row.error,
      createdAt: row.created_at.toISOString(),
    }));
  });
}

/** stdio 可执行文件白名单：MCP_STDIO_ALLOWED_COMMANDS（逗号分隔，绝对路径优先） */
export function stdioAllowedCommands(): string[] {
  return (process.env.MCP_STDIO_ALLOWED_COMMANDS ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

const ENV_NAME_PATTERN = /^[A-Z_][A-Z0-9_]{0,63}$/;
const HEADER_NAME_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
const FORBIDDEN_HEADERS = new Set([
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
]);

/**
 * 环境变量只保留合法名称，值一律置空；真实值从进程环境读取。
 */
export function sanitizeEnvNames(
  raw: Record<string, string> | null | undefined,
): Record<string, string> {
  return Object.fromEntries(
    Object.keys(raw ?? {})
      .filter((key) => ENV_NAME_PATTERN.test(key))
      .slice(0, 20)
      .map((key) => [key, ""]),
  );
}

/**
 * 只保留合法的「Header 名 -> 环境变量名」映射。
 * 真实值永远不落库；解析发生在调用时（resolveHeadersFrom）。
 */
export function sanitizeHeadersFrom(
  raw: Record<string, string> | null | undefined,
): Record<string, string> {
  const result: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [rawHeader, rawEnv] of Object.entries(raw ?? {})) {
    const header = rawHeader.trim();
    const envName = String(rawEnv ?? "").trim();
    const lower = header.toLowerCase();
    if (!HEADER_NAME_PATTERN.test(header) || FORBIDDEN_HEADERS.has(lower)) {
      continue;
    }
    if (!ENV_NAME_PATTERN.test(envName) || seen.has(lower)) {
      continue;
    }
    seen.add(lower);
    result[header] = envName;
    if (Object.keys(result).length >= 20) {
      break;
    }
  }
  return result;
}

/** 调用时从进程环境解析请求头；缺失的环境变量直接跳过，不写空值。 */
export function resolveHeadersFrom(
  raw: Record<string, string> | null | undefined,
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [header, envName] of Object.entries(raw ?? {})) {
    if (!HEADER_NAME_PATTERN.test(header) || !ENV_NAME_PATTERN.test(envName)) {
      continue;
    }
    const value = process.env[envName]?.trim();
    if (value) {
      headers[header] = value;
    }
  }
  return headers;
}

export async function createMcpServer(
  context: UserContext,
  input: CreateMcpServerInput,
): Promise<{ id: string }> {
  await requireSettings(context);

  const name = input.name.trim();
  if (name.length === 0 || name.length > 60) {
    throw new Error("连接器名称不能为空且不超过 60 字");
  }
  const direction: McpDirection = input.direction === "outbound" ? "outbound" : "inbound";
  const nodeKey = (input.nodeKey ?? name)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(nodeKey)) {
    throw new Error("标识只能使用小写字母、数字与连字符（2–64 位）");
  }
  const roles = (input.roles ?? [])
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && item.length <= 40)
    .slice(0, 20);
  if (input.transport !== "http" && input.transport !== "stdio" && input.transport !== "sse") {
    throw new Error("不支持的传输方式");
  }
  const timeoutMs = Math.min(Math.max(Math.trunc(input.timeoutMs ?? 20_000), 1_000), MAX_TIMEOUT_MS);
  const rateLimitPerMin = Math.min(Math.max(Math.trunc(input.rateLimitPerMin ?? 60), 1), 600);
  // 0 = 不设每日上限
  const dailyQuota = Math.min(Math.max(Math.trunc(input.dailyQuota ?? 0), 0), MAX_DAILY_QUOTA);
  const allowedTools = (input.allowedTools ?? [])
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && item.length <= MAX_TOOL_NAME)
    .slice(0, MAX_TOOLS);

  let url: string | null = null;
  let command: string | null = null;
  let args: string[] = [];

  // 环境变量只登记「名称」，真实值由运行容器的 process.env 提供（密钥不落库）
  const env = sanitizeEnvNames(input.env);
  const headersFrom = sanitizeHeadersFrom(input.headersFrom);
  const discardedEnvValues = Object.values(input.env ?? {}).some(
    (value) => typeof value === "string" && value.trim().length > 0,
  );
  if (discardedEnvValues) {
    log("warn", "mcp_env_values_discarded", {
      name,
      keys: Object.keys(input.env ?? {}).slice(0, 20),
    });
  }

  const rawArgs = (input.args ?? [])
    .map((item) => String(item).trim())
    .filter((item) => item.length > 0 && item.length <= 500)
    .slice(0, 20);

  if (input.transport === "stdio") {
    const allowed = stdioAllowedCommands();
    command = (input.command ?? "").trim();
    if (!command) {
      throw new Error("stdio 连接器必须填写可执行文件路径");
    }
    if (!allowed.includes(command)) {
      throw new Error(
        allowed.length === 0
          ? "stdio 连接器已禁用：请先在 MCP_STDIO_ALLOWED_COMMANDS 中配置允许的命令"
          : `命令不在白名单内：${command}`,
      );
    }
    args = rawArgs;
  } else {
    // 表单只保留 7 个基础字段：http / sse 的端点写在 args 的第一个参数
    const endpoint = (input.url ?? rawArgs[0] ?? "").trim();
    const parsed = await assertSafeHttpUrl(endpoint);
    url = parsed.toString();
    args = rawArgs;
  }

  return withUserContext(context, async (client) => {
    const inserted = await client.query<{ id: string }>(
      `insert into mcp_servers
         (tenant_id, node_key, name, direction, roles, transport, url, command, args, env, headers_from,
          timeout_ms, rate_limit_per_min, daily_quota, allowed_tools, created_by)
       values ($1, $2, $3, $4, $5::text[], $6, $7, $8, $9::jsonb, $10::jsonb, $11::jsonb,
               $12, $13, $14, $15::text[], $16)
       returning id`,
      [
        context.tenantId,
        nodeKey,
        name,
        direction,
        roles,
        input.transport,
        url,
        command,
        JSON.stringify(args),
        JSON.stringify(env),
        JSON.stringify(headersFrom),
        timeoutMs,
        rateLimitPerMin,
        dailyQuota,
        allowedTools,
        context.userId,
      ],
    );
    const id = inserted.rows[0].id;
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "mcp.server_created",
      targetType: "mcp_server",
      targetId: id,
      payload: {
        name,
        node_key: nodeKey,
        direction,
        roles,
        transport: input.transport,
        url,
        command,
        env_names: Object.keys(env),
        headers: Object.keys(headersFrom),
        discarded_env_values: discardedEnvValues,
        allowed_tools: allowedTools,
        rate_limit_per_min: rateLimitPerMin,
        daily_quota: dailyQuota,
      },
    });
    return { id };
  });
}

export async function setMcpServerEnabled(
  context: UserContext,
  serverId: string,
  enabled: boolean,
): Promise<void> {
  await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "platform:settings");
    const updated = await client.query(
      `update mcp_servers set enabled = $3, updated_at = now()
        where id = $1 and tenant_id = $2`,
      [serverId, context.tenantId, enabled],
    );
    if (updated.rowCount === 0) {
      throw new Error("连接器不存在或无权操作");
    }
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: enabled ? "mcp.server_enabled" : "mcp.server_disabled",
      targetType: "mcp_server",
      targetId: serverId,
    });
  });
}

async function loadServer(context: UserContext, serverId: string): Promise<ServerRow> {
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "platform:settings");
    const { rows } = await client.query<ServerRow>(
      `select ${SERVER_COLUMNS}
         from mcp_servers
        where id = $1 and tenant_id = $2`,
      [serverId, context.tenantId],
    );
    if (!rows[0]) {
      throw new Error("连接器不存在或无权操作");
    }
    return rows[0];
  });
}

/** 建连超时：SDK 的 request timeout 不覆盖 TCP/TLS 建连，单独兜底 */
function withConnectTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`连接器连接超时（${timeoutMs}ms）`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  });
}

function textOfContent(content: unknown): string {
  if (!Array.isArray(content)) {
    return JSON.stringify(content ?? null);
  }
  const parts = content.flatMap((item) => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const record = item as { type?: string; text?: string };
    if (record.type === "text" && typeof record.text === "string") {
      return [record.text];
    }
    return [`[${record.type ?? "content"}]`];
  });
  return parts.join("\n") || JSON.stringify(content);
}

/** 用官方 SDK 建连，执行回调后关闭；HTTP / SSE / stdio 走同一入口 */
async function withSdkClient<T>(
  config: ConnectorCallConfig,
  fn: (session: SdkSession) => Promise<T>,
): Promise<T> {
  const client = new Client({ name: "jxf-ai", version: "0.1.0" }, { capabilities: {} });
  const transport =
    config.transport === "stdio"
      ? createStdioTransport(config)
      : config.transport === "sse"
        ? new SSEClientTransport(new URL(await assertSafeHttpUrl(config.url ?? "")), {
            requestInit: { redirect: "manual", headers: config.headers },
          })
        : new StreamableHTTPClientTransport(new URL(await assertSafeHttpUrl(config.url ?? "")), {
            requestInit: { redirect: "manual", headers: config.headers },
          });

  try {
    await withConnectTimeout(
      client.connect(transport, { timeout: config.timeoutMs }),
      config.timeoutMs,
    );
    return await fn({
      listTools: async () => {
        const result = await client.listTools({}, { timeout: config.timeoutMs });
        return normalizeTools(result.tools);
      },
      callTool: async (name, args) => {
        const result = await client.callTool({ name, arguments: args }, undefined, {
          timeout: config.timeoutMs,
        });
        return {
          text: textOfContent((result as { content?: unknown }).content),
          isError: (result as { isError?: boolean }).isError === true,
        };
      },
    });
  } finally {
    await client.close().catch(() => undefined);
  }
}

function createStdioTransport(config: ConnectorCallConfig): StdioClientTransport {
  const command = config.command ?? "";
  if (!stdioAllowedCommands().includes(command)) {
    throw new Error("stdio 命令不在白名单内");
  }
  const baseEnv = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
  // 表单登记的只是变量名；值为空时沿用容器 process.env，避免把真实密钥写进数据库
  const overrides = Object.fromEntries(
    Object.entries(config.env).filter(([, value]) => value.length > 0),
  );
  return new StdioClientTransport({
    command,
    args: config.args,
    env: { ...baseEnv, ...overrides },
    stderr: "pipe",
  });
}

/**
 * 直接执行一次工具调用（不做权限与限流判定，由调用方负责）。
 * worker 运行时与 M4 管理端共用这条链路，避免两套协议实现。
 */
export interface ConnectorToolResult {
  /** 已按结果预算截断的文本 */
  text: string;
  isError: boolean;
  truncated: boolean;
  originalChars: number;
  omittedChars: number;
}

export async function executeConnectorTool(
  config: ConnectorCallConfig,
  toolName: string,
  args: Record<string, unknown>,
): Promise<ConnectorToolResult> {
  const result = await withSdkClient(config, (session) => session.callTool(toolName, args));
  const budget = truncateToolText(result.text);
  if (budget.truncated) {
    log("warn", "mcp_tool_result_truncated", {
      tool: toolName,
      transport: config.transport,
      original_chars: budget.originalChars,
      omitted_chars: budget.omittedChars,
    });
  }
  return {
    text: budget.text,
    isError: result.isError,
    truncated: budget.truncated,
    originalChars: budget.originalChars,
    omittedChars: budget.omittedChars,
  };
}

function normalizeAnnotations(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const source = raw as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const key of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint", "title"]) {
    const value = source[key];
    if (typeof value === "boolean" || typeof value === "string") {
      result[key] = value;
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

export function normalizeTools(raw: unknown): McpToolSummary[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .flatMap((item) => {
      if (!item || typeof item !== "object") {
        return [];
      }
      const record = item as Record<string, unknown>;
      const name = typeof record.name === "string" ? record.name.slice(0, MAX_TOOL_NAME) : "";
      if (!name) {
        return [];
      }
      const annotations = normalizeAnnotations(record.annotations);
      const title =
        typeof record.title === "string"
          ? record.title.slice(0, 120)
          : typeof annotations?.title === "string"
            ? String(annotations.title).slice(0, 120)
            : undefined;
      return [
        {
          name,
          title,
          description: typeof record.description === "string" ? record.description.slice(0, 500) : "",
          inputSchema: record.inputSchema ?? null,
          annotations,
        },
      ];
    })
    .slice(0, MAX_TOOLS);
}

/** 建连并 listTools：管理端「探测工具」与心跳体检共用同一条链路 */
export async function probeConnectorTools(config: ConnectorCallConfig): Promise<McpToolSummary[]> {
  return withSdkClient(config, (session) => session.listTools());
}

/** 探测工具列表并缓存；失败写 last_error */
export async function refreshMcpServerTools(
  context: UserContext,
  serverId: string,
): Promise<McpToolSummary[]> {
  const server = await loadServer(context, serverId);
  if (!server.enabled) {
    throw new Error("连接器已停用，请先启用");
  }

  try {
    const startedAt = Date.now();
    const tools = await probeConnectorTools({
      transport: toTransport(server.transport),
      url: server.url,
      command: server.command,
      args: server.args ?? [],
      env: server.env ?? {},
      headers: resolveHeadersFrom(server.headers_from),
      timeoutMs: server.timeout_ms,
    });
    const latencyMs = Date.now() - startedAt;

    await withUserContext(context, async (client) => {
      await client.query(
        `update mcp_servers
            set tools_cache = $2::jsonb, last_checked_at = now(), last_error = null,
                health_status = 'healthy', health_checked_at = now(),
                health_latency_ms = $3, health_consecutive_failures = 0,
                health_last_error = null, updated_at = now()
          where id = $1`,
        [server.id, JSON.stringify(tools), latencyMs],
      );
      await auditInTx(client, context, {
        actorUserId: context.userId,
        action: "mcp.server_tools_refreshed",
        targetType: "mcp_server",
        targetId: server.id,
        payload: { tool_count: tools.length, latency_ms: latencyMs },
      });
    });

    return tools;
  } catch (error) {
    const message = error instanceof Error ? error.message : "探测失败";
    await withUserContext(context, (client) =>
      client.query(`update mcp_servers set last_error = $2, updated_at = now() where id = $1`, [
        server.id,
        message.slice(0, 500),
      ]),
    ).catch(() => undefined);
    throw error;
  }
}

/** 已有连接器可用的工具选项，供 AI 员工勾选（value 形如 mcp:<serverId>:<toolName>） */
export interface McpToolOptionView {
  value: string;
  serverId: string;
  serverName: string;
  toolName: string;
  description: string;
}

export async function listMcpToolOptions(context: UserContext): Promise<McpToolOptionView[]> {
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "platform:settings");
    const { rows } = await client.query<{ id: string; name: string; tools_cache: unknown }>(
      `select id, name, tools_cache from mcp_servers
        where tenant_id = $1 and enabled
        order by created_at desc
        limit 20`,
      [context.tenantId],
    );
    return rows.flatMap((row) =>
      normalizeTools(row.tools_cache).map((tool) => ({
        value: `mcp:${row.id}:${tool.name}`,
        serverId: row.id,
        serverName: row.name,
        toolName: tool.name,
        description: tool.description,
      })),
    );
  });
}

/** 读取缓存的工具列表（不发起网络调用） */
export async function getMcpServerTools(
  context: UserContext,
  serverId: string,
): Promise<McpToolSummary[]> {
  const server = await loadServer(context, serverId);
  return normalizeTools(server.tools_cache);
}

async function recordCall(
  context: UserContext,
  server: ServerRow,
  toolName: string,
  status: "ok" | "error" | "denied" | "timeout",
  durationMs: number | null,
  error: string | null,
): Promise<void> {
  await withUserContext(context, async (client) => {
    await client.query(
      `insert into mcp_server_calls (tenant_id, server_id, tool_name, status, duration_ms, error)
       values ($1, $2, $3, $4, $5, $6)`,
      [context.tenantId, server.id, toolName, status, durationMs, error?.slice(0, 500) ?? null],
    );
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: status === "denied" ? "mcp.server_denied" : "mcp.server_called",
      targetType: "mcp_server",
      targetId: server.id,
      payload: { tool: toolName, status, duration_ms: durationMs, error: error?.slice(0, 200) ?? null },
    });
  }).catch(() => undefined);
}

const POLICY_DENIAL_MESSAGES: Record<string, string> = {
  connector_disabled: "连接器已停用，请先启用",
  connector_down: "连接器已熔断，请先执行体检确认恢复",
  tool_not_in_allowlist: "该工具不在连接器白名单内",
  invalid_tool_name: "工具名不合法",
};

function policyDenialMessage(reason: string | undefined): string {
  return (reason ? POLICY_DENIAL_MESSAGES[reason] : undefined) ?? "该工具当前不可调用";
}

/** 调用外部连接器工具（管理端测试调用；后续运行时复用同一入口） */
export async function callMcpServerTool(
  context: UserContext,
  serverId: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<{ text: string }> {
  const server = await loadServer(context, serverId);
  const policy = evaluateToolPolicy({
    toolName,
    enabled: server.enabled,
    health: toHealthStatus(server.health_status),
    allowedTools: server.allowed_tools,
  });
  if (policy.decision !== "allow") {
    const message = policyDenialMessage(policy.reason);
    if (policy.reason === "tool_not_in_allowlist" || policy.reason === "connector_down") {
      await recordCall(context, server, toolName, "denied", null, message);
    }
    throw new Error(message);
  }

  const usage = await withUserContext(context, async (client) => {
    const { rows } = await client.query<{ minute_count: number; day_count: number }>(
      `select
         (select count(*) from mcp_server_calls
           where server_id = $1 and created_at > now() - interval '1 minute')::int as minute_count,
         (select count(*) from mcp_server_calls
           where server_id = $1 and created_at >= date_trunc('day', now()))::int as day_count`,
      [server.id],
    );
    return rows[0] ?? { minute_count: 0, day_count: 0 };
  });
  if (Number(usage.minute_count) >= server.rate_limit_per_min) {
    await recordCall(context, server, toolName, "denied", null, "超出每分钟调用上限");
    throw new Error(`超出每分钟调用上限（${server.rate_limit_per_min} 次）`);
  }
  if (server.daily_quota > 0 && Number(usage.day_count) >= server.daily_quota) {
    await recordCall(context, server, toolName, "denied", null, "超出每日调用配额");
    throw new Error(`超出每日调用配额（${server.daily_quota} 次）`);
  }

  const startedAt = Date.now();
  let recorded = false;
  try {
    const result = await executeConnectorTool(
      {
        transport: toTransport(server.transport),
        url: server.url,
        command: server.command,
        args: server.args ?? [],
        env: server.env ?? {},
        headers: resolveHeadersFrom(server.headers_from),
        timeoutMs: server.timeout_ms,
      },
      toolName,
      args,
    );

    if (result.isError) {
      await recordCall(context, server, toolName, "error", Date.now() - startedAt, result.text || "连接器返回错误");
      recorded = true;
      throw new Error(result.text || "连接器返回错误");
    }

    await recordCall(context, server, toolName, "ok", Date.now() - startedAt, null);
    recorded = true;
    return { text: result.text };
  } catch (error) {
    if (!recorded) {
      const message = error instanceof Error ? error.message : "调用失败";
      const timeout = /timeout|aborted|超时/i.test(message);
      await recordCall(
        context,
        server,
        toolName,
        timeout ? "timeout" : "error",
        Date.now() - startedAt,
        message,
      );
    }
    throw error;
  }
}
