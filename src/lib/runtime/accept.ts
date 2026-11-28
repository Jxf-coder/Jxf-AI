/**
 * M3 受理：把一次用户回合变成 queued run，立即返回 run_id。
 *
 * 红线：
 * - 长任务绝不挂在请求生命周期上：这里只建 run，不执行模型；
 * - 幂等：同一 principal + client_turn_id 只会产生一个 run，重复提交返回既有 run_id；
 * - AI 员工配置在受理时快照进 runs.input，worker 不持有业务表权限也能执行；
 * - 权限仍按调用者当前部门判定（skill:use + knowledge:read）。
 *
 * 知识库：
 * - chat：受理时做一次「检索前置」，把命中的已确认卡片与引用快照进 runs.input，
 *   worker 只读快照，不再查业务表；embedding 在事务外计算，事务内只有串行查询。
 *   追问（含指代 / 很短的问题）会把最近两轮问题并入检索式，避免多轮对话只按最后一句召回。
 * - task：同样做一次检索前置（技能执行也带知识），并按快照的检索作用域
 *   由 worker 的内置知识工具继续按需检索。
 * - chat 未命中且本人有 knowledge:read 时，沉淀一条 chat_miss 知识缺口。
 */

import { embedTexts } from "@/lib/ai/openai";
import type { UserContext } from "@/lib/db/user-context";
import { withUserContext } from "@/lib/db/user-context";
import { recordChatMiss } from "@/lib/knowledge/gaps";
import {
  buildRetrievalQuery,
  loadThreadRetrievalHistory,
  retrieveChatKnowledge,
  type ChatKnowledgeContext,
} from "@/lib/knowledge/chat-retrieval";
import { errorMessage, log } from "@/lib/logger";
import { PermissionDeniedError } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";
import { readMemoryContext } from "@/lib/runtime/memory";
import {
  buildSkillContext,
  type SkillContextEntry,
  type SkillContextRow,
} from "@/lib/runtime/skill-context";


export type RuntimeRunKind = "chat" | "task" | "workflow_step" | "ingest" | "regression";

export interface AcceptRunInput {
  kind: RuntimeRunKind;
  /** 执行参数：chat 形如 { question, modelTier?, citationMode? } */
  input: Record<string, unknown>;
  threadId?: string | null;
  aiEmployeeId?: string | null;
  /** 前端回合 id：双击 / 重试只产生一个 run */
  clientTurnId?: string | null;
  /** 新建会话时的标题（缺省取问题前 40 字） */
  title?: string | null;
}

export interface AcceptedRun {
  runId: string;
  threadId: string | null;
  status: string;
  resumed: boolean;
}

interface EmployeeSnapshot {
  id: string;
  name: string;
  persona: string | null;
  systemPrompt: string | null;
  modelConfig: Record<string, unknown>;
  /** 允许调用的外部工具，形如 mcp:<serverId>:<toolName> */
  allowedTools: string[];
  /** 技能正文与逐项注入结果：worker 只读快照，不查 skills 表 */
  skills: SkillContextEntry[];
  skillsPrompt: string;
  skillsPromptChars: number;
  skillsPromptTruncated: boolean;
}

/**
 * task 型 run 的知识检索作用域快照。
 * worker 用它在受限连接上设置 GUC，RLS 才能按「租户 + 部门子树」放行只读查询；
 * 这里只快照 id 与等级，不含任何权限位。
 */
interface KnowledgeScopeSnapshot {
  tenantId: string;
  userId: string;
  accessLevel: UserContext["accessLevel"];
  departmentIds: string[];
  activeDepartmentId: string;
  membershipId: string | null;
  permissionVersion: number;
}


function questionTitle(input: Record<string, unknown>): string | null {
  const question = typeof input.question === "string" ? input.question.trim() : "";
  return question.length > 0 ? question.slice(0, 40) : null;
}

