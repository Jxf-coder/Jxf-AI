/**
 * 团队模块：AI 员工组织关系（部门 / 上级 / 值班 / 交接策略）与团队树。
 *
 * 边界：
 * - 组织字段只用于展示、统计与交接合法性判定，不改变任何数据 RLS；
 * - AI 员工可见性仍由 ai_employee_grants / app.ai_employee_visible 决定；
 * - 组织维护仅 L1（与 ai_employees 的 update 策略一致）；
 * - 团队树只读，且只包含当前用户可见的员工，不做上级可见下级的权限放大。
 */

import type { PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import type { UserContext } from "@/lib/db/user-context";
import { withUserContext } from "@/lib/db/user-context";
import { PermissionDeniedError } from "@/lib/permissions/guard";

export type HandoffPolicy = "always" | "risk_based" | "never";

export interface DutyWindow {
  /** 0=周日 … 6=周六；空数组表示未设置 */
  days: number[];
  /** HH:MM；与 end 同时为空表示未设置 */
  start: string | null;
  end: string | null;
}

export interface TeamReviewPolicy {
  handoff: HandoffPolicy;
  minChars: number;
}

export interface AiEmployeeOrganization {
  employeeId: string;
  departmentId: string | null;
  managerEmployeeId: string | null;
  dutyWindow: DutyWindow;
  reviewPolicy: TeamReviewPolicy;
}

export interface OrganizationInput {
  departmentId?: string | null;
  managerEmployeeId?: string | null;
  dutyWindow?: unknown;
  reviewPolicy?: unknown;
}

export interface TeamTreeNode {
  id: string;
  name: string;
  status: string;
  departmentId: string | null;
  departmentName: string | null;
  managerEmployeeId: string | null;
  waitingReviewCount: number;
  children: TeamTreeNode[];
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const HANDOFF_POLICIES: readonly HandoffPolicy[] = ["always", "risk_based", "never"];

export const DEFAULT_HANDOFF_POLICY: HandoffPolicy = "always";
export const DEFAULT_HANDOFF_MIN_CHARS = 120;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function normalizeDutyWindow(raw: unknown): DutyWindow {
  if (!isRecord(raw)) {
    return { days: [], start: null, end: null };
  }
  const daysRaw = Array.isArray(raw.days) ? raw.days : [];
  const days = Array.from(
    new Set(
      daysRaw.filter(
        (value): value is number =>
          typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 6,
      ),
    ),
  ).sort((left, right) => left - right);

  const start = typeof raw.start === "string" ? raw.start.trim() : "";
  const end = typeof raw.end === "string" ? raw.end.trim() : "";
  if ((start && !end) || (!start && end)) {
    throw new Error("值班时段需要同时填写开始与结束时间");
  }
  if (start && !TIME_PATTERN.test(start)) {
    throw new Error("值班开始时间格式必须是 HH:MM");
  }
  if (end && !TIME_PATTERN.test(end)) {
    throw new Error("值班结束时间格式必须是 HH:MM");
  }
  return { days, start: start || null, end: end || null };
}

export function normalizeReviewPolicy(raw: unknown): TeamReviewPolicy {
  if (!isRecord(raw)) {
    return { handoff: DEFAULT_HANDOFF_POLICY, minChars: DEFAULT_HANDOFF_MIN_CHARS };
  }
  const handoff = HANDOFF_POLICIES.includes(raw.handoff as HandoffPolicy)
    ? (raw.handoff as HandoffPolicy)
    : DEFAULT_HANDOFF_POLICY;
  const minCharsRaw = Number(raw.minChars);
  const minChars = Number.isFinite(minCharsRaw)
    ? Math.min(Math.max(Math.round(minCharsRaw), 0), 2000)
    : DEFAULT_HANDOFF_MIN_CHARS;
  return { handoff, minChars };
}

function requireL1(context: UserContext): void {
  if (context.accessLevel !== "L1") {
    throw new PermissionDeniedError({
      allowed: false,
      reason: "只有 L1 可以维护 AI 员工组织关系",
    });
  }
}

interface EmployeeOrgRow {
  id: string;
  department_id: string | null;
  manager_employee_id: string | null;
  duty_window: unknown;
  review_policy: unknown;
}

async function loadEmployeeOrg(
  client: PoolClient,
  tenantId: string,
  employeeId: string,
): Promise<EmployeeOrgRow> {
  const { rows } = await client.query<EmployeeOrgRow>(
    `select id, department_id, manager_employee_id, duty_window, review_policy
       from ai_employees
      where id = $1 and tenant_id = $2`,
    [employeeId, tenantId],
  );
  const row = rows[0];
  if (!row) {
    throw new Error("AI 员工不存在或无权访问");
  }
  return row;
}

/** 上级链检测：从候选上级向上走，若遇到自己则说明成环 */
async function assertNoManagerCycle(
  client: PoolClient,
  tenantId: string,
  employeeId: string,
  managerEmployeeId: string,
): Promise<void> {
  const { rows } = await client.query<{ id: string }>(
    `with recursive up as (
       select id, manager_employee_id, 1 as depth
         from ai_employees
        where id = $1 and tenant_id = $2
       union all
       select e.id, e.manager_employee_id, up.depth + 1
         from ai_employees e
         join up on e.id = up.manager_employee_id
        where up.depth < 20
     )
     select id from up where id = $3 limit 1`,
    [managerEmployeeId, tenantId, employeeId],
  );
  if (rows.length > 0) {
    throw new Error("不能把上级设置成自己或自己的下级（会形成环）");
  }
}

/** 更新 AI 员工组织关系；仅传出的字段会被修改，未传字段保持原值 */
export async function updateAiEmployeeOrganization(
  context: UserContext,
  employeeId: string,
  input: OrganizationInput,
): Promise<AiEmployeeOrganization> {
  requireL1(context);
  if (!UUID_PATTERN.test(employeeId)) {
    throw new Error("AI 员工标识不合法");
  }

  return withUserContext(context, async (client) => {
    const current = await loadEmployeeOrg(client, context.tenantId, employeeId);

    const nextDepartmentId =
      input.departmentId === undefined ? current.department_id : input.departmentId;
    if (nextDepartmentId !== null) {
      if (!UUID_PATTERN.test(nextDepartmentId)) {
        throw new Error("部门标识不合法");
      }
      const department = await client.query(
        `select id from departments where id = $1 and tenant_id = $2`,
        [nextDepartmentId, context.tenantId],
      );
      if (department.rows.length === 0) {
        throw new Error("部门不存在或无权访问");
      }
    }

    const nextManagerId =
      input.managerEmployeeId === undefined ? current.manager_employee_id : input.managerEmployeeId;
    if (nextManagerId !== null) {
      if (!UUID_PATTERN.test(nextManagerId)) {
        throw new Error("上级标识不合法");
      }
      if (nextManagerId === employeeId) {
        throw new Error("不能把自己设置为上级");
      }
      const manager = await client.query(
        `select id from ai_employees where id = $1 and tenant_id = $2`,
        [nextManagerId, context.tenantId],
      );
      if (manager.rows.length === 0) {
        throw new Error("上级员工不存在或无权访问");
      }
      await assertNoManagerCycle(client, context.tenantId, employeeId, nextManagerId);
    }

    const dutyWindow =
      input.dutyWindow === undefined
        ? normalizeDutyWindow(current.duty_window)
        : normalizeDutyWindow(input.dutyWindow);
    const reviewPolicy =
      input.reviewPolicy === undefined
        ? normalizeReviewPolicy(current.review_policy)
        : normalizeReviewPolicy(input.reviewPolicy);

    await client.query(
      `update ai_employees
          set department_id = $2,
              manager_employee_id = $3,
              duty_window = $4::jsonb,
              review_policy = $5::jsonb
        where id = $1 and tenant_id = $6`,
      [
        employeeId,
        nextDepartmentId,
        nextManagerId,
        JSON.stringify(dutyWindow),
        JSON.stringify(reviewPolicy),
        context.tenantId,
      ],
    );

    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "team.organization_updated",
      targetType: "ai_employee",
      targetId: employeeId,
      departmentId: nextDepartmentId,
      payload: {
        department_id: nextDepartmentId,
        manager_employee_id: nextManagerId,
        duty_window: dutyWindow,
        review_policy: reviewPolicy,
      },
    });

    return {
      employeeId,
      departmentId: nextDepartmentId,
      managerEmployeeId: nextManagerId,
      dutyWindow,
      reviewPolicy,
    };
  });
}

