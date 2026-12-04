"use server";

import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import {
  groupHandoverAssets,
  listHandoverAssets,
  type HandoverAsset,
} from "@/lib/handover/registry";
import { slugifyDepartmentName } from "@/lib/org/slug";
import { getPermissionModule, getPermissionNode, isPermissionKey } from "@/lib/permissions/catalog";
import { requireProtectedCapability } from "@/lib/permissions/guard";
import { requireContextPermission, resolveContextPermissions } from "@/lib/permissions/server";

const ACCESS_LEVELS = ["L1", "L2", "L3"] as const;

/** 组织架构（部门 / 岗位 / 成员）变更会改变知识库目录与统计条，一并失效 */
function revalidateOrganization(): void {
  revalidatePath("/admin/organization");
  revalidatePath("/knowledge");
}

interface MemberBlockers {
  open_work: number;
  assets: number;
  crm_accounts: number;
  quotes: number;
  contracts: number;
  sample_shipments: number;
  reminders: number;
}

/** 把预检计数拼成可读文案；为空时返回空字符串 */
function describeBlockers(blockers: MemberBlockers): string {
  const parts: string[] = [];
  if (blockers.open_work > 0) {
    parts.push(`${blockers.open_work} 个运行中的工作`);
  }
  if (blockers.assets > 0) {
    parts.push(`${blockers.assets} 项资产`);
  }
  if (blockers.crm_accounts > 0) {
    parts.push(`${blockers.crm_accounts} 个客户`);
  }
  if (blockers.quotes > 0) {
    parts.push(`${blockers.quotes} 份报价`);
  }
  if (blockers.contracts > 0) {
    parts.push(`${blockers.contracts} 份合同`);
  }
  if (blockers.sample_shipments > 0) {
    parts.push(`${blockers.sample_shipments} 张寄样单`);
  }
  if (blockers.reminders > 0) {
    parts.push(`${blockers.reminders} 条提醒`);
  }
  return parts.join("、");
}

function readText(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function assertName(name: string, label: string): void {
  if (!name || name.length > 80) {
    throw new Error(`${label}必填且不超过 80 字符`);
  }
}

/** 手机号作为唯一主账号标识：去掉空格与中划线后校验 */
function normalizePhone(input: string): string {
  const phone = input.replace(/[\s-]/g, "");
  if (!/^\+?\d{6,20}$/.test(phone)) {
    throw new Error("手机号格式不正确");
  }
  return phone;
}

function normalizeEmail(input: string): string {
  const email = input.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new Error("邮箱格式不正确");
  }
  return email;
}

/** 仅接受 YYYY-MM-DD（date 类型入参）；空字符串表示不设置 */
function normalizeDate(input: string, label: string): string | null {
  const value = input.trim();
  if (!value) {
    return null;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new Error(`${label}格式不正确，应为 YYYY-MM-DD`);
  }
  return value;
}

/** 留空工号时按数据库序列生成 JXF-0001 形式工号（并发安全） */
async function nextEmployeeNo(client: PoolClient): Promise<string> {
  const { rows } = await client.query<{ employee_no: string }>(
    "select 'JXF-' || lpad(nextval('employee_no_seq')::text, 4, '0') as employee_no",
  );
  return rows[0]?.employee_no ?? `JXF-${Date.now()}`;
}

interface PendingApprovalItem {
  id: string;
  type: string;
  created_at: Date;
}

/** 该成员名下待处理审批单（作为申请人，或以该任用为主体） */
async function listPendingApprovals(
  client: PoolClient,
  tenantId: string,
  userId: string,
  membershipId: string,
): Promise<PendingApprovalItem[]> {
  const { rows } = await client.query<PendingApprovalItem>(
    `select ar.id, ar.type, ar.created_at
       from approval_requests ar
      where ar.tenant_id = $1
        and ar.status = 'pending'
        and (
          ar.requester_id = $2
          or (ar.subject_type = 'membership' and ar.subject_id = $3)
        )
      order by ar.created_at asc, ar.id asc`,
    [tenantId, userId, membershipId],
  );
  return rows;
}

/** 拖拽类动作由客户端直接调用，需要把数据库错误翻译成可读提示而不是整页报错 */
function toActionMessage(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: string }).code;
    if (code === "42501") {
      return "无权限执行该操作";
    }
    if (code === "23505") {
      return "该成员已在目标部门有有效任用";
    }
    if (code === "P0002") {
      return "成员任用不存在或已失效";
    }
    if (code === "23514") {
      return error.message.includes("demote")
        ? "不能把最后一位 L1 老板降级"
        : "不能移出最后一位 L1 老板账号";
    }
    return error.message;
  }
  return "操作失败，请稍后重试";
}

/** 同父级下 slug 重名时追加 -2 / -3 … */
async function generateUniqueSlug(
  client: { query: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }> },
  tenantId: string,
  parentId: string,
  name: string,
): Promise<string> {
  const base = slugifyDepartmentName(name);
  for (let index = 2; index < 100; index += 1) {
    const candidate = index === 2 ? base : `${base}-${index}`;
    const existing = await client.query(
      `select 1 from departments
        where tenant_id = $1 and parent_id = $2 and slug = $3
        limit 1`,
      [tenantId, parentId, candidate],
    );
    if (existing.rows.length === 0) {
      return candidate;
    }
  }
  return `${base}-${Date.now()}`;
}

export async function createDepartment(formData: FormData): Promise<void> {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  const name = readText(formData, "name");
  const parentId = readText(formData, "parentId");

  assertName(name, "部门名称");
  if (!parentId) {
    throw new Error("请选择上级部门");
  }

  const departmentId = randomUUID();

  await withUserContext(context, async (client) => {
    // 页面数据过期（例如数据库已重置）时，旧 parentId 会直接触发 RLS 失败，这里先给出可读提示
    const parent = await client.query("select id from departments where id = $1", [parentId]);
    if (parent.rows.length === 0) {
      throw new Error("上级部门已失效，请刷新页面后重试");
    }

    await requireContextPermission(client, context, "org:manage", {
      kind: "department",
      id: parentId,
      departmentId: parentId,
    });

    const slug = await generateUniqueSlug(client, context.tenantId, parentId, name);

    // 不使用 RETURNING：新部门尚未进入闭包，RETURNING 会触发 SELECT 策略
    try {
      await client.query(
        `insert into departments (id, tenant_id, parent_id, name, slug, sort_order)
         values ($1, $2, $3, $4, $5,
                 coalesce((select max(sort_order) + 1 from departments where parent_id = $3), 0))`,
        [departmentId, context.tenantId, parentId, name, slug],
      );
    } catch (error) {
      if ((error as { code?: string }).code === "42501") {
        throw new Error("无权限在该上级部门下新建部门");
      }
      throw error;
    }

    await auditInTx(client, context, {
      actorUserId: context.userId,
      departmentId,
      action: "department.created",
      targetType: "department",
      targetId: departmentId,
      payload: { name, slug, parentId },
    });
  });

  revalidateOrganization();
}

