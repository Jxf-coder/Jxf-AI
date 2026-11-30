import { headers } from "next/headers";

import { Alert } from "@/components/ui/alert";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { getPermissionNode, isPermissionKey } from "@/lib/permissions/catalog";
import { authorize } from "@/lib/permissions/authorize";
import { PERMISSION_SCOPE_LABEL, isPermissionScope } from "@/lib/permissions/scope";
import { resolveContextPermissions } from "@/lib/permissions/server";
import type { ResolvedPermissions } from "@/types/permission";

import { cardPanel, cardPanelTitle } from "@/components/knowledge/tokens";

import { RiskBadge } from "./parts";

interface PersonalGrant {
  key: string;
  scope: string;
  effect: string;
  expiresAt: string | null;
  grantedByName: string | null;
}

interface TeamPermissionRow {
  user_id: string;
  member_name: string;
  member_phone: string | null;
  access_level: string;
  department_id: string;
  department_name: string;
  template_id: string;
  template_name: string | null;
  template_node_count: number;
  personal_grants: PersonalGrant[] | null;
  exception_count: number;
  share_count: number;
}

type LoadResult =
  | { status: "denied" }
  | { status: "error" }
  | { status: "ok"; rows: TeamPermissionRow[] };

function formatExpiry(value: string | null): string {
  if (!value) {
    return "";
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
}

function grantLabel(key: string): string {
  return isPermissionKey(key) ? getPermissionNode(key).nameZh : key;
}

function grantScope(scope: string): string {
  return isPermissionScope(scope) ? PERMISSION_SCOPE_LABEL[scope] : scope;
}

/** P1-5 / D1：L2 的部门权限只读视图（本部门及子部门；例外与共享只给计数） */
export async function TeamPermissionsTab() {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  let result: LoadResult;
  try {
    result = await withUserContext(context, async (client) => {
      let actor: ResolvedPermissions | null = null;
      try {
        actor = await resolveContextPermissions(client, context);
      } catch {
        actor = null;
      }
      if (!actor) {
        return { status: "denied" as const };
      }

      const allowed = authorize(actor, "member:view", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId ?? null,
      }).allowed;
      if (!allowed) {
        return { status: "denied" as const };
      }

      const rows = await client.query<TeamPermissionRow>(
        "select * from app.team_permission_overview()",
      );
      return { status: "ok" as const, rows: rows.rows };
    });
  } catch {
    return <Alert tone="error">部门权限加载失败，请稍后重试。</Alert>;
  }

  if (result.status === "denied") {
    return <Alert tone="warning">当前账号没有查看部门权限的权限。</Alert>;
  }

  if (result.rows.length === 0) {
    return (
      <>
        <Alert tone="info">
          只读视图：范围为当前部门及其子部门；数据范围例外与资源共享仅显示数量。
        </Alert>
        <p className="perm-empty">当前部门及子部门下没有在岗成员。</p>
      </>
    );
  }

  return (
    <>
      <Alert tone="info">
        只读视图：范围为当前部门及其子部门；数据范围例外与资源共享仅显示数量，不展示明细。
      </Alert>

      <div className={cardPanel}>
        <h2 className={cardPanelTitle}>部门成员权限（{result.rows.length}）</h2>
        <p className="hint">「模板 N 项」为该角色模板允许的节点数；展开可查看个人覆盖明细。</p>
        <ul className="audit-list">
          {result.rows.map((row) => {
            const personal = row.personal_grants ?? [];
            return (
              <li className="audit-item" key={row.user_id}>
                <details>
                  <summary className="cursor-pointer">
                    <div className="audit-main">
                      <span className="audit-action">
                        {row.member_name} · {row.access_level}
                      </span>
                      <span className="audit-detail">
                        {row.department_name} · 模板「{row.template_name ?? "等级默认"}」
                        （{row.template_node_count} 项）
                      </span>
                    </div>
                    <div className="audit-meta">
                      <span>个人覆盖 {personal.length}</span>
                      <span>数据例外 {row.exception_count}</span>
                      <span>共享 {row.share_count}</span>
                    </div>
                  </summary>

                  <ul className="audit-list mt-2 pl-4">
                    {personal.length === 0 ? (
                      <li className="audit-item">
                        <span className="audit-detail">无个人覆盖，全部继承角色模板。</span>
                      </li>
                    ) : (
                      personal.map((grant) => {
                        const expiry = formatExpiry(grant.expiresAt);
                        return (
                          <li className="audit-item" key={grant.key}>
                            <div className="audit-main">
                              <span className="audit-action">{grantLabel(grant.key)}</span>
                              <RiskBadge
                                risk={
                                  isPermissionKey(grant.key)
                                    ? getPermissionNode(grant.key).risk
                                    : "low"
                                }
                              />
                              <span className="audit-detail">
                                {grantScope(grant.scope)} ·{" "}
                                {grant.effect === "deny" ? "拒绝" : "允许"}
                                {expiry ? ` · 到期 ${expiry}` : ""}
                                {grant.grantedByName ? ` · 授予人 ${grant.grantedByName}` : ""}
                              </span>
                            </div>
                          </li>
                        );
                      })
                    )}
                  </ul>
                </details>
              </li>
            );
          })}
        </ul>
      </div>
    </>
  );
}
