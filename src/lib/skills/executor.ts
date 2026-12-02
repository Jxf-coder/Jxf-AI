/**
 * 技能执行器（Skill 模块切片 3）。
 *
 * 边界：
 * - 只服务「用户显式触发的同步执行」（页面试跑 / action）；员工运行仍走受理快照 + worker，
 *   不调用本执行器；
 * - 模型调用在事务外，skill_runs 用独立短事务写入，不跨模型调用持锁；
 * - 契约来自当前 published 版本快照，无版本行时回退到 skills 行。
 */
import { chatCompletion } from "@/lib/ai/openai";
import { auditInTx } from "@/lib/audit";
import type { SkillErrorCode } from "@/lib/contracts/skills";
import { withUserContext, type UserContext } from "@/lib/db/user-context";
import { captureSkillRunExperience } from "@/lib/knowledge/experience/collectors";
import { errorMessage, log } from "@/lib/logger";
import { normalizeContract, validateInput, validateOutput } from "@/lib/skills/contract";
import {
  MAX_PROMPT_INPUT,
  buildSkillPrompt,
  summarizeSkillOutput,
  toPromptInput,
} from "@/lib/skills/prompt";
import { requireContextPermission } from "@/lib/permissions/server";
import type { PermissionResource } from "@/types/permission";

/** 输入与输出落库上限，避免 jsonb 无上限增长 */
const MAX_PERSIST_CHARS = 64 * 1024;

export interface SkillExecutionResult {
  runId: string;
  status: "done" | "failed";
  text: string;
  errorCode?: SkillErrorCode;
  /** 实际模型调用次数（含重试）；未进入模型调用时为空 */
  attempts?: number;
  /** 失败时给调用方展示的中文说明 */
  message?: string;
}

interface LoadedSkillRow {
  id: string;
  prompt_body: string;
  config: unknown;
  snapshot: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function departmentResource(context: UserContext): PermissionResource {
  const departmentId = context.activeDepartmentId;
  return { kind: "department", id: departmentId ?? undefined, departmentId };
}

function capText(text: string): string {
  if (text.length <= MAX_PERSIST_CHARS) {
    return text;
  }
  return `${text.slice(0, MAX_PERSIST_CHARS)}\n\n[已截断：原始 ${text.length} 字符]`;
}

/** 输入超出上限时保留可检索的预览，避免整段 jsonb 撑大 */
function persistInput(input: Record<string, unknown>): Record<string, unknown> {
  const json = JSON.stringify(input);
  if (json.length <= MAX_PERSIST_CHARS) {
    return input;
  }
  return {
    _truncated: true,
    originalChars: json.length,
    preview: json.slice(0, MAX_PERSIST_CHARS - 100),
  };
}

/** 兼容 ```json 围栏与前后说明文字的结构化输出解析 */
function parseStructuredOutput(text: string): unknown | null {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const candidates: string[] = [];
  if (fenced?.[1]) {
    candidates.push(fenced[1].trim());
  }
  candidates.push(trimmed);

  const objectStart = trimmed.indexOf("{");
  const objectEnd = trimmed.lastIndexOf("}");
  if (objectStart >= 0 && objectEnd > objectStart) {
    candidates.push(trimmed.slice(objectStart, objectEnd + 1));
  }
  const arrayStart = trimmed.indexOf("[");
  const arrayEnd = trimmed.lastIndexOf("]");
  if (arrayStart >= 0 && arrayEnd > arrayStart) {
    candidates.push(trimmed.slice(arrayStart, arrayEnd + 1));
  }

  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    try {
      return JSON.parse(candidate);
    } catch {
      // 尝试下一个候选
    }
  }
  return null;
}

interface FinishFailureInput {
  context: UserContext;
  runId: string;
  errorCode: SkillErrorCode;
  message: string;
  attempts: number;
  durationMs: number;
  output?: Record<string, unknown>;
  /** 输入校验失败不写入经验队列，避免无模型调用也产生低价值样本 */
  captureExperience: boolean;
}