export async function updateDepartment(formData: FormData): Promise<void> {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  const departmentId = readText(formData, "departmentId");
  const name = readText(formData, "name");

  if (!departmentId) {
    throw new Error("部门 ID 缺失");
  }
  assertName(name, "部门名称");

  await withUserContext(context, async (client) => {
    const target = await client.query<{ parent_id: string | null }>(
      "select parent_id from departments where id = $1",
      [departmentId],
    );
    if (target.rows.length === 0) {
      throw new Error("部门不存在或无权限修改");
    }

    await requireContextPermission(client, context, "org:manage", {
      kind: "department",
      id: departmentId,
      departmentId,
    });

    if (target.rows[0].parent_id === null) {
      throw new Error("根节点「老板」是系统控制权入口，不可改名");
    }

    // slug 是内部标识，改名不重建，避免历史引用失效
    const updated = await client.query("update departments set name = $1 where id = $2", [
      name,
      departmentId,
    ]);

    if (updated.rowCount === 0) {
      throw new Error("部门不存在或无权限修改");
    }

    await auditInTx(client, context, {
      actorUserId: context.userId,
      departmentId,
      action: "department.updated",
      targetType: "department",
      targetId: departmentId,
      payload: { name },
    });
  });

  revalidateOrganization();
}

/** 删除部门：由客户端二次确认后调用，删除前仍需保证部门下没有子部门与成员 */
export async function deleteDepartment(
  departmentId: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!departmentId) {
    return { ok: false, message: "部门 ID 缺失" };
  }

  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    await withUserContext(context, async (client) => {
      const target = await client.query<{ parent_id: string | null; name: string }>(
        "select parent_id, name from departments where id = $1",
        [departmentId],
      );
      const department = target.rows[0];
      if (!department) {
        throw new Error("部门不存在或无权限删除");
      }

      await requireContextPermission(client, context, "org:manage", {
        kind: "department",
        id: departmentId,
        departmentId,
      });

      if (department.parent_id === null) {
        throw new Error("根节点为系统控制权入口，不可删除");
      }

      try {
        const deleted = await client.query("delete from departments where id = $1", [departmentId]);
        if (deleted.rowCount === 0) {
          throw new Error("无权限删除该部门");
        }
      } catch (error) {
        if ((error as { code?: string }).code === "23503") {
          throw new Error("该部门下还有子部门或成员，请先清空后再删除");
        }
        throw error;
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: "department.deleted",
        targetType: "department",
        targetId: departmentId,
        payload: { name: department.name },
      });
    });

    revalidateOrganization();
    return { ok: true };
  } catch (error) {
    return { ok: false, message: toActionMessage(error) };
  }
}

export async function addMember(
  formData: FormData,
): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  try {
    const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  const departmentId = readText(formData, "departmentId");
  const name = readText(formData, "name");
  const phone = normalizePhone(readText(formData, "phone"));
  const emailInput = readText(formData, "email");
  const email = emailInput ? normalizeEmail(emailInput) : null;
  const employeeNoInput = readText(formData, "employeeNo");
  const hireDateInput = readText(formData, "hireDate");
  const birthdayInput = readText(formData, "birthday");
  const position = readText(formData, "position");
  const accessLevel = readText(formData, "accessLevel");

  if (!departmentId) {
    throw new Error("请选择所属部门");
  }
  if (!name || name.length > 40) {
    throw new Error("姓名必填且不超过 40 字符");
  }
  if (position.length > 40) {
    throw new Error("岗位/职位不超过 40 字符");
  }
  if (employeeNoInput.length > 32) {
    throw new Error("工号不超过 32 字符");
  }
  const hireDate = normalizeDate(hireDateInput, "入职日期");
  const birthday = normalizeDate(birthdayInput, "生日");
  // 岗位为 HR 主字段；title 同步保存，兼容组织架构与审批中心的既有展示
  const title = position || "成员";
  if (!ACCESS_LEVELS.includes(accessLevel as (typeof ACCESS_LEVELS)[number])) {
    throw new Error("权限等级非法");
  }

  await withUserContext(context, async (client) => {
    const department = await client.query<{ id: string; name: string }>(
      "select id, name from departments where id = $1",
      [departmentId],
    );
    if (department.rows.length === 0) {
      throw new Error("所属部门已失效，请刷新页面后重试");
    }
    const departmentName = department.rows[0].name;

    await requireContextPermission(client, context, "member:manage", {
      kind: "membership",
      departmentId,
    });

    // 新增 L1 / L2 属于调整权限等级，必须单独校验（v1 仅 L1 通过）；
    // L1 是根账号载具，额外要求保护区能力 protected:root_account
    if (accessLevel !== "L3") {
      await requireContextPermission(client, context, "member:level", {
        kind: "membership",
        departmentId,
      });
    }
    if (accessLevel === "L1") {
      const actor = await resolveContextPermissions(client, context);
      requireProtectedCapability(actor, "protected:root_account");
    }

    // users 已启用 RLS：按手机号复用既有人员必须走 SECURITY DEFINER，
    // 否则跨部门人员在写入任用之前对当前角色不可见，会撞唯一索引。
    const ensured = await client.query<{ id: string }>(
      "select app.ensure_user($1, $2, $3, $4::date) as id",
      [name, phone, email, birthday],
    );
    const userId: string = ensured.rows[0].id;

    // 交接中（pending_removal）的任用同样占用唯一索引：提前给出明确提示，
    // 避免交接单与新建任用并存，也避免被误读为普通重复添加。
    const liveMembership = await client.query<{ status: string }>(
      `select status::text as status
         from memberships
        where user_id = $1
          and department_id = $2
          and status <> 'removed'`,
      [userId, departmentId],
    );
    if (liveMembership.rows.length > 0) {
      throw new Error(
        liveMembership.rows[0].status === "pending_removal"
          ? "该成员在此部门的任用正在交接中，请先完成或撤销移交后再添加"
          : "该成员已在此部门有有效任用",
      );
    }

    const employeeNo = employeeNoInput || (await nextEmployeeNo(client));
    let membershipId: string;
    try {
      const inserted = await client.query<{ id: string }>(
        `insert into memberships
           (tenant_id, user_id, department_id, title, employee_no, hire_date, position, access_level)
         values ($1, $2, $3, $4, $5, $6::date, $7, $8)
         returning id`,
        [
          context.tenantId,
          userId,
          departmentId,
          title,
          employeeNo,
          hireDate,
          position || null,
          accessLevel,
        ],
      );
      membershipId = inserted.rows[0].id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        if ((error as { constraint?: string }).constraint === "memberships_tenant_employee_no_unique") {
          throw new Error("该工号已被占用，请更换后重试");
        }
        throw new Error("该成员已在此部门有有效任用");
      }
      if ((error as { code?: string }).code === "42501") {
        throw new Error("无权限在该部门添加成员");
      }
      throw error;
    }

    // 必须在任用写入之后再绑定邮箱：user_email_identities 的 RLS 以目标用户的
    // 在岗任用判定可见性，新成员此时才刚具备第一个任用。
    if (email) {
      const identityOwner = await client.query<{ user_id: string }>(
        "select user_id from user_email_identities where tenant_id = $1 and email = $2",
        [context.tenantId, email],
      );
      if (identityOwner.rows.length > 0 && identityOwner.rows[0].user_id !== userId) {
        throw new Error("该邮箱已绑定其他成员");
      }

      const emailOwner = await client.query<{ id: string | null }>(
        "select app.user_id_by_email($1) as id",
        [email],
      );
      if (emailOwner.rows[0]?.id && emailOwner.rows[0].id !== userId) {
        throw new Error("该邮箱已被其他账号使用");
      }

      if (identityOwner.rows.length === 0) {
        // 首个邮箱自动成为默认主邮箱，保证「默认发件箱」始终有值
        await client.query(
          `insert into user_email_identities (tenant_id, user_id, email, is_primary)
           values ($1, $2, $3,
                   not exists (select 1 from user_email_identities where user_id = $2))
           on conflict do nothing`,
          [context.tenantId, userId, email],
        );
      }

      await client.query("update users set email = coalesce(email, $1) where id = $2", [
        email,
        userId,
      ]);
    }

    await auditInTx(client, context, {
      actorUserId: context.userId,
      departmentId,
      action: "membership.created",
      targetType: "membership",
      targetId: membershipId,
      payload: {
        departmentId,
        departmentName,
        userId,
        phone,
        email,
        title,
        employeeNo,
        hireDate,
        position,
        accessLevel,
      },
    });
    });

    revalidateOrganization();
    return { ok: true, message: "员工已添加" };
  } catch (error) {
    return { ok: false, message: toActionMessage(error) };
  }
}

