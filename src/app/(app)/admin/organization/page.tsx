import { headers } from "next/headers";
import Link from "next/link";

import { Button, buttonClassName } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Tabs } from "@/components/ui/tabs";
import {
  cardPanel,
  cardPanelDivider,
  cardPanelTitle,
  formLabel,
  formStack,
  input,
} from "@/components/knowledge/tokens";
import { Alert } from "@/components/ui/alert";
import { requireSession } from "@/lib/auth/session";
import { listCompanyLetterheads, type CompanyLetterhead } from "@/lib/crm/letterheads";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { authorize } from "@/lib/permissions/authorize";
import { resolveContextPermissions } from "@/lib/permissions/server";
import type { ResolvedPermissions } from "@/types/permission";

import { CompanySettingsTab } from "./CompanySettingsTab";
import { MembersTab, type MemberTableRow } from "./MembersTab";
import { OrgTree, type OrgDepartment, type OrgMember } from "./OrgTree";
import { createDepartment, updateDepartment } from "./actions";

export const dynamic = "force-dynamic";

type TabKey = "tree" | "members" | "company";

interface MemberListRow {
  membership_id: string;
  user_id: string;
  department_id: string;
  department_name: string;
  access_level: "L1" | "L2" | "L3";
  title: string;
  employee_no: string | null;
  hire_date: Date | string | null;
  position: string | null;
  birthday: Date | string | null;
  manager_user_id: string | null;
  status: "active" | "removed";
  removed_at: Date | null;
  name: string | null;
  phone: string | null;
  email: string | null;
}

/** pg 的 date 可能以字符串或 Date 返回，统一规范成 YYYY-MM-DD */
function toDateOnly(value: Date | string | null): string | null {
  if (!value) {
    return null;
  }
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  return value.slice(0, 10);
}

