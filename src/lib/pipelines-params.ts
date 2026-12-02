/**
 * 产线运行参数：模板替换与 Schema 校验。
 *
 * - 只替换 `{{param.<key>}}`，`{{previous}}` 仍由 runner 处理；
 * - 未提供的可选参数替换为显式说明，不把占位符带进任务说明；
 * - 校验复用技能契约的 JSON Schema 子集，错误路径以 `param.` 开头。
 */
import { validateValue, type JsonSchema, type ValidationIssue } from "@/lib/skills/schema";

const PARAM_TOKEN = /\{\{\s*param\.([A-Za-z0-9_-]+)\s*\}\}/g;
const MAX_BRIEF_CHARS = 4000;

export function normalizeRunParams(raw: unknown): Record<string, unknown> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  return raw as Record<string, unknown>;
}

export function validateRunParams(
  schema: JsonSchema,
  params: Record<string, unknown>,
): ValidationIssue[] {
  return validateValue(schema, params, "param");
}

export function applyParams(brief: string, params: Record<string, unknown>): string {
  return brief
    .replace(PARAM_TOKEN, (_match, key: string) => {
      const value = params[key];
      if (value === undefined || value === null || value === "") {
        return "（未提供）";
      }
      return typeof value === "string" ? value : JSON.stringify(value);
    })
    .slice(0, MAX_BRIEF_CHARS);
}