/** 员工管理行内编辑：只改基础行政资料（姓名 / 手机 / 部门 / 工号 / 入职日期 / 生日 / 岗位），不涉及权限开关 */
export async function updateMemberBasics(input: {
  membershipId: string;
  name: string;
  phone: string;
  departmentId: string;
  employeeNo: string;
  hireDate: string;
  birthday: string;
  position: string;
  managerUserId: string;
}): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const name = input.name.trim();
    const position = input.position.trim();
    const employeeNo = input.employeeNo.trim();
    const managerUserId = input.managerUserId.trim();
    const phone = normalizePhone(input.phone);
    if (!name || name.length > 40) {
      throw new Error("姓名必填且不超过 40 字符");
    }
    if (position.length > 40) {
      throw new Error("岗位/职位不超过 40 字符");
    }
    if (employeeNo.length > 32) {
      throw new Error("工号不超过 32 字符");
    }
    if (!input.departmentId) {
      throw new Error("请选择所属部门");
    }
    const hireDate = normalizeDate(input.hireDate, "入职日期");
    const birthday = normalizeDate(input.birthday, "生日");
    const title = position || "成员";

    await withUserContext(context, async (client) => {
      const current = await client.query<{
        department_id: string;
        department_name: string;
        user_id: string;
        member_name: string | null;
      }>(
        `select m.department_id, d.name as department_name, m.user_id, u.name as member_name
           from memberships m
           join departments d on d.id = m.department_id
           join users u on u.id = m.user_id
          where m.id = $1
            and m.status = 'active'`,
        [input.membershipId],
      );
      const row = current.rows[0];
      if (!row) {
        throw new Error("成员任用不存在或已失效");
      }

      await requireContextPermission(client, context, "member:manage", {
        kind: "membership",
        id: input.membershipId,
        departmentId: row.department_id,
      });
      if (input.departmentId !== row.department_id) {
        await requireContextPermission(client, context, "member:manage", {
          kind: "department",
          id: input.departmentId,
          departmentId: input.departmentId,
        });
      }

      try {
        await client.query(
          "update users set name = $1, phone = $2, birthday = coalesce($4::date, birthday) where id = $3",
          [name, phone, row.user_id, birthday],
        );
      } catch (error) {
        if ((error as { code?: string }).code === "23505") {
          throw new Error("该手机号已被其他账号使用");
        }
        throw error;
      }

      // 汇报线：一人一主管，由 L1 维护；空字符串表示清除
      if (managerUserId) {
        if (managerUserId === row.user_id) {
          throw new Error("直属主管不能是本人");
        }
        const manager = await client.query(
          "select 1 from memberships where user_id = $1 and tenant_id = $2 and status = 'active'",
          [managerUserId, context.tenantId],
        );
        if (manager.rowCount === 0) {
          throw new Error("直属主管必须是本租户在岗成员");
        }
        const cycle = await client.query<{ cycle: boolean }>(
          "select $1 = any(app.manager_subtree_user_ids($2)) as cycle",
          [row.user_id, managerUserId],
        );
        if (cycle.rows[0]?.cycle) {
          throw new Error("不能把该成员的下级设为其主管");
        }
      }
      await client.query(
        "update users set manager_user_id = nullif($1, '')::uuid where id = $2",
        [managerUserId, row.user_id],
      );

      // 复用数据库函数：仅 L1 可改所属部门；岗位 / 工号 / 入职日期走 HR 档案函数
      await client.query("select app.update_membership_profile($1, null, $2, null)", [
        input.membershipId,
        input.departmentId,
      ]);
      try {
        await client.query("select app.update_member_hr_profile($1, $2, $3::date, $4)", [
          input.membershipId,
          employeeNo,
          hireDate,
          position,
        ]);
      } catch (error) {
        if ((error as { code?: string }).code === "23505") {
          throw new Error("该工号已被占用，请更换后重试");
        }
        throw error;
      }

      const targetDepartment = await client.query<{ name: string }>(
        "select name from departments where id = $1",
        [input.departmentId],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: input.departmentId,
        action: "member.basics_updated",
        targetType: "membership",
        targetId: input.membershipId,
        payload: {
          memberName: name,
          departmentName: targetDepartment.rows[0]?.name ?? null,
          previousDepartmentName: row.department_name,
          employeeNo,
          hireDate,
          birthday,
          position,
          managerUserId: managerUserId || null,
        },
      });
    });

    revalidateOrganization();
    return { ok: true, message: "员工资料已更新" };
  } catch (error) {
    return { ok: false, message: toActionMessage(error) };
  }
}

