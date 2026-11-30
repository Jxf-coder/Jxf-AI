import { headers } from "next/headers";
import Link from "next/link";

import { requireSession } from "@/lib/auth/session";
import {
  auditCapabilityLabel,
  auditDomainLabel,
  auditScopeTypeLabel,
} from "@/lib/audit/labels";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import {
  enabledPermissionModules,
  getPermissionNode,
  isPermissionKey,
  permissionKeysForModule,
} from "@/lib/permissions/catalog";
import { PERMISSION_SCOPE_LABEL } from "@/lib/permissions/scope";
import { resolveContextPermissions } from "@/lib/permissions/server";
import { Badge } from "@/components/ui/badge";
import { TABLE_PRESET_CLASS } from "@/components/ui/table";
import type { PermissionScope, ResolvedPermissions } from "@/types/permission";

import { cardPanel, cardPanelTitle } from "@/components/knowledge/tokens";

interface DepartmentRow {
  id: string;
  name: string;
}

interface TemplateRow {
  id: string;
  name: string;
  beyond_level_ceiling: boolean;
  grant_count: number;
}

interface UserGrantRow {
  permission_key: string;
  scope_type: string;
  effect: string;
  expires_at: Date | null;
  granted_by_name: string | null;
}

interface ScopeExceptionRow {
  id: string;
  domain: string;
  scope_type: string;
  capability: string;
  valid_until: Date | null;
}

interface ResourceShareRow {
  id: string;
  resource_type: string;
  capability: string;
  valid_until: Date | null;
}

const DATE_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function formatValidUntil(value: Date | null): string {
  return value ? DATE_FORMATTER.format(value) : "长期有效";
}

/** 过期授权在运行时会被忽略（resolve.ts 的 expired 判定），这里同步标注，避免误读为仍生效 */
function isExpiredGrant(value: Date | null): boolean {
  return Boolean(value && value.getTime() <= Date.now());
}

const RESOURCE_TYPE_LABEL: Record<string, string> = {
  crm_account: "客户档案",
  mail_account: "邮箱账号",
};

function permissionKeyLabel(key: string): string {
  return isPermissionKey(key) ? getPermissionNode(key).nameZh : key;
}

function scopeLabel(scope: string): string {
  return PERMISSION_SCOPE_LABEL[scope as PermissionScope] ?? scope;
}