const DATE_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export default async function OrganizationPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; status?: string; dept?: string; q?: string }>;
}) {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);
  const params = await searchParams;
  const tab: TabKey =
    params.tab === "members" ? "members" : params.tab === "company" ? "company" : "tree";

  const data = await withUserContext(context, async (client) => {
    let actor: ResolvedPermissions | null = null;
    try {
      actor = await resolveContextPermissions(client, context);
    } catch {
      actor = null;
    }

    const canViewOrg = actor ? authorize(actor, "org:view").allowed : false;
    const canManageOrg = actor ? authorize(actor, "org:manage").allowed : false;
    const canManageMembers = actor ? authorize(actor, "member:manage").allowed : false;
    const canChangeLevel = actor ? authorize(actor, "member:level").allowed : false;

    if (!actor || !canViewOrg) {
      return {
        canViewOrg,
        canManageOrg,
        canManageMembers,
        canChangeLevel,
        departments: [] as OrgDepartment[],
        activeMembers: [] as OrgMember[],
        memberRows: [] as MemberTableRow[],
        letterheads: [] as CompanyLetterhead[],
      };
    }

    const departments = await client.query<OrgDepartment>(
      "select id, parent_id, name, sort_order from departments order by sort_order, created_at",
    );
    const activeMembers = await client.query<OrgMember>(
      `select m.id, m.user_id, m.department_id, m.access_level, m.title,
              u.email, u.phone, u.name
         from memberships m
         join users u on u.id = m.user_id
        where m.status = 'active'
        order by m.created_at`,
    );

    // 员工管理需要全量数据（含已停用）；仅具备管理成员权限时查询离职账号
    const listRows = canManageMembers
      ? await client.query<MemberListRow>(
          `select m.id as membership_id, m.user_id, m.department_id,
                  d.name as department_name, m.access_level, m.title, m.status, m.removed_at,
                  m.employee_no, m.hire_date, m.position,
                  u.name, u.phone, u.email, u.birthday, u.manager_user_id
             from memberships m
             join departments d on d.id = m.department_id
             join users u on u.id = m.user_id
            where m.status in ('active', 'removed')
            order by (m.status = 'active') desc, d.name, m.created_at`,
        )
      : { rows: [] as MemberListRow[] };

    const memberRows: MemberTableRow[] = listRows.rows.map((row) => ({
      membershipId: row.membership_id,
      userId: row.user_id,
      name: row.name ?? "",
      phone: row.phone ?? "",
      email: row.email,
      departmentId: row.department_id,
      departmentName: row.department_name,
      title: row.title,
      employeeNo: row.employee_no ?? "",
      hireDate: toDateOnly(row.hire_date),
      birthday: toDateOnly(row.birthday),
      position: row.position ?? "",
      managerUserId: row.manager_user_id ?? "",
      level: row.access_level,
      status: row.status,
      removedAt: row.removed_at ? DATE_FORMATTER.format(row.removed_at) : null,
    }));

    // 企业抬头库：租户级基础资料，读取接口统一走 lib/crm/letterheads（仅企业设置 Tab 需要）
    const letterheads =
      canViewOrg && tab === "company"
        ? await listCompanyLetterheads(client, context.tenantId)
        : ([] as CompanyLetterhead[]);

    return {
      canViewOrg,
      canManageOrg,
      canManageMembers,
      canChangeLevel,
      departments: departments.rows,
      activeMembers: activeMembers.rows,
      memberRows,
      letterheads,
    };
  });

  const rootDepartments = data.departments.filter(
    (department) =>
      department.parent_id === null ||
      !data.departments.some((candidate) => candidate.id === department.parent_id),
  );
  const defaultParentId = rootDepartments[0]?.id ?? "";
  const orderedDepartments = [
    ...data.departments.filter((department) => department.parent_id === null),
    ...data.departments.filter((department) => department.parent_id !== null),
  ];
  const manageableDepartments = orderedDepartments.filter(
    (department) => department.parent_id !== null,
  );

  const initialStatus: "active" | "removed" | "all" =
    params.status === "removed" || params.status === "all" ? params.status : "active";
  const requestedDepartment = params.dept;
  const initialDepartmentId =
    requestedDepartment && data.departments.some((department) => department.id === requestedDepartment)
      ? requestedDepartment
      : "all";
  const initialSearch = typeof params.q === "string" ? params.q.slice(0, 80) : "";

  return (
    <section>
      <header className="section-header">
        <div>
          <h1 className="section-title">组织架构</h1>
          <p className="section-subtitle">
            部门是数据权限与知识库隔离的物理边界 · 当前身份：{session.email || session.name} ·
            等级 {context.accessLevel ?? "无"} · 当前部门 {context.activeDepartmentName ?? "无"}
          </p>
        </div>
        <Link className={buttonClassName("secondary")} href="/admin/permissions">
          我的权限
        </Link>
      </header>

      <Tabs
        variant="perm"
        ariaLabel="组织架构"
        value={tab}
        items={[
          { key: "tree", label: "组织架构", href: "/admin/organization" },
          { key: "members", label: "员工管理", href: "/admin/organization?tab=members" },
          { key: "company", label: "企业设置", href: "/admin/organization?tab=company" },
        ]}
      />

      <div className="perm-tab-body">
        {!context.accessLevel ? (
          <Alert tone="warning">
            当前账号没有任何有效任用。按 fail-closed 规则，以下查询结果全部为 0 行。
          </Alert>
        ) : null}

        {!data.canViewOrg ? (
          <Alert tone="warning">
            无权查看组织架构：当前账号缺少「查看组织架构」权限。
          </Alert>
        ) : null}

        {tab === "members" ? (
          data.canManageMembers ? (
            <MembersTab
              rows={data.memberRows}
              departments={data.departments.map((department) => ({
                id: department.id,
                name: department.name,
              }))}
              canManageMembers={data.canManageMembers}
              canChangeLevel={data.canChangeLevel}
              defaultDepartmentId={defaultParentId}
              initialStatus={initialStatus}
              initialDepartmentId={initialDepartmentId}
              initialSearch={initialSearch}
            />
          ) : (
            <Alert tone="warning">仅具备「管理成员」权限者可进入员工管理。</Alert>
          )
        ) : tab === "company" ? (
          <CompanySettingsTab
            letterheads={data.letterheads}
            canView={data.canViewOrg}
            canManage={data.canManageOrg}
          />
        ) : (
          <>
            <div className={cardPanel}>
              <h2 className={cardPanelTitle}>部门与在职员工</h2>
              {data.departments.length === 0 ? (
                <p className="hint">没有可见部门（可能是权限不足，或尚未创建）。</p>
              ) : (
                <OrgTree departments={data.departments} members={data.activeMembers} />
              )}
            </div>

            <div className="two-column">
              <div className={cardPanel}>
                <h2 className={cardPanelTitle}>新建部门</h2>
                {!data.canManageOrg ? (
                  <p className="hint">需要「管理组织架构」权限。</p>
                ) : (
                  <>
                    <form action={createDepartment} className={formStack}>
                      <label className={formLabel}>
                        上级部门
                        <Select
                          className="form-select-block"
                          name="parentId"
                          required
                          defaultValue={defaultParentId}
                          options={orderedDepartments.map((department) => ({
                            value: department.id,
                            label: department.name,
                          }))}
                        />
                      </label>
                      <label className={formLabel}>
                        部门名称
                        <input
                          name="name"
                          required
                          maxLength={80}
                          placeholder="例如：华东交付组"
                          className={input}
                        />
                      </label>
                      <Button type="submit" className="mt-0.5 justify-self-start">
                        新建部门
                      </Button>
                    </form>

                    <div className={cardPanelDivider} />

                    <h2 className={cardPanelTitle}>管理部门</h2>
                    <form action={updateDepartment} className={formStack}>
                      <label className={formLabel}>
                        选择部门
                        <Select
                          className="form-select-block"
                          name="departmentId"
                          required
                          options={manageableDepartments.map((department) => ({
                            value: department.id,
                            label: department.name,
                          }))}
                        />
                      </label>
                      <label className={formLabel}>
                        新名称
                        <input
                          name="name"
                          required
                          maxLength={80}
                          placeholder="新的部门名称"
                          className={input}
                        />
                      </label>
                      <Button type="submit" variant="secondary" className="mt-0.5 justify-self-start">
                        保存修改
                      </Button>
                    </form>
                    <p className="hint">
                      仅具备「管理组织架构」权限者可新建、改名与删除；根节点「老板」是系统控制权入口，不可改名、不可删除。越权写入会被数据库策略直接拒绝。
                    </p>
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