/**
 * 调整成员权限等级：仅 L1（member:level）。
 * 等级变化会切换到对应默认模板，因此同时清空专用模板并递增权限版本，
 * 避免沿用与新等级不匹配的模板（例如 fd 的越限权限）。
 */
export async function updateMemberLevel(input: {
  membershipId: string;
  level: string;
}): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  try {
    const membershipId = String(input?.membershipId ?? "").trim();
    const level = String(input?.level ?? "").trim();
    if (!membershipId) {
      throw new Error("成员任用缺失");
    }
    if (!ACCESS_LEVELS.includes(level as (typeof ACCESS_LEVELS)[number])) {
      throw new Error("权限等级非法");
    }

    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const result = await withUserContext(context, async (client) => {
      const rows = await client.query<{
        user_id: string;
        department_id: string;
        department_name: string;
        access_level: (typeof ACCESS_LEVELS)[number];
        member_name: string | null;
        phone: string | null;
      }>(
        `select m.user_id, m.department_id, d.name as department_name,
                m.access_level, u.name as member_name, u.phone
           from memberships m
           join departments d on d.id = m.department_id
           join users u on u.id = m.user_id
          where m.id = $1
            and m.status = 'active'`,
        [membershipId],
      );
      const target = rows.rows[0];
      if (!target) {
        throw new Error("成员任用不存在或已失效");
      }
      if (target.access_level === level) {
        return { changed: false as const, previousLevel: target.access_level };
      }

      await requireContextPermission(client, context, "member:level", {
        kind: "membership",
        id: membershipId,
        departmentId: target.department_id,
      });
      if (level === "L1") {
        const actor = await resolveContextPermissions(client, context);
        requireProtectedCapability(actor, "protected:root_account");
      }

      await client.query("select app.update_membership_profile($1, null, null, $2)", [
        membershipId,
        level,
      ]);
      const version = await client.query<{ version: string | number }>(
        "select app.bump_permission_revision($1) as version",
        [target.user_id],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: target.department_id,
        action: "permission.member_level_updated",
        targetType: "membership",
        targetId: membershipId,
        payload: {
          targetName: target.member_name,
          targetPhone: target.phone,
          departmentName: target.department_name,
          previousLevel: target.access_level,
          level,
          version: Number(version.rows[0]?.version ?? 0),
        },
      });

      return { changed: true as const, previousLevel: target.access_level };
    });

    if (!result.changed) {
      return { ok: true, message: "等级未变化" };
    }
    revalidateOrganization();
    revalidatePath("/", "layout");
    return { ok: true, message: `已将等级从 ${result.previousLevel} 调整为 ${level}` };
  } catch (error) {
    return { ok: false, message: toActionMessage(error) };
  }
}

export type RemoveMemberResult =
  | { ok: true; reassigned: number }
  | {
      ok: false;
      code?: "PENDING_APPROVALS";
      pendingCount?: number;
      message: string;
    };

/**
 * 移出成员：只做软删除（status = 'removed'）。
 * 停用前必须处理该成员的待审批单据：未指定转交人时返回 PENDING_APPROVALS 供前端二次确认，
 * 指定转交人后先把待处理审批单转交，再执行移出，避免审批流悬挂。
 */
export async function removeMember(
  membershipId: string,
  options?: { reassignToUserId?: string },
): Promise<RemoveMemberResult> {
  if (!membershipId) {
    return { ok: false, message: "任用 ID 缺失" };
  }

  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const outcome = await withUserContext(context, async (client) => {
      const target = await client.query<{ department_id: string; user_id: string }>(
        "select department_id, user_id from memberships where id = $1 and status = 'active'",
        [membershipId],
      );
      if (target.rows.length === 0) {
        throw new Error("成员任用不存在或已失效");
      }
      const targetUserId = target.rows[0].user_id;

      await requireContextPermission(client, context, "member:manage", {
        kind: "membership",
        id: membershipId,
        departmentId: target.rows[0].department_id,
      });

      // 移出前预检：仍有运行中的工作或未改派资产时，走交接审批而不是直接移出
      const blockerRows = await client.query<{ blockers: MemberBlockers }>(
        "select app.membership_blockers($1) as blockers",
        [membershipId],
      );
      const blockers = blockerRows.rows[0]?.blockers;
      if (
        blockers &&
        (blockers.open_work > 0 ||
          blockers.assets > 0 ||
          blockers.crm_accounts > 0 ||
          blockers.quotes > 0 ||
          blockers.contracts > 0 ||
          blockers.sample_shipments > 0 ||
          blockers.reminders > 0)
      ) {
        throw new Error(
          `该成员还有${describeBlockers(blockers)}未交接，请到「组织架构」Tab 使用「交接并移出」发起审批`,
        );
      }

      // 审批流悬挂保护：存在待处理单据时必须先指定转交人
      const pending = await listPendingApprovals(
        client,
        context.tenantId,
        targetUserId,
        membershipId,
      );
      const reassignTo = options?.reassignToUserId?.trim() ?? "";
      if (pending.length > 0 && !reassignTo) {
        return { kind: "blocked" as const, pendingCount: pending.length, reassigned: 0 };
      }

      let reassigned = 0;
      if (pending.length > 0) {
        if (reassignTo === targetUserId) {
          throw new Error("转交人不能是即将停用的成员");
        }
        const transferred = await client.query<{ count: number | string }>(
          "select app.reassign_pending_approvals($1, $2) as count",
          [targetUserId, reassignTo],
        );
        reassigned = Number(transferred.rows[0]?.count ?? 0);
        await auditInTx(client, context, {
          actorUserId: context.userId,
          departmentId: target.rows[0].department_id,
          action: "approval.reassigned",
          targetType: "user",
          targetId: targetUserId,
          payload: {
            fromUserId: targetUserId,
            toUserId: reassignTo,
            count: reassigned,
          },
        });
      }

      const infoResult = await client.query<{
        department_id: string;
        department_name: string;
        title: string;
        member_name: string | null;
        member_phone: string | null;
      }>(
        `select m.department_id, d.name as department_name, m.title,
                u.name as member_name, u.phone as member_phone
           from memberships m
           join departments d on d.id = m.department_id
           join users u on u.id = m.user_id
          where m.id = $1 and m.status = 'active'`,
        [membershipId],
      );
      const info = infoResult.rows[0];

      await client.query("select app.remove_membership($1)", [membershipId]);
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: info?.department_id ?? null,
        action: "membership.removed",
        targetType: "membership",
        targetId: membershipId,
        payload: {
          softDelete: true,
          departmentName: info?.department_name ?? null,
          title: info?.title ?? null,
          memberName: info?.member_name ?? null,
          memberPhone: info?.member_phone ?? null,
          reassignedApprovals: reassigned,
        },
      });

      return { kind: "removed" as const, pendingCount: pending.length, reassigned };
    });

    if (outcome.kind === "blocked") {
      return {
        ok: false,
        code: "PENDING_APPROVALS",
        pendingCount: outcome.pendingCount,
        message: `该成员还有 ${outcome.pendingCount} 条待处理审批单，请先指定转交人再停用`,
      };
    }

    revalidateOrganization();
    revalidatePath("/me/approvals");
    return { ok: true, reassigned: outcome.reassigned };
  } catch (error) {
    return { ok: false, message: toActionMessage(error) };
  }
}