/** 我的权限：当前任用的有效权限、SET LOCAL 上下文与可见范围 */
export async function MineTab() {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  const data = await withUserContext(context, async (client) => {
    const result = await client.query<DepartmentRow>(
      "select id, name from departments order by sort_order, created_at",
    );

    let actor: ResolvedPermissions | null = null;
    try {
      actor = await resolveContextPermissions(client, context);
    } catch {
      actor = null;
    }

    const modules = actor
      ? enabledPermissionModules()
          .map((module) => ({
            key: module.key,
            nameZh: module.nameZh,
            nodes: permissionKeysForModule(module.key)
              .filter((key) => actor.grants.has(key))
              .map((key) => ({
                key,
                nameZh: getPermissionNode(key).nameZh,
                scope: PERMISSION_SCOPE_LABEL[actor.grants.get(key) ?? "SELF"],
              })),
          }))
          .filter((module) => module.nodes.length > 0)
      : [];

    // 权限来源：角色模板 / 个性化授权 / 例外授权 / 资源共享（本人在 RLS 内可读自己的记录）
    let template: TemplateRow | null = null;
    if (context.activeMembershipId) {
      const membership = await client.query<{ role_template_key: string | null }>(
        "select role_template_key from memberships where id = $1 and tenant_id = $2",
        [context.activeMembershipId, context.tenantId],
      );
      const templateId =
        membership.rows[0]?.role_template_key ?? (context.accessLevel ?? "L3").toLowerCase();
      const templateResult = await client.query<TemplateRow>(
        `select t.id, t.name, t.beyond_level_ceiling,
                (select count(*)::int from role_template_grants g where g.template_id = t.id) as grant_count
           from role_templates t
          where t.id = $1`,
        [templateId],
      );
      template = templateResult.rows[0] ?? null;
    }

    const userGrants = await client.query<UserGrantRow>(
      `select g.permission_key, g.scope_type, g.effect, g.expires_at,
              coalesce(u.name, u.phone, u.email) as granted_by_name
         from user_permission_grants g
         left join users u on u.id = g.granted_by
        where g.tenant_id = $1 and g.user_id = $2
        order by g.permission_key`,
      [context.tenantId, context.userId],
    );

    const scopeExceptions = await client.query<ScopeExceptionRow>(
      `select id, domain, scope_type, capability, valid_until
         from data_scope_grants
        where tenant_id = $1 and grantee_user_id = $2
        order by created_at desc`,
      [context.tenantId, context.userId],
    );

    const shares = await client.query<ResourceShareRow>(
      `select id, resource_type, capability, valid_until
         from resource_shares
        where tenant_id = $1 and grantee_user_id = $2
        order by created_at desc`,
      [context.tenantId, context.userId],
    );

    return {
      departments: result.rows,
      effectiveModules: modules,
      denies: actor ? [...actor.denies] : [],
      template,
      userGrants: userGrants.rows,
      scopeExceptions: scopeExceptions.rows,
      shares: shares.rows,
    };
  });

  const expiredGrantCount = data.userGrants.filter((grant) => isExpiredGrant(grant.expires_at)).length;

  return (
    <div>
      <div className={cardPanel}>
        <h2 className={cardPanelTitle}>我的有效权限</h2>
        {data.effectiveModules.length === 0 ? (
          <p className="hint">当前没有有效权限（可能是账号没有有效任用）。</p>
        ) : (
          <div className="effective-groups">
            {data.effectiveModules.map((module) => (
              <div className="effective-group" key={module.key}>
                <div className="effective-group-title">{module.nameZh}</div>
                <div className="effective-chips">
                  {module.nodes.map((node) => (
                    <Badge key={node.key}>
                      {node.nameZh} · {node.scope}
                    </Badge>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
        {data.denies.length > 0 ? (
          <p className="hint">显式拒绝：{data.denies.join("、")}</p>
        ) : null}
      </div>

      <div className={cardPanel}>
        <h2 className={cardPanelTitle}>权限来源</h2>
        <dl className="meta-grid">
          <div>
            <div className="meta-label">部门与等级</div>
            <div className="meta-value">
              {context.activeDepartmentName ?? "(empty)"} · {context.accessLevel ?? "(empty)"}
            </div>
          </div>
          <div>
            <div className="meta-label">角色模板</div>
            <div className="meta-value">
              {data.template
                ? `${data.template.name}（${data.template.grant_count} 个节点${
                    data.template.beyond_level_ceiling ? "，可突破等级上限" : ""
                  }）`
                : "未匹配到角色模板"}
            </div>
          </div>
          <div>
            <div className="meta-label">个性化授权</div>
            <div className="meta-value">
              {data.userGrants.length} 条
              {expiredGrantCount > 0 ? `（其中 ${expiredGrantCount} 条已过期，不生效）` : ""}
            </div>
          </div>
          <div>
            <div className="meta-label">数据范围例外</div>
            <div className="meta-value">{data.scopeExceptions.length} 条</div>
          </div>
          <div>
            <div className="meta-label">资源共享</div>
            <div className="meta-value">{data.shares.length} 条</div>
          </div>
        </dl>

        {data.userGrants.length === 0 ? (
          <p className="hint">没有个性化授权，当前权限全部来自角色模板与等级。</p>
        ) : (
          <table className={TABLE_PRESET_CLASS}>
            <thead>
              <tr>
                <th>个性化授权</th>
                <th>作用域</th>
                <th>效果</th>
                <th>到期</th>
                <th>授予人</th>
              </tr>
            </thead>
            <tbody>
              {data.userGrants.map((grant) => (
                <tr key={grant.permission_key}>
                  <td>{permissionKeyLabel(grant.permission_key)}</td>
                  <td>{scopeLabel(grant.scope_type)}</td>
                  <td>{grant.effect === "deny" ? "拒绝" : "允许"}</td>
                  <td>
                    {formatValidUntil(grant.expires_at)}
                    {isExpiredGrant(grant.expires_at) ? "（已过期，不生效）" : ""}
                  </td>
                  <td>{grant.granted_by_name ?? "系统"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {data.scopeExceptions.length > 0 ? (
          <table className={TABLE_PRESET_CLASS}>
            <thead>
              <tr>
                <th>数据范围例外</th>
                <th>范围</th>
                <th>能力</th>
                <th>有效期至</th>
              </tr>
            </thead>
            <tbody>
              {data.scopeExceptions.map((row) => (
                <tr key={row.id}>
                  <td>{auditDomainLabel(row.domain)}</td>
                  <td>{auditScopeTypeLabel(row.scope_type)}</td>
                  <td>{auditCapabilityLabel(row.capability)}</td>
                  <td>{formatValidUntil(row.valid_until)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}

        {data.shares.length > 0 ? (
          <table className={TABLE_PRESET_CLASS}>
            <thead>
              <tr>
                <th>资源共享</th>
                <th>能力</th>
                <th>有效期至</th>
              </tr>
            </thead>
            <tbody>
              {data.shares.map((row) => (
                <tr key={row.id}>
                  <td>{RESOURCE_TYPE_LABEL[row.resource_type] ?? row.resource_type}</td>
                  <td>{auditCapabilityLabel(row.capability)}</td>
                  <td>{formatValidUntil(row.valid_until)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </div>

      <div className={cardPanel}>
        <h2 className={cardPanelTitle}>当前任用（SET LOCAL 注入值）</h2>
        <dl className="meta-grid">
          <div>
            <div className="meta-label">user_id</div>
            <div className="meta-value">{context.userId}</div>
          </div>
          <div>
            <div className="meta-label">tenant_id</div>
            <div className="meta-value">{context.tenantId}</div>
          </div>
          <div>
            <div className="meta-label">active_membership_id</div>
            <div className="meta-value">{context.activeMembershipId ?? "(empty)"}</div>
          </div>
          <div>
            <div className="meta-label">active_department</div>
            <div className="meta-value">
              {context.activeDepartmentName ?? "(empty)"}
              {context.activeDepartmentId ? ` · ${context.activeDepartmentId}` : ""}
            </div>
          </div>
          <div>
            <div className="meta-label">access_level</div>
            <div className="meta-value">{context.accessLevel ?? "(empty)"}</div>
          </div>
          <div>
            <div className="meta-label">permission_version</div>
            <div className="meta-value">{context.permissionVersion}</div>
          </div>
          <div>
            <div className="meta-label">department_ids（RLS 作用域根）</div>
            <div className="meta-value">
              {context.departmentIds.length > 0 ? context.departmentIds.join(", ") : "(empty)"}
            </div>
          </div>
          <div>
            <div className="meta-label">subtree_department_ids</div>
            <div className="meta-value">{context.subtreeDepartmentIds.length} 个部门</div>
          </div>
          <div>
            <div className="meta-label">request_id</div>
            <div className="meta-value">{requestId ?? "-"}</div>
          </div>
        </dl>
        <p className="hint">
          若 access_level 为空、department_ids 为空，所有 RLS 策略都不会命中，查询返回 0
          行。L1 的 department_ids 为全租户部门；L2 / L3 仅当前部门。
        </p>
      </div>

      <div className={cardPanel}>
        <h2 className={cardPanelTitle}>我的有效任用（{context.activeMemberships.length}）</h2>
        {context.activeMemberships.length === 0 ? (
          <p className="hint">没有任何有效任用。</p>
        ) : (
          <table className={TABLE_PRESET_CLASS}>
            <thead>
              <tr>
                <th>部门</th>
                <th>业务岗位</th>
                <th>等级</th>
                <th>当前</th>
              </tr>
            </thead>
            <tbody>
              {context.activeMemberships.map((membership) => (
                <tr key={membership.id}>
                  <td>{membership.departmentName}</td>
                  <td>{membership.title}</td>
                  <td>{membership.level}</td>
                  <td>{membership.id === context.activeMembershipId ? "是" : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className={cardPanel}>
        <h2 className={cardPanelTitle}>可见部门（{data.departments.length}）</h2>
        {data.departments.length === 0 ? (
          <p className="hint">0 行。</p>
        ) : (
          <table className={TABLE_PRESET_CLASS}>
            <thead>
              <tr>
                <th>名称</th>
              </tr>
            </thead>
            <tbody>
              {data.departments.map((department) => (
                <tr key={department.id}>
                  <td>{department.name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className={cardPanel}>
        <h2 className={cardPanelTitle}>相关能力入口</h2>
        <p className="hint">
          以下能力不在本页维护，但同样受权限与作用域约束；进入后按各自规则校验。
        </p>
        <table className={TABLE_PRESET_CLASS}>
          <thead>
            <tr>
              <th>能力</th>
              <th>说明</th>
              <th>入口</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>组织架构与成员任用</td>
              <td>部门归属、职级与岗位调整</td>
              <td>
                <Link className="link-action" href="/admin/organization">
                  前往
                </Link>
              </td>
            </tr>
            <tr>
              <td>数据范围例外</td>
              <td>跨部门或指定成员的例外授权与资源共享</td>
              <td>
                <Link className="link-action" href="/admin/permissions?tab=scope">
                  前往
                </Link>
              </td>
            </tr>
            <tr>
              <td>审计日志</td>
              <td>权限与资料变更记录（需审计读取权限）</td>
              <td>
                <Link className="link-action" href="/admin/permissions?tab=audit">
                  前往
                </Link>
              </td>
            </tr>
            <tr>
              <td>知识共享审批</td>
              <td>知识库文档与知识卡的公司共享申请</td>
              <td>
                <Link className="link-action" href="/knowledge?tab=scout">
                  前往
                </Link>
              </td>
            </tr>
            <tr>
              <td>MCP 令牌</td>
              <td>外部 AI 客户端令牌与可用 scope</td>
              <td>
                <Link className="link-action" href="/settings/mcp">
                  前往
                </Link>
              </td>
            </tr>
            <tr>
              <td>CRM 业务规则</td>
              <td>客户去重、提醒与字段规则</td>
              <td>
                <Link className="link-action" href="/crm/settings">
                  前往
                </Link>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
