/**
 * 技能模块共享类型与最小工具。
 *
 * 抽出到独立文件，供 `skills.ts` 与 `versions.ts` 共用，避免两者循环引用。
 */
import type { UserContext } from "@/lib/db/user-context";
import type { PermissionResource } from "@/types/permission";

export type SkillStatus = "active" | "draft" | "retired";
export type SkillOrigin = "builtin" | "tenant";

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
}

export class SkillInputError extends Error {}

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
  };
}

export function departmentResource(context: UserContext): PermissionResource {
  const departmentId = context.activeDepartmentId;
  return { kind: "department", id: departmentId ?? undefined, departmentId };
}