/** 停用前预检：该成员名下是否存在待处理审批单，用于前端二次确认与转交引导 */
export async function checkMemberPendingApprovals(membershipId: string): Promise<
  | {
      ok: true;
      count: number;
      items: Array<{ id: string; type: string; createdAt: string }>;
    }
  | { ok: false; message: string }
> {
  if (!membershipId) {
    return { ok: false, message: "任用 ID 缺失" };
  }

  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    return await withUserContext(context, async (client) => {
      const target = await client.query<{ department_id: string; user_id: string }>(
        "select department_id, user_id from memberships where id = $1 and status = 'active'",
        [membershipId],
      );
      if (target.rows.length === 0) {
        return { ok: false as const, message: "成员任用不存在或已失效" };
      }

      await requireContextPermission(client, context, "member:manage", {
        kind: "membership",
        id: membershipId,
        departmentId: target.rows[0].department_id,
      });

      const pending = await listPendingApprovals(
        client,
        context.tenantId,
        target.rows[0].user_id,
        membershipId,
      );

      return {
        ok: true as const,
        count: pending.length,
        items: pending.map((item) => ({
          id: item.id,
          type: item.type,
          createdAt: item.created_at.toISOString(),
        })),
      };
    });
  } catch (error) {
    return { ok: false, message: toActionMessage(error) };
  }
}

/** 交接分配：按资产类别指定接收人；客户与报价要求接收人仍在原部门 */
export interface HandoverAssignment {
  assetType: string;
  toUserId: string;
}

/** 客户、报价、合同、寄样与提醒的可见性或写入依赖部门，接收人必须仍在原部门 */
const DEPARTMENT_BOUND_ASSET_TYPES = new Set([
  "crm_account",
  "quote",
  "contract",
  "sample_shipment",
  "reminder",
]);

/**
 * 有资产的成员移出：按类别指定接收人后生成审批单。
 * 提交后成员立即进入 pending_removal（无法登录），由 L1 在审批中心通过后正式停用。
 */
export async function requestMemberRemoval(
  membershipId: string,
  assignments: HandoverAssignment[],
): Promise<{ ok: true; approvalId: string } | { ok: false; message: string }> {
  if (!membershipId) {
    return { ok: false, message: "任用 ID 缺失" };
  }
  if (!Array.isArray(assignments) || assignments.length === 0) {
    return { ok: false, message: "请为需要交接的类别选择接收人" };
  }

  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const approvalId = await withUserContext(context, async (client) => {
      const target = await client.query<{
        department_id: string;
        department_name: string;
        user_id: string;
        member_name: string | null;
      }>(
        `select m.department_id, d.name as department_name, m.user_id, u.name as member_name
           from memberships m
           join departments d on d.id = m.department_id
           join users u on u.id = m.user_id
          where m.id = $1 and m.status = 'active'`,
        [membershipId],
      );
      const info = target.rows[0];
      if (!info) {
        throw new Error("成员任用不存在或已失效");
      }

      await requireContextPermission(client, context, "member:manage", {
        kind: "membership",
        id: membershipId,
        departmentId: info.department_id,
      });

      // 审批流悬挂保护：先处理该成员的待处理审批单，再发起离职交接
      const pendingApprovals = await listPendingApprovals(
        client,
        context.tenantId,
        info.user_id,
        membershipId,
      );
      if (pendingApprovals.length > 0) {
        throw new Error("该成员还有待处理审批单，请先在「员工管理」中指定转交人后再发起交接");
      }

      const assets = await listHandoverAssets(client, info.user_id);
      if (assets.length === 0) {
        throw new Error("该成员没有需要交接的资产，请直接移出");
      }

      // 类别级分配：每个出现过的资产类别必须且只能指定一个接收人
      const assetsByType = new Map<string, HandoverAsset[]>();
      for (const asset of assets) {
        const bucket = assetsByType.get(asset.assetType) ?? [];
        bucket.push(asset);
        assetsByType.set(asset.assetType, bucket);
      }
      const recipientByType = new Map<string, string>();
      for (const item of assignments) {
        if (!item.assetType || !item.toUserId) {
          throw new Error("请为全部类别选择接收人");
        }
        if (recipientByType.has(item.assetType)) {
          throw new Error("同一类别只能选择一个接收人");
        }
        recipientByType.set(item.assetType, item.toUserId);
      }
      if (
        recipientByType.size !== assetsByType.size ||
        [...assetsByType.keys()].some((assetType) => !recipientByType.has(assetType))
      ) {
        throw new Error("交接资产已变化，请刷新后重试");
      }

      const recipientIds = [...new Set(recipientByType.values())];
      if (recipientIds.includes(info.user_id)) {
        throw new Error("接收人不能是即将移出的成员");
      }

      const recipientRows = await client.query<{ user_id: string; department_id: string }>(
        `select user_id, department_id from memberships
          where user_id = any($1::uuid[]) and status = 'active'`,
        [recipientIds],
      );
      const departmentsByUser = new Map<string, Set<string>>();
      for (const row of recipientRows.rows) {
        const bucket = departmentsByUser.get(row.user_id) ?? new Set<string>();
        bucket.add(row.department_id);
        departmentsByUser.set(row.user_id, bucket);
      }
      for (const recipientId of recipientIds) {
        const departments = departmentsByUser.get(recipientId);
        if (!departments || departments.size === 0) {
          throw new Error("接收人没有有效任用，请重新选择");
        }
      }
      for (const [assetType, recipientId] of recipientByType) {
        if (!DEPARTMENT_BOUND_ASSET_TYPES.has(assetType)) {
          continue;
        }
        if (!departmentsByUser.get(recipientId)?.has(info.department_id)) {
          throw new Error("客户、报价、合同、寄样与提醒只能交接给同部门的在职成员");
        }
      }

      const normalized = assets.map((asset) => ({
        assetType: asset.assetType,
        assetId: asset.assetId,
        toUserId: recipientByType.get(asset.assetType)!,
      }));

      const created = await client.query<{ approval_id: string }>(
        "select app.create_membership_removal_request($1, $2::jsonb) as approval_id",
        [membershipId, JSON.stringify(normalized)],
      );
      const newApprovalId = created.rows[0]?.approval_id;
      if (!newApprovalId) {
        throw new Error("审批单创建失败，请稍后重试");
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: info.department_id,
        action: "membership.removal_requested",
        targetType: "membership",
        targetId: membershipId,
        payload: {
          approvalId: newApprovalId,
          departmentName: info.department_name,
          memberName: info.member_name,
          assetCount: normalized.length,
          categories: Object.fromEntries(
            [...assetsByType].map(([assetType, list]) => [assetType, list.length]),
          ),
        },
      });

      return newApprovalId;
    });

    revalidateOrganization();
    revalidatePath("/me/approvals");
    return { ok: true, approvalId };
  } catch (error) {
    return { ok: false, message: toActionMessage(error) };
  }
}

