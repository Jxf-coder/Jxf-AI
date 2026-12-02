/**
 * 技能对外执行契约（供自动化 / CRM 后续消费）。
 *
 * 边界：本文件只放类型与函数签名，不含实现；实现分别在
 * `src/lib/skills/contract.ts`（契约归一与校验）与后续的 `executor.ts`。
 */
import type { UserContext } from "@/lib/db/user-context";

export type SkillErrorCode =
  | "input_invalid"
  | "output_invalid"
  | "timeout"
  | "model_error"
  | "tool_denied";

export interface SkillResult {
  runId: string;
  status: "done" | "failed";
  output: Record<string, unknown>;
  errorCode?: SkillErrorCode;
}

export type ExecuteSkill = (
  context: UserContext,
  key: string,
  input: Record<string, unknown>,
) => Promise<SkillResult>;
