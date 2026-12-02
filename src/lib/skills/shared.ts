/**
 * 技能模块共享类型与最小工具。
 *
 * 抽出到独立文件，供 `skills.ts` 与 `versions.ts` 共用，避免两者循环引用。
 */
import type { UserContext } from "@/lib/db/user-context";
import { normalizeContract, validateContract } from "@/lib/skills/contract";
import type { PermissionResource } from "@/types/permission";

export type SkillStatus = "active" | "draft" | "retired";
export type SkillOrigin = "builtin" | "tenant";

/** 列表页用的契约概览；完整契约在详情页读取 */
export interface SkillContractSummary {
  hasInput: boolean;
  hasOutput: boolean;
  requiredTools: number;
  issues: number;
}

export interface SkillView {
  id: string;
  key: string;
  name: string;
  icon: string;
  category: string;
  summary: string;
  hint: string;
  status: SkillStatus;
  origin: SkillOrigin;
  version: number;
  updatedAt: string;
  contract: SkillContractSummary;
}

export class SkillInputError extends Error {}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** 已发布快照的 config 优先，无快照或快照无 config 时回退 skills.config */
export function contractSummaryOf(row: Record<string, unknown>): SkillContractSummary {
  const snapshot = isPlainObject(row.snapshot) ? row.snapshot : null;
  const contract = normalizeContract(snapshot?.config ?? row.config);
  return {
    hasInput: contract.io.input !== null,
    hasOutput: contract.io.output !== null,
    requiredTools: contract.tools.required.length,
    issues: validateContract(contract).length,
  };
}

export function toSkillView(row: Record<string, unknown>): SkillView {
  return {
    id: String(row.id),
    key: String(row.key),
    name: String(row.name),
    icon: String(row.icon ?? "🧩"),
    category: String(row.category ?? "tool"),
    summary: String(row.summary ?? ""),
    hint: String(row.hint ?? ""),
    status: String(row.status ?? "active") as SkillStatus,
    origin: String(row.origin ?? "builtin") as SkillOrigin,
    version: Number(row.version ?? 1),
    updatedAt: (row.updated_at as Date | null)?.toISOString() ?? new Date().toISOString(),
    contract: contractSummaryOf(row),
  };
}

export function departmentResource(context: UserContext): PermissionResource {
  const departmentId = context.activeDepartmentId;
  return { kind: "department", id: departmentId ?? undefined, departmentId };
}