/** 移出前预检：返回该成员运行中的工作与按类型分组的待交接资产，供客户端提前拦截并提示改派 */
export async function checkMemberBlockers(
  membershipId: string,
): Promise<
  | {
      ok: true;
      openWork: number;
      assets: number;
      groups: Array<{ assetType: string; label: string; count: number }>;
    }
  | { ok: false; message: string }
> {
  if (!membershipId) {
    return { ok: false, message: "任用 ID 缺失" };
  }

  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const result = await withUserContext(context, async (client) => {
      const target = await client.query<{ department_id: string; user_id: string }>(
        "select department_id, user_id from memberships where id = $1",
        [membershipId],
      );
      if (target.rows.length === 0) {
        throw new Error("成员任用不存在或已失效");
      }

      await requireContextPermission(client, context, "member:view", {
        kind: "membership",
        id: membershipId,
        departmentId: target.rows[0].department_id,
        ownerUserId: target.rows[0].user_id,
      });

      const blockerRows = await client.query<{ blockers: MemberBlockers }>(
        "select app.membership_blockers($1) as blockers",
        [membershipId],
      );
      const blockers = blockerRows.rows[0]?.blockers ?? {
        open_work: 0,
        assets: 0,
        crm_accounts: 0,
        quotes: 0,
        contracts: 0,
        sample_shipments: 0,
        reminders: 0,
      };
      const assets = await listHandoverAssets(client, target.rows[0].user_id);
      return { blockers, assets };
    });

    return {
      ok: true,
      openWork: result.blockers.open_work ?? 0,
      assets: result.assets.length,
      groups: groupHandoverAssets(result.assets),
    };
  } catch (error) {
    return { ok: false, message: toActionMessage(error) };
  }
}

/** 重新激活已停用成员：status 从 removed 恢复为 active，同样不做任何物理删除 */
export async function restoreMember(
  membershipId: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!membershipId) {
    return { ok: false, message: "任用 ID 缺失" };
  }

  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    await withUserContext(context, async (client) => {
      const infoResult = await client.query<{
        department_id: string;
        department_name: string;
        title: string;
        member_name: string | null;
      }>(
        `select m.department_id, d.name as department_name, m.title, u.name as member_name
           from memberships m
           join departments d on d.id = m.department_id
           join users u on u.id = m.user_id
          where m.id = $1 and m.status = 'removed'`,
        [membershipId],
      );
      const info = infoResult.rows[0];
      if (!info) {
        throw new Error("成员任用不存在或已失效");
      }

      await requireContextPermission(client, context, "member:manage", {
        kind: "membership",
        id: membershipId,
        departmentId: info.department_id,
      });

      await client.query("select app.restore_membership($1)", [membershipId]);
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: info?.department_id ?? null,
        action: "membership.restored",
        targetType: "membership",
        targetId: membershipId,
        payload: {
          departmentName: info?.department_name ?? null,
          title: info?.title ?? null,
          memberName: info?.member_name ?? null,
        },
      });
    });

    revalidateOrganization();
    return { ok: true };
  } catch (error) {
    return { ok: false, message: toActionMessage(error) };
  }
}

/**
 * 拖拽排序：把 draggedId 移到同一上级下 targetId 的前面。
 * 只调整同级顺序，不改变上级关系；根节点「老板」不可参与排序。
 */
export async function reorderDepartments(
  draggedId: string,
  targetId: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!draggedId || !targetId || draggedId === targetId) {
    return { ok: true };
  }

  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    await withUserContext(context, async (client) => {
      const nodes = await client.query<{ id: string; parent_id: string | null; name: string }>(
        "select id, parent_id, name from departments where id = any($1::uuid[])",
        [[draggedId, targetId]],
      );
      const dragged = nodes.rows.find((row) => row.id === draggedId);
      const target = nodes.rows.find((row) => row.id === targetId);
      if (!dragged || !target) {
        throw new Error("部门不存在或无权限调整");
      }
      if (dragged.parent_id === null) {
        throw new Error("根节点「老板」不可调整顺序");
      }
      if (dragged.parent_id !== target.parent_id) {
        throw new Error("只能在同一上级部门下调整顺序");
      }

      await requireContextPermission(client, context, "org:manage", {
        kind: "department",
        id: draggedId,
        departmentId: draggedId,
      });

      const siblings = await client.query<{ id: string }>(
        `select id from departments
          where parent_id = $1
          order by sort_order, created_at`,
        [dragged.parent_id],
      );
      const currentOrder = siblings.rows.map((row) => row.id);
      const nextOrder = currentOrder.filter((id) => id !== draggedId);
      const targetIndex = nextOrder.indexOf(targetId);
      if (targetIndex < 0) {
        throw new Error("目标部门不在同一上级下");
      }
      nextOrder.splice(targetIndex, 0, draggedId);

      // 只更新位置实际变化的部门，避免无意义的行更新与闭包重建
      const changed = nextOrder
        .map((id, index) => ({ id, order: index }))
        .filter((item) => currentOrder[item.order] !== item.id);
      if (changed.length === 0) {
        return;
      }

      await client.query(
        `update departments d
            set sort_order = v.ord
           from unnest($1::uuid[], $2::int[]) as v(id, ord)
          where d.id = v.id`,
        [changed.map((item) => item.id), changed.map((item) => item.order)],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: dragged.parent_id,
        action: "department.reordered",
        targetType: "department",
        targetId: draggedId,
        payload: {
          beforeDepartmentId: targetId,
          beforeName: target.name,
          departmentName: dragged.name,
        },
      });
    });

    revalidateOrganization();
    return { ok: true };
  } catch (error) {
    return { ok: false, message: toActionMessage(error) };
  }
}