export async function getAiEmployeeOrganization(
  context: UserContext,
  employeeId: string,
): Promise<AiEmployeeOrganization | null> {
  if (!UUID_PATTERN.test(employeeId)) {
    return null;
  }
  return withUserContext(context, async (client) => {
    const { rows } = await client.query<EmployeeOrgRow>(
      `select id, department_id, manager_employee_id, duty_window, review_policy
         from ai_employees
        where id = $1 and tenant_id = $2`,
      [employeeId, context.tenantId],
    );
    const row = rows[0];
    if (!row) {
      return null;
    }
    return {
      employeeId: row.id,
      departmentId: row.department_id,
      managerEmployeeId: row.manager_employee_id,
      dutyWindow: normalizeDutyWindow(row.duty_window),
      reviewPolicy: normalizeReviewPolicy(row.review_policy),
    };
  });
}

interface TeamTreeRow {
  id: string;
  name: string;
  status: string;
  department_id: string | null;
  department_name: string | null;
  manager_employee_id: string | null;
  waiting_review_count: number;
}

/**
 * 团队树：只包含当前用户可见的 AI 员工（RLS 过滤）。
 * 上级不可见时该节点自然成为根，不做任何权限放大。
 */
export async function listTeamTree(context: UserContext): Promise<TeamTreeNode[]> {
  return withUserContext(context, async (client) => {
    const { rows } = await client.query<TeamTreeRow>(
      `select e.id, e.name, e.status, e.department_id,
              d.name as department_name, e.manager_employee_id,
              (select count(*)::int
                 from work_items w
                where w.ai_employee_id = e.id and w.status = 'waiting_review') as waiting_review_count
         from ai_employees e
         left join departments d on d.id = e.department_id
        where e.tenant_id = $1
        order by e.name`,
      [context.tenantId],
    );

    const nodes = new Map<string, TeamTreeNode>();
    for (const row of rows) {
      nodes.set(row.id, {
        id: row.id,
        name: row.name,
        status: row.status,
        departmentId: row.department_id,
        departmentName: row.department_name,
        managerEmployeeId: row.manager_employee_id,
        waitingReviewCount: Number(row.waiting_review_count) || 0,
        children: [],
      });
    }

    const roots: TeamTreeNode[] = [];
    for (const node of nodes.values()) {
      const parent = node.managerEmployeeId ? nodes.get(node.managerEmployeeId) : null;
      if (parent && parent.id !== node.id) {
        parent.children.push(node);
      } else {
        roots.push(node);
      }
    }
    return roots;
  });
}
