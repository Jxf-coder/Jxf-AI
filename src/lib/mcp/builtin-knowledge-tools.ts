/**
 * worker 运行时内置知识检索工具（不经过外部 MCP 连接器）。
 *
 * 边界：
 * - 只读：仅调用 app.hybrid_search_cards（内建 confirmed 过滤），不写任何业务表；
 * - 作用域来自受理时快照（runs.input.knowledgeScope），执行前写入事务级 GUC，
 *   RLS 按「租户 + 部门子树 + 共享区」放行，worker 无法越界读取；
 * - 向量化在事务外完成，事务内只有串行 SQL（单连接串行 await）。
 */

import type { Pool, PoolClient } from "pg";

import type { ToolDefinition } from "@/lib/ai/openai";
import { embedTexts } from "@/lib/ai/openai";
import { FACT_FOLDERS } from "@/lib/knowledge/folders";

export const BUILTIN_KNOWLEDGE_TOOL_NAMES = [
  "knowledge.search",
  "knowledge.experience.search",
] as const;

export type BuiltinKnowledgeToolName = (typeof BUILTIN_KNOWLEDGE_TOOL_NAMES)[number];

/** 模型只能看到单段别名（OpenAI function name 不允许点号） */
export const BUILTIN_KNOWLEDGE_ALIASES: Record<BuiltinKnowledgeToolName, string> = {
  "knowledge.search": "knowledge_search",
  "knowledge.experience.search": "knowledge_experience_search",
};

export interface WorkerKnowledgeScope {
  tenantId: string;
  userId: string;
  accessLevel: "L1" | "L2" | "L3" | null;
  departmentIds: string[];
  activeDepartmentId: string;
  membershipId: string | null;
  permissionVersion: number;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_QUERY_CHARS = 500;

function readString(args: Record<string, unknown>, key: string, max: number): string {
  const value = args[key];
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function clampTopK(raw: unknown, fallback = 5): number {
  const requested = Number(raw ?? fallback);
  return Number.isFinite(requested) ? Math.min(Math.max(Math.trunc(requested), 1), 8) : fallback;
}

/** 解析受理时写入的作用域快照；任何字段不合法都返回 null（fail-closed） */
export function parseKnowledgeScope(raw: unknown): WorkerKnowledgeScope | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const tenantId = typeof record.tenantId === "string" ? record.tenantId : "";
  const userId = typeof record.userId === "string" ? record.userId : "";
  const activeDepartmentId =
    typeof record.activeDepartmentId === "string" ? record.activeDepartmentId : "";
  if (!UUID_PATTERN.test(tenantId) || !UUID_PATTERN.test(userId)) {
    return null;
  }
  if (!UUID_PATTERN.test(activeDepartmentId)) {
    return null;
  }
  const rawIds = Array.isArray(record.departmentIds) ? record.departmentIds : [];
  const departmentIds = rawIds.filter(
    (item): item is string => typeof item === "string" && UUID_PATTERN.test(item),
  );
  if (departmentIds.length === 0) {
    return null;
  }
  const level = record.accessLevel;
  const accessLevel = level === "L1" || level === "L2" || level === "L3" ? level : null;
  if (!accessLevel) {
    return null;
  }
  const membershipId =
    typeof record.membershipId === "string" && UUID_PATTERN.test(record.membershipId)
      ? record.membershipId
      : null;
  const permissionVersion = Number(record.permissionVersion ?? 0);
  return {
    tenantId,
    userId,
    accessLevel,
    departmentIds,
    activeDepartmentId,
    membershipId,
    permissionVersion: Number.isFinite(permissionVersion) ? permissionVersion : 0,
  };
}

/** 给模型看的工具定义（仅知识域只读工具） */
export function builtinKnowledgeDefinitions(): ToolDefinition[] {
  return [
    {
      type: "function",
      function: {
        name: BUILTIN_KNOWLEDGE_ALIASES["knowledge.search"],
        description:
          "检索已确认的知识卡（企业知识库）。返回标题、正文摘要与相关度；引用时标注来源标题，不要编造未返回的内容。",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "检索问题或关键词" },
            topK: { type: "integer", minimum: 1, maximum: 8, description: "返回条数，默认 5" },
          },
          required: ["query"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: BUILTIN_KNOWLEDGE_ALIASES["knowledge.experience.search"],
        description:
          "检索已确认的经验卡（05-经验蒸馏，可选 08-复盘归档）。结果是历史经验，不是已核实事实，引用时需说明来源。",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "检索问题或关键词" },
            topK: { type: "integer", minimum: 1, maximum: 8, description: "返回条数，默认 5" },
            includeRetro: { type: "boolean", description: "是否同时检索 08-复盘归档，默认 false" },
          },
          required: ["query"],
        },
      },
    },
  ];
}