/** 拖拽换部门：成员任用从原部门移动到目标部门，由数据库函数校验权限 */
export async function moveMember(
  membershipId: string,
  targetDepartmentId: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!membershipId || !targetDepartmentId) {
    return { ok: false, message: "成员或目标部门参数缺失" };
  }

  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    await withUserContext(context, async (client) => {
      const current = await client.query<{
        department_id: string;
        department_name: string;
        member_name: string | null;
      }>(
        `select m.department_id, d.name as department_name, u.name as member_name
           from memberships m
           join departments d on d.id = m.department_id
           join users u on u.id = m.user_id
          where m.id = $1 and m.status = 'active'`,
        [membershipId],
      );
      if (current.rows.length === 0) {
        throw new Error("成员任用不存在或已失效");
      }

      const fromDepartmentId = current.rows[0].department_id;
      if (fromDepartmentId === targetDepartmentId) {
        return;
      }

      await requireContextPermission(client, context, "member:manage", {
        kind: "membership",
        id: membershipId,
        departmentId: fromDepartmentId,
      });

      const targetResult = await client.query<{ name: string }>(
        "select name from departments where id = $1",
        [targetDepartmentId],
      );
      const targetName = targetResult.rows[0]?.name ?? null;
      if (!targetName) {
        throw new Error("目标部门不存在或无权访问");
      }

      await requireContextPermission(client, context, "member:manage", {
        kind: "department",
        id: targetDepartmentId,
        departmentId: targetDepartmentId,
      });

      await client.query("select app.move_membership($1, $2)", [
        membershipId,
        targetDepartmentId,
      ]);

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: targetDepartmentId,
        action: "membership.moved",
        targetType: "membership",
        targetId: membershipId,
        payload: {
          fromDepartmentId,
          fromName: current.rows[0].department_name,
          toDepartmentId: targetDepartmentId,
          toName: targetName,
          memberName: current.rows[0].member_name,
        },
      });
    });

    revalidateOrganization();
    return { ok: true };
  } catch (error) {
    return { ok: false, message: toActionMessage(error) };
  }
}

// ---------------------------------------------------------------------------
// P2-2 组织调整影响预览
// 移动成员前，按真实数据算出「权限 / 数据范围」会怎么变；只读，不写库、不写审计。
// ---------------------------------------------------------------------------

/** 依赖部门基准的作用域：部门或部门子树一旦变化，这些授权实际生效范围也会跟着变 */
const DEPT_DEPENDENT_SCOPES = new Set(["DEPT", "DEPT_TREE"]);

type LevelText = "L1" | "L2" | "L3";

export interface MoveImpactDept {
  id: string;
  name: string;
  parentName: string | null;
  /** 本部门在岗人数 */
  headcount: number;
  /** 含子部门在岗人数 */
  subtreeHeadcount: number;
}

export interface MoveImpactModule {
  key: string;
  nameZh: string;
  count: number;
}

export interface MemberMoveImpact {
  memberName: string;
  level: LevelText;
  from: MoveImpactDept;
  to: MoveImpactDept;
  templateName: string | null;
  /** 是否套用了专用角色模板（false 表示跟随等级默认模板） */
  customTemplate: boolean;
  /** 角色模板中作用域为部门 / 部门子树的节点数 */
  deptScopedTemplateNodes: number;
  /** 个人覆盖中作用域为部门 / 部门子树的节点数 */
  deptScopedPersonalNodes: number;
  /** 个人覆盖中全租户 / 仅本人的节点数（不随部门变化） */
  unaffectedPersonalNodes: number;
  /** 受影响节点按模块汇总 */
  modules: MoveImpactModule[];
  /** L1 为全租户，无需模拟；其余等级给出基于 RLS 的前后可见计数 */
  visibility: {
    accountsBefore: number;
    accountsAfter: number;
    cardsBefore: number;
    cardsAfter: number;
  } | null;
  /** 单资源分享数量：指向具体资源，不随部门迁移 */
  shares: number;
  deptExceptions: Array<{
    domain: string;
    capability: string;
    count: number;
    includesTarget: boolean;
  }>;
}

export type MemberMoveImpactResult =
  | { ok: true; impact: MemberMoveImpact }
  | { ok: false; message: string };

function toUuidArrayValue(ids: string[]): string {
  return `{${ids.join(",")}}`;
}

async function loadImpactDepartment(
  client: PoolClient,
  departmentId: string,
): Promise<MoveImpactDept | null> {
  const { rows } = await client.query<{
    id: string;
    name: string;
    parent_name: string | null;
    headcount: number;
    subtree_headcount: number;
  }>(
    `select d.id, d.name, p.name as parent_name,
            (select count(*)::int from memberships m
              where m.department_id = d.id and m.status = 'active') as headcount,
            (select count(*)::int from memberships m
              where m.department_id = any(app.department_subtree_ids(d.id))
                and m.status = 'active') as subtree_headcount
       from departments d
       left join departments p on p.id = d.parent_id
      where d.id = $1`,
    [departmentId],
  );
  const row = rows[0];
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    name: row.name,
    parentName: row.parent_name,
    headcount: row.headcount,
    subtreeHeadcount: row.subtree_headcount,
  };
}

/**
 * 影响预览：移动成员前展示「组织规模 / 按部门生效的授权 / 数据可见范围」的变化。
 * 可见计数在同一事务内把 RLS 上下文临时切到目标成员身份，用完立即恢复管理员上下文。
 */
