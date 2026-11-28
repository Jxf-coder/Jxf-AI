/**
 * 报价单「对外联系方式」：选择一名在岗成员作为信纸上的对外联系人。
 *
 * 权限口径（前后端共用同一实现，前端只做展示收敛）：
 * - L3：仅可选择本人（默认选中自己）；
 * - L2：本人 + 同部门的 L3 成员；
 * - L1：当前租户下全部在岗成员（前端支持按姓名 / 邮箱检索）。
 *
 * 约束：
 * - 必须在调用方传入的 `withUserContext` 事务内、同一连接上串行 await；
 * - 查询显式带 tenant_id，RLS 再按部门可见性收敛，越权成员查不到即视为不可选；
 * - 选中结果只固化到当前报价单快照，不回写员工主档。
 */

import type { PoolClient } from "pg";

import type { UserContext } from "@/lib/db/user-context";

export interface QuoteContactMember {
  id: string;
  name: string;
  email: string;
  phone: string;
  departmentName: string;
  level: string;
}

interface MemberRow {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  department_id: string;
  department_name: string;
  access_level: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SELECT_MEMBERS = `select u.id, u.name, u.email, u.phone,
       m.department_id, d.name as department_name, m.access_level
  from users u
  join memberships m
    on m.user_id = u.id
   and m.status = 'active'
   and m.tenant_id = $1
  join departments d on d.id = m.department_id
 where u.status = 'active'
   and (
     $2 = 'L1'
     or u.id = $3
     or ($2 = 'L2' and m.access_level = 'L3' and m.department_id = $4)
   )`;

function scopeError(level: string): string {
  if (level === "L3") {
    return "L3 只能选择本人作为对外联系方式";
  }
  if (level === "L2") {
    return "L2 只能选择本人或同部门 L3 成员作为对外联系方式";
  }
  return "所选成员不在当前租户的有效成员范围内";
}

/** 同一用户可能有多条任用：优先保留当前部门，其次按姓名排序 */
function dedupeRows(rows: MemberRow[], preferredDepartmentId: string): MemberRow[] {
  const byUser = new Map<string, MemberRow>();
  for (const row of rows) {
    const existing = byUser.get(row.id);
    if (!existing) {
      byUser.set(row.id, row);
      continue;
    }
    if (row.department_id === preferredDepartmentId && existing.department_id !== preferredDepartmentId) {
      byUser.set(row.id, row);
    }
  }
  return [...byUser.values()].sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));
}

function mapMember(row: MemberRow): QuoteContactMember {
  return {
    id: row.id,
    name: row.name,
    email: row.email ?? "",
    phone: row.phone ?? "",
    departmentName: row.department_name,
    level: row.access_level,
  };
}

/** 当前账号可选的对外联系方式列表（已按等级与部门收敛） */
export async function listSelectableQuoteContacts(
  client: PoolClient,
  context: UserContext,
): Promise<QuoteContactMember[]> {
  const level = context.accessLevel;
  const departmentId = context.activeDepartmentId;
  if (!level || !departmentId) {
    return [];
  }
  const { rows } = await client.query<MemberRow>(
    `${SELECT_MEMBERS}
      order by u.name
      limit 500`,
    [context.tenantId, level, context.userId, departmentId],
  );
  return dedupeRows(rows, departmentId).map(mapMember);
}

/**
 * 解析并校验所选成员是否在当前账号的可选范围内。
 * 保存报价单与提交审批都必须调用；越权直接抛错，由上层转成 Toast 提示。
 */
export async function resolveSelectableQuoteContact(
  client: PoolClient,
  context: UserContext,
  userId: string,
): Promise<QuoteContactMember> {
  const level = context.accessLevel;
  const departmentId = context.activeDepartmentId;
  if (!level || !departmentId) {
    throw new Error("当前账号没有有效任用，无法设置对外联系方式");
  }
  const target = typeof userId === "string" ? userId.trim() : "";
  if (!UUID_PATTERN.test(target)) {
    throw new Error("请选择对外联系方式");
  }
  const { rows } = await client.query<MemberRow>(
    `${SELECT_MEMBERS} and u.id = $5
      order by u.name
      limit 20`,
    [context.tenantId, level, context.userId, departmentId, target],
  );
  if (rows.length === 0) {
    throw new Error(scopeError(level));
  }
  return mapMember(dedupeRows(rows, departmentId)[0]);
}