async function finishFailure(input: FinishFailureInput): Promise<void> {
  const { context, runId, errorCode, message, attempts, durationMs } = input;
  await withUserContext(context, async (client) => {
    await client.query(
      `update skill_runs
          set status = 'failed',
              output = $2::jsonb,
              error = $3,
              error_code = $4,
              duration_ms = $5,
              attempts = $6,
              finished_at = now()
        where id = $1`,
      [runId, JSON.stringify(input.output ?? {}), message.slice(0, 500), errorCode, durationMs, attempts],
    );

    if (!input.captureExperience) {
      return;
    }

    await client.query("savepoint experience_capture");
    try {
      const captured = await captureSkillRunExperience(client, runId);
      await client.query("release savepoint experience_capture");
      if (captured?.jobId) {
        log("info", "experience_job_enqueued", {
          job_id: captured.jobId,
          merged: captured.merged,
          skill_run_id: runId,
        });
      }
    } catch (error) {
      await client.query("rollback to savepoint experience_capture");
      log("warn", "experience_capture_failed", {
        skill_run_id: runId,
        error: errorMessage(error),
      });
    }
  });
}

export async function executeSkillRun(
  context: UserContext,
  key: string,
  input: Record<string, unknown>,
): Promise<SkillExecutionResult> {
  const normalized = key.trim().toLowerCase();

  const skill = await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:use", departmentResource(context));
    const { rows } = await client.query<LoadedSkillRow>(
      `select s.id, s.prompt_body, s.config, v.snapshot
         from skills s
         left join skill_versions v
           on v.skill_id = s.id
          and v.version = s.version
          and v.status = 'published'
        where s.key = $1
          and s.status = 'active'
          and (s.tenant_id is null or s.tenant_id = $2)
        limit 1`,
      [normalized, context.tenantId],
    );
    return rows[0] ?? null;
  });

  if (!skill) {
    return { runId: "", status: "failed", text: "", message: "技能不存在或已停用" };
  }
  if (!context.activeDepartmentId) {
    return { runId: "", status: "failed", text: "", message: "当前账号没有有效部门上下文" };
  }

  const snapshot = isPlainObject(skill.snapshot) ? skill.snapshot : null;
  const promptBody =
    typeof snapshot?.prompt_body === "string" ? snapshot.prompt_body : skill.prompt_body;
  if (!promptBody.trim()) {
    return { runId: "", status: "failed", text: "", message: "该技能没有可执行的提示词" };
  }
  const contract = normalizeContract(snapshot?.config ?? skill.config);

  const startedAt = Date.now();
  const runId = await withUserContext(context, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `insert into skill_runs
         (tenant_id, department_id, skill_id, skill_key, kind, status, input, created_by, attempts, timeout_ms)
       values ($1, $2, $3, $4, 'prompt', 'running', $5::jsonb, $6, 1, $7)
       returning id`,
      [
        context.tenantId,
        context.activeDepartmentId,
        skill.id,
        normalized,
        JSON.stringify(persistInput(input)),
        context.userId,
        contract.execution.timeoutMs,
      ],
    );
    return rows[0].id;
  });

  // 1) 输入契约
  const inputIssues = validateInput(contract, input);
  if (inputIssues.length > 0) {
    const message = `输入不符合技能契约：${inputIssues
      .slice(0, 3)
      .map((issue) => `${issue.path} ${issue.message}`)
      .join("；")}`;
    await finishFailure({
      context,
      runId,
      errorCode: "input_invalid",
      message,
      attempts: 1,
      durationMs: Date.now() - startedAt,
      captureExperience: false,
    });
    return { runId, status: "failed", text: "", errorCode: "input_invalid", message, attempts: 1 };
  }

  // 2) 提示词长度
  const payload = buildSkillPrompt(normalized, toPromptInput(input));
  const payloadLimit = Math.min(contract.execution.maxInputChars, MAX_PROMPT_INPUT);
  if (payload.length > payloadLimit) {
    const message = `输入过长（${payload.length} 字符，上限 ${payloadLimit}），请精简后再试`;
    await finishFailure({
      context,
      runId,
      errorCode: "input_invalid",
      message,
      attempts: 1,
      durationMs: Date.now() - startedAt,
      captureExperience: false,
    });
    return { runId, status: "failed", text: "", errorCode: "input_invalid", message, attempts: 1 };
  }

  // 3) 模型调用：只在 timeout / 服务端失败时重试；output_invalid 不自动重试
  let attempts = 0;
  let text: string | null = null;
  let lastErrorCode: SkillErrorCode = "model_error";
  while (attempts < contract.execution.maxAttempts) {
    attempts += 1;
    const callStartedAt = Date.now();
    try {
      text = await chatCompletion(
        [
          { role: "system", content: promptBody },
          { role: "user", content: payload },
        ],
        {
          temperature: 0.2,
          maxTokens: 2400,
          tier: contract.execution.tier,
          timeoutMs: contract.execution.timeoutMs,
        },
      );
    } catch (error) {
      const detail = errorMessage(error);
      lastErrorCode = /timeout|aborted|超时/i.test(detail) ? "timeout" : "model_error";
      log("warn", "skill_run_model_error", {
        skill_run_id: runId,
        attempt: attempts,
        error: detail,
      });
      text = null;
    }

    if (text) {
      break;
    }
    const elapsed = Date.now() - callStartedAt;
    lastErrorCode =
      elapsed >= contract.execution.timeoutMs * 0.9 ? "timeout" : "model_error";
  }

  if (!text) {
    const message =
      lastErrorCode === "timeout"
        ? "技能执行超时，请稍后重试"
        : "AI 未启用或调用失败，请先在设置面配置模型";
    await finishFailure({
      context,
      runId,
      errorCode: lastErrorCode,
      message,
      attempts,
      durationMs: Date.now() - startedAt,
      captureExperience: true,
    });
    return { runId, status: "failed", text: "", errorCode: lastErrorCode, message, attempts };
  }

  const raw = capText(text);
  const summary = summarizeSkillOutput(text).summary;
  let output: Record<string, unknown> = { text: raw, summary };

  // 4) 输出契约
  if (contract.io.output) {
    const schemaType = contract.io.output.type;
    if (schemaType === "object" || schemaType === "array") {
      const parsed = parseStructuredOutput(text);
      const outputIssues = parsed === null ? [] : validateOutput(contract, parsed);
      if (parsed === null || outputIssues.length > 0) {
        const detail =
          parsed === null
            ? "无法解析为 JSON"
            : outputIssues
                .slice(0, 3)
                .map((issue) => `${issue.path} ${issue.message}`)
                .join("；");
        const message = `技能输出不符合契约：${detail}`;
        await finishFailure({
          context,
          runId,
          errorCode: "output_invalid",
          message,
          attempts,
          durationMs: Date.now() - startedAt,
          output: { text: raw, summary, raw },
          captureExperience: true,
        });
        return { runId, status: "failed", text, errorCode: "output_invalid", message, attempts };
      }
      output = { text: raw, summary, parsed };
    } else {
      const outputIssues = validateOutput(contract, text);
      if (outputIssues.length > 0) {
        const detail = outputIssues
          .slice(0, 3)
          .map((issue) => `${issue.path} ${issue.message}`)
          .join("；");
        const message = `技能输出不符合契约：${detail}`;
        await finishFailure({
          context,
          runId,
          errorCode: "output_invalid",
          message,
          attempts,
          durationMs: Date.now() - startedAt,
          output: { text: raw, summary, raw },
          captureExperience: true,
        });
        return { runId, status: "failed", text, errorCode: "output_invalid", message, attempts };
      }
    }
  }

  await withUserContext(context, async (client) => {
    await client.query(
      `update skill_runs
          set status = 'done',
              output = $2::jsonb,
              duration_ms = $3,
              attempts = $4,
              finished_at = now()
        where id = $1`,
      [runId, JSON.stringify(output), Date.now() - startedAt, attempts],
    );
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "skill.run",
      targetType: "skill",
      targetId: skill.id,
      departmentId: context.activeDepartmentId,
      payload: { key: normalized, runId, summary, attempts },
    });
  });

  return { runId, status: "done", text, attempts };
}
