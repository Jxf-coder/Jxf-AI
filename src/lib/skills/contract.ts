/**
 * 技能契约（自研 DTO）：只做缺省值、上限裁剪与结构收敛，不做 I/O 校验本身。
 *
 * - 契约来自 `skills.config` / 版本快照的 `snapshot.config`；
 * - 未知顶层字段丢弃，避免把历史脏数据带进执行器；
 * - 未支持的 Schema 关键字不会被静默删除，而是在 `validateContract` /
 *   `validateInput` / `validateOutput` 时作为问题返回。
 */
import type { ChatTier } from "@/lib/ai/openai";

import { validateSchema, validateValue, type JsonSchema, type ValidationIssue } from "./schema";

export type SkillExecutionMode = "prompt";

export interface SkillExecutionContract {
  mode: SkillExecutionMode;
  tier: ChatTier;
  timeoutMs: number;
  maxAttempts: number;
  maxInputChars: number;
}

export interface SkillToolsContract {
  /** 形如 mcp:<serverId>:<toolName>；保存/发布时另行校验可解析 */
  required: string[];
  optional: string[];
}

export interface SkillContract {
  io: {
    input: JsonSchema | null;
    output: JsonSchema | null;
  };
  execution: SkillExecutionContract;
  tools: SkillToolsContract;
}

export const SKILL_CONTRACT_LIMITS = {
  timeoutMs: { min: 5_000, max: 300_000, default: 120_000 },
  maxAttempts: { min: 1, max: 3, default: 2 },
  maxInputChars: { min: 100, max: 12_000, default: 12_000 },
  maxToolsPerGroup: 20,
} as const;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOOL_REF_PATTERN = /^mcp:([0-9a-f-]{36}):(.+)$/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clampNumber(
  value: unknown,
  rule: { min: number; max: number; default: number },
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return rule.default;
  }
  const rounded = Math.round(value);
  return Math.min(rule.max, Math.max(rule.min, rounded));
}

function normalizeSchema(raw: unknown): JsonSchema | null {
  return isPlainObject(raw) ? (raw as JsonSchema) : null;
}

function normalizeToolRefs(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      continue;
    }
    const ref = item.trim();
    const match = TOOL_REF_PATTERN.exec(ref);
    if (!match || !UUID_PATTERN.test(match[1]) || !match[2].trim()) {
      continue;
    }
    const normalized = `mcp:${match[1].toLowerCase()}:${match[2].trim()}`;
    if (seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    result.push(normalized);
    if (result.length >= SKILL_CONTRACT_LIMITS.maxToolsPerGroup) {
      break;
    }
  }
  return result;
}

/** 把任意 jsonb 收敛为可执行的契约；不抛异常，未知字段全部丢弃 */
export function normalizeContract(raw: unknown): SkillContract {
  const record = isPlainObject(raw) ? raw : {};
  const ioRaw = isPlainObject(record.io) ? record.io : {};
  const executionRaw = isPlainObject(record.execution) ? record.execution : {};
  const toolsRaw = isPlainObject(record.tools) ? record.tools : {};

  const required = normalizeToolRefs(toolsRaw.required);
  const requiredSet = new Set(required);
  const optional = normalizeToolRefs(toolsRaw.optional).filter((ref) => !requiredSet.has(ref));

  return {
    io: {
      input: normalizeSchema(ioRaw.input),
      output: normalizeSchema(ioRaw.output),
    },
    execution: {
      mode: "prompt",
      tier: executionRaw.tier === "fast" ? "fast" : "deep",
      timeoutMs: clampNumber(executionRaw.timeoutMs, SKILL_CONTRACT_LIMITS.timeoutMs),
      maxAttempts: clampNumber(executionRaw.maxAttempts, SKILL_CONTRACT_LIMITS.maxAttempts),
      maxInputChars: clampNumber(
        executionRaw.maxInputChars,
        SKILL_CONTRACT_LIMITS.maxInputChars,
      ),
    },
    tools: { required, optional },
  };
}

/** 保存/发布时使用：返回 input 与 output Schema 的全部问题 */
export function validateContract(contract: SkillContract): ValidationIssue[] {
  return [
    ...validateSchema(contract.io.input, "io.input"),
    ...validateSchema(contract.io.output, "io.output"),
  ];
}

/** 未声明 input Schema 时视为不约束 */
export function validateInput(contract: SkillContract, value: unknown): ValidationIssue[] {
  return validateValue(contract.io.input, value, "input");
}

/** 未声明 output Schema 时视为不约束 */
export function validateOutput(contract: SkillContract, value: unknown): ValidationIssue[] {
  return validateValue(contract.io.output, value, "output");
}