/** 把快照作用域写成事务级 GUC；事务结束即失效，不会泄漏到连接池中的下一次使用 */
async function withWorkerScope<T>(
  pool: Pool,
  scope: WorkerKnowledgeScope,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `select
         set_config('app.user_id', $1, true),
         set_config('app.tenant_id', $2, true),
         set_config('app.access_level', $3, true),
         set_config('app.department_ids', $4, true),
         set_config('app.active_department_id', $5, true),
         set_config('app.membership_id', $6, true),
         set_config('app.permission_version', $7, true)`,
      [
        scope.userId,
        scope.tenantId,
        scope.accessLevel ?? "",
        `{${scope.departmentIds.join(",")}}`,
        scope.activeDepartmentId,
        scope.membershipId ?? "",
        String(scope.permissionVersion),
      ],
    );
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function searchFacts(
  pool: Pool,
  scope: WorkerKnowledgeScope,
  query: string,
  topK: number,
  embedding: number[] | null,
): Promise<string> {
  const rows = await withWorkerScope(pool, scope, (client) =>
    client
      .query<{ card_id: string; title: string; body: string; score: number }>(
        "select card_id, title, body, score from app.hybrid_search_cards($1, $2::vector, $3, 60, $4::text[])",
        [query, embedding ? `[${embedding.join(",")}]` : null, topK, [...FACT_FOLDERS]],
      )
      .then((result) => result.rows),
  );

  return JSON.stringify({
    query,
    count: rows.length,
    notice: "只包含已确认的知识卡；未返回的内容不要臆造。",
    results: rows.map((row) => ({
      cardId: row.card_id,
      title: row.title,
      excerpt: row.body.slice(0, 400),
      score: Number(row.score),
    })),
  });
}

async function searchExperience(
  pool: Pool,
  scope: WorkerKnowledgeScope,
  query: string,
  topK: number,
  embedding: number[] | null,
  includeRetro: boolean,
): Promise<string> {
  const folders = includeRetro ? ["05-distill", "08-retro"] : ["05-distill"];

  const results = await withWorkerScope(pool, scope, async (client) => {
    const hits = await client.query<{ card_id: string; title: string; body: string; score: number }>(
      "select card_id, title, body, score from app.hybrid_search_cards($1, $2::vector, $3, 60, $4::text[])",
      [query, embedding ? `[${embedding.join(",")}]` : null, topK, folders],
    );
    if (hits.rows.length === 0) {
      return [];
    }

    const ids = hits.rows.map((row) => row.card_id);
    // 单连接串行 await：先目录归属，再已核对证据
    const meta = await client.query<{ id: string; folder_key: string }>(
      "select id, folder_key from knowledge_cards where id = any($1::uuid[])",
      [ids],
    );
    const evidence = await client.query<{ card_id: string; quote: string }>(
      `select card_id, quote
         from card_evidence
        where card_id = any($1::uuid[])
          and verified
        order by page_no nulls last, char_start`,
      [ids],
    );

    const folderById = new Map(meta.rows.map((row) => [row.id, row.folder_key]));
    const quotesByCard = new Map<string, string[]>();
    for (const row of evidence.rows) {
      const list = quotesByCard.get(row.card_id) ?? [];
      if (list.length < 3) {
        list.push(row.quote);
      }
      quotesByCard.set(row.card_id, list);
    }

    return hits.rows.map((row) => ({
      cardId: row.card_id,
      title: row.title,
      excerpt: row.body.slice(0, 400),
      score: Number(row.score),
      folder: folderById.get(row.card_id) ?? null,
      evidence: quotesByCard.get(row.card_id) ?? [],
    }));
  });

  return JSON.stringify({
    query,
    count: results.length,
    notice: "以下是历史经验，不是已核实事实；引用时需说明来源。",
    results,
  });
}

/**
 * 执行一次内置知识工具调用，返回给模型看的文本。
 * 抛错由调用方统一记为工具失败。
 */
export async function runBuiltinKnowledgeTool(
  pool: Pool,
  toolName: string,
  args: Record<string, unknown>,
  scope: WorkerKnowledgeScope,
): Promise<string> {
  if (!(BUILTIN_KNOWLEDGE_TOOL_NAMES as readonly string[]).includes(toolName)) {
    throw new Error(`未注册的内置工具：${toolName}`);
  }

  const query = readString(args, "query", MAX_QUERY_CHARS);
  if (query.length < 2) {
    throw new Error("query 至少 2 个字符");
  }
  const topK = clampTopK(args.topK);

  // 向量化必须在事务外：事务里只做 SQL
  const embedding = (await embedTexts([query]))?.[0] ?? null;

  if (toolName === "knowledge.search") {
    return searchFacts(pool, scope, query, topK, embedding);
  }
  return searchExperience(pool, scope, query, topK, embedding, args.includeRetro === true);
}