export async function previewMemberMove(
  membershipId: string,
  targetDepartmentId: string,
): Promise<MemberMoveImpactResult> {
  if (!membershipId || !targetDepartmentId) {
    return { ok: false, message: "成员或目标部门参数缺失" };
  }

  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const impact = await withUserContext(context, async (client) => {
      const current = await client.query<{
        department_id: string;
        user_id: string;
        access_level: LevelText;
        role_template_key: string | null;
        member_name: string | null;
        member_phone: string | null;
      }>(
        `select m.department_id, m.user_id, m.access_level, m.role_template_key,
                u.name as member_name, u.phone as member_phone
           from memberships m
           join users u on u.id = m.user_id
          where m.id = $1 and m.status = 'active'`,
        [membershipId],
      );
      const row = current.rows[0];
      if (!row) {
        throw new Error("成员任用不存在或已失效");
      }
      if (row.department_id === targetDepartmentId) {
        throw new Error("目标部门与原部门相同");
      }

      await requireContextPermission(client, context, "member:manage", {
        kind: "membership",
        id: membershipId,
        departmentId: row.department_id,
      });
      await requireContextPermission(client, context, "member:manage", {
        kind: "department",
        id: targetDepartmentId,
        departmentId: targetDepartmentId,
      });

      const from = await loadImpactDepartment(client, row.department_id);
      const to = await loadImpactDepartment(client, targetDepartmentId);
      if (!from || !to) {
        throw new Error("部门不存在或无权访问");
      }

      const templateId = row.role_template_key ?? row.access_level.toLowerCase();
      const template = await client.query<{ name: string }>(
        "select name from role_templates where id = $1",
        [templateId],
      );
      const templateGrants = await client.query<{ permission_key: string; scope_type: string }>(
        "select permission_key, scope_type from role_template_grants where template_id = $1",
        [templateId],
      );
      const personalGrants = await client.query<{ permission_key: string; scope_type: string }>(
        `select permission_key, scope_type
           from user_permission_grants
          where tenant_id = $1 and user_id = $2
            and (expires_at is null or expires_at > now())`,
        [context.tenantId, row.user_id],
      );

      const affectedKeys = new Set<string>();
      let deptScopedTemplateNodes = 0;
      let deptScopedPersonalNodes = 0;
      let unaffectedPersonalNodes = 0;

      for (const grant of templateGrants.rows) {
        if (!DEPT_DEPENDENT_SCOPES.has(grant.scope_type)) {
          continue;
        }
        deptScopedTemplateNodes += 1;
        if (isPermissionKey(grant.permission_key)) {
          affectedKeys.add(grant.permission_key);
        }
      }
      for (const grant of personalGrants.rows) {
        if (DEPT_DEPENDENT_SCOPES.has(grant.scope_type)) {
          deptScopedPersonalNodes += 1;
          if (isPermissionKey(grant.permission_key)) {
            affectedKeys.add(grant.permission_key);
          }
        } else {
          unaffectedPersonalNodes += 1;
        }
      }

      const moduleCounts = new Map<string, { nameZh: string; count: number }>();
      for (const key of affectedKeys) {
        const node = getPermissionNode(key as Parameters<typeof getPermissionNode>[0]);
        const module = getPermissionModule(node.module);
        const bucket = moduleCounts.get(module.key) ?? { nameZh: module.nameZh, count: 0 };
        bucket.count += 1;
        moduleCounts.set(module.key, bucket);
      }
      const modules = [...moduleCounts.entries()]
        .map(([key, value]) => ({ key, nameZh: value.nameZh, count: value.count }))
        .sort((left, right) => right.count - left.count || left.nameZh.localeCompare(right.nameZh, "zh-CN"));

      let visibility: MemberMoveImpact["visibility"] = null;
      if (row.access_level !== "L1") {
        const original = {
          userId: context.userId,
          level: context.accessLevel ?? "",
          departmentIds: context.departmentIds,
          activeDepartmentId: context.activeDepartmentId ?? "",
        };
        const countVisible = async (departmentId: string) => {
          await client.query(
            `select set_config('app.user_id', $1, true),
                    set_config('app.access_level', $2, true),
                    set_config('app.department_ids', $3, true),
                    set_config('app.active_department_id', $4, true)`,
            [row.user_id, row.access_level, toUuidArrayValue([departmentId]), departmentId],
          );
          const counted = await client.query<{ accounts: number; cards: number }>(
            `select (select count(*)::int from crm_accounts) as accounts,
                    (select count(*)::int from knowledge_cards) as cards`,
          );
          return counted.rows[0] ?? { accounts: 0, cards: 0 };
        };

        try {
          const before = await countVisible(row.department_id);
          const after = await countVisible(targetDepartmentId);
          visibility = {
            accountsBefore: before.accounts,
            accountsAfter: after.accounts,
            cardsBefore: before.cards,
            cardsAfter: after.cards,
          };
        } finally {
          // 该事务后续查询必须回到管理员身份，不能继续用被预览成员的作用域
          await client.query(
            `select set_config('app.user_id', $1, true),
                    set_config('app.access_level', $2, true),
                    set_config('app.department_ids', $3, true),
                    set_config('app.active_department_id', $4, true)`,
            [
              original.userId,
              original.level,
              toUuidArrayValue(original.departmentIds),
              original.activeDepartmentId,
            ],
          );
        }
      }

      const shares = await client.query<{ count: number }>(
        `select count(*)::int as count
           from resource_shares
          where tenant_id = $1 and grantee_user_id = $2
            and (valid_until is null or valid_until > now())`,
        [context.tenantId, row.user_id],
      );

      const exceptions = await client.query<{
        domain: string;
        capability: string;
        refs: string[];
      }>(
        `select domain, capability, scope_refs as refs
           from data_scope_grants
          where tenant_id = $1 and grantee_user_id = $2
            and scope_type = 'DEPARTMENTS'
            and (valid_until is null or valid_until > now())`,
        [context.tenantId, row.user_id],
      );

      return {
        memberName: row.member_name?.trim() || row.member_phone || "未命名成员",
        level: row.access_level,
        from,
        to,
        templateName: template.rows[0]?.name ?? null,
        customTemplate: row.role_template_key !== null,
        deptScopedTemplateNodes,
        deptScopedPersonalNodes,
        unaffectedPersonalNodes,
        modules,
        visibility,
        shares: shares.rows[0]?.count ?? 0,
        deptExceptions: exceptions.rows.map((item) => ({
          domain: item.domain,
          capability: item.capability,
          count: item.refs.length,
          includesTarget: item.refs.includes(targetDepartmentId),
        })),
      } satisfies MemberMoveImpact;
    });

    return { ok: true, impact };
  } catch (error) {
    return { ok: false, message: toActionMessage(error) };
  }
}