export async function acceptRun(context: UserContext, request: AcceptRunInput): Promise<AcceptedRun> {
  const departmentId = context.activeDepartmentId;
  if (!departmentId) {
    throw new Error("当前账号没有有效部门上下文，无法受理执行");
  }

  const question = typeof request.input.question === "string" ? request.input.question.trim() : "";
  /**
   * chat 与 task 都做检索前置：task（含技能执行）也带一份知识上下文，
   * worker 仍可用内置知识工具按作用域继续检索。
   */
  const wantsKnowledgePrefetch =
    (request.kind === "chat" || request.kind === "task") && question.length >= 2;
  // 多轮改写需要历史提问：独立连接读取（事务外），读不到就按单轮检索
  const history =
    wantsKnowledgePrefetch && request.kind === "chat" && request.threadId
      ? await loadThreadRetrievalHistory(context, request.threadId)
      : [];
  const retrievalQuery = buildRetrievalQuery(question, history);
  // 向量化在事务外完成：事务内只做串行 SQL，绝不在事务里等待模型调用
  const embedding = wantsKnowledgePrefetch
    ? ((await embedTexts([retrievalQuery]))?.[0] ?? null)
    : null;

  const result = await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:use", {
      kind: "department",
      id: departmentId,
      departmentId,
    });

    // 知识库能力探测：没有 knowledge:read 时对话照常进行，只是不注入知识、不给 worker 开检索工具
    let knowledgeAllowed = false;
    try {
      await requireContextPermission(client, context, "knowledge:read", {
        kind: "department",
        id: departmentId,
        departmentId,
      });
      knowledgeAllowed = true;
    } catch (error) {
      if (!(error instanceof PermissionDeniedError)) {
        throw error;
      }
    }

    let knowledge: ChatKnowledgeContext | null = null;
    if (wantsKnowledgePrefetch && knowledgeAllowed) {
      try {
        // 单连接串行 await：检索 → 目录 → 证据依次执行
        knowledge = await retrieveChatKnowledge(client, retrievalQuery, embedding);
      } catch (error) {
        // 检索失败不影响对话本身：降级为无知识上下文
        log("warn", "chat_knowledge_retrieval_failed", {
          user_id: context.userId,
          thread_id: request.threadId ?? null,
          error: errorMessage(error),
        });
      }
    }

    const knowledgeScope: KnowledgeScopeSnapshot | null =
      request.kind === "task" && knowledgeAllowed
        ? {
            tenantId: context.tenantId,
            userId: context.userId,
            accessLevel: context.accessLevel,
            departmentIds: context.departmentIds,
            activeDepartmentId: departmentId,
            membershipId: context.activeMembershipId,
            permissionVersion: context.permissionVersion,
          }
        : null;

    // AI 员工：RLS 已按授权过滤，读不到就是未授权 / 未上线
    let employee: EmployeeSnapshot | null = null;
    if (request.aiEmployeeId) {
      const row = await client.query<{
        id: string;
        name: string;
        persona: string | null;
        system_prompt: string | null;
        model_config: Record<string, unknown> | null;
        allowed_tools: string[] | null;
        skill_keys: string[] | null;
        status: string;
      }>(
        `select id, name, persona, system_prompt, model_config, allowed_tools, skill_keys, status
           from ai_employees where id = $1`,
        [request.aiEmployeeId],
      );
      const found = row.rows[0];
      if (!found || found.status !== "active") {
        throw new Error("AI 员工不存在、未上线或未授权给当前部门");
      }
      const skillKeys = found.skill_keys ?? [];
      let skillRows: SkillContextRow[] = [];
      if (skillKeys.length > 0) {
        // RLS 保证只读到内置技能与本租户技能；状态与正文在快照阶段定稿
        const skills = await client.query<SkillContextRow>(
          `select key, name, version, status, prompt_body
             from skills
            where key = any($1::text[])`,
          [skillKeys],
        );
        skillRows = skills.rows;
      }
      const skillContext = buildSkillContext(skillKeys, skillRows);
      employee = {
        id: found.id,
        name: found.name,
        persona: found.persona,
        systemPrompt: found.system_prompt,
        modelConfig: found.model_config ?? {},
        allowedTools: found.allowed_tools ?? [],
        skills: skillContext.entries,
        skillsPrompt: skillContext.prompt,
        skillsPromptChars: skillContext.chars,
        skillsPromptTruncated: skillContext.truncated,
      };
    }

    // 会话：显式传入时校验可读；chat 未传则在 run 落库后新建（避免幂等冲突时产生孤儿会话）
    let threadId = request.threadId ?? null;
    if (threadId) {
      const thread = await client.query<{ id: string }>(
        `select id from threads where id = $1`,
        [threadId],
      );
      if (!thread.rows[0]) {
        throw new Error("会话不存在或无权访问");
      }
    }

    // 会话记忆只注入当前会话，且只读创建者本人的条目
    const memory = threadId ? await readMemoryContext(client, threadId, context.userId) : null;

    const input = {
      ...request.input,
      ...(employee ? { employee } : {}),
      ...(memory ? { memory } : {}),
      ...(knowledge ? { knowledge } : {}),
      ...(knowledgeScope ? { knowledgeScope } : {}),
    };
    const clientTurnId = (request.clientTurnId ?? "").trim().slice(0, 100) || null;

    // 幂等受理：唯一索引兜底，冲突时返回既有 run
    const inserted = await client.query<{ id: string; status: string }>(
      `insert into runs
         (tenant_id, department_id, role_key, thread_id, ai_employee_id, kind,
          client_turn_id, principal_id, input)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
       on conflict (tenant_id, principal_id, client_turn_id)
         where client_turn_id is not null
       do nothing
       returning id, status`,
      [
        context.tenantId,
        departmentId,
        context.activeMembership?.title ?? null,
        threadId,
        request.aiEmployeeId ?? null,
        request.kind,
        clientTurnId,
        context.userId,
        JSON.stringify(input),
      ],
    );

    if (!inserted.rows[0]) {
      const existing = await client.query<{ id: string; status: string; thread_id: string | null }>(
        `select id, status, thread_id from runs
          where tenant_id = $1 and principal_id = $2 and client_turn_id = $3
          limit 1`,
        [context.tenantId, context.userId, clientTurnId],
      );
      const row = existing.rows[0];
      if (!row) {
        throw new Error("受理失败：幂等冲突但找不到既有执行");
      }
      return {
        accepted: { runId: row.id, threadId: row.thread_id, status: row.status, resumed: true },
        knowledgeMiss: false,
      };
    }

    const runId = inserted.rows[0].id;
    if (!threadId && request.kind === "chat") {
      const created = await client.query<{ id: string }>(
        `insert into threads (tenant_id, department_id, role_key, ai_employee_id, title, created_by)
         values ($1, $2, $3, $4, $5, $6)
         returning id`,
        [
          context.tenantId,
          departmentId,
          context.activeMembership?.title ?? null,
          request.aiEmployeeId ?? null,
          (request.title ?? "").trim() || questionTitle(request.input) || "新会话",
          context.userId,
        ],
      );
      threadId = created.rows[0].id;
      await client.query(`update runs set thread_id = $2 where id = $1`, [runId, threadId]);
    }

    if (threadId) {
      await client.query(`update threads set last_run_at = now() where id = $1`, [threadId]);
    }

    return {
      accepted: { runId, threadId, status: inserted.rows[0].status, resumed: false },
      // 只有 chat 未命中才沉淀缺口；task 的失败重试不应反复制造缺口
      knowledgeMiss:
        request.kind === "chat" && wantsKnowledgePrefetch && knowledgeAllowed && knowledge === null,
    };
  });

  // 缺口沉淀放在受理事务之后：独立连接、独立事务，写失败不影响已受理的 run
  if (result.knowledgeMiss) {
    try {
      await recordChatMiss(context, question);
    } catch (error) {
      log("warn", "chat_knowledge_gap_failed", {
        user_id: context.userId,
        thread_id: result.accepted.threadId,
        error: errorMessage(error),
      });
    }
  }

  return result.accepted;
}
