import { headers } from "next/headers";

import { requireSession } from "@/lib/auth/session";
import {
  auditActionLabel,
  auditCapabilityLabel,
  auditDomainLabel,
  auditScopeTypeLabel,
  auditTargetLabel,
} from "@/lib/audit/labels";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { authorize } from "@/lib/permissions/authorize";
import { resolveContextPermissions } from "@/lib/permissions/server";
import type { ResolvedPermissions } from "@/types/permission";
import { cardPanel } from "@/components/knowledge/tokens";

import { Alert } from "@/components/ui/alert";
import { buttonClassName } from "@/components/ui/button";
import { Pagination } from "@/components/ui/pagination";

import { AuditTypeFilter } from "./AuditTypeFilter";

export const dynamic = "force-dynamic";

/** 审计日志单页条数 */
const AUDIT_PAGE_SIZE = 50;

interface AuditRow {
  id: number;
  action: string;
  target_type: string | null;
  target_id: string | null;
  payload: Record<string, unknown> | null;
  occurred_at: string;
  department_name: string | null;
  actor_name: string | null;
  actor_phone: string | null;
  actor_email: string | null;
  /** 目标为客户档案时带出编号与名称，便于定位到具体档案 */
  target_code: string | null;
  target_name: string | null;
  /** 同一次请求的标识：批量导入等同动作事件按此折叠展示 */
  request_id: string | null;
}

function text(payload: Record<string, unknown> | null, key: string): string | null {
  const value = payload?.[key];
  return typeof value === "string" && value.trim() ? value : null;
}

function flag(payload: Record<string, unknown> | null, key: string): boolean {
  return payload?.[key] === true;
}

/** 客户档案引用：优先「名称（编号）」，缺一回落，再缺返回 null */
function accountRef(row: AuditRow): string | null {
  const name = row.target_name?.trim();
  const code = row.target_code?.trim();
  if (name && code) {
    return `${name}（${code}）`;
  }
  return name || code || null;
}

/** 同一次请求 + 同一动作的连续事件折叠为一组（如批量导入） */
interface AuditGroup {
  key: string;
  row: AuditRow;
  rows: AuditRow[];
}

function foldAuditRows(rows: AuditRow[]): AuditGroup[] {
  const groups: AuditGroup[] = [];
  for (const row of rows) {
    const last = groups[groups.length - 1];
    if (
      last &&
      row.request_id &&
      last.row.request_id === row.request_id &&
      last.row.action === row.action
    ) {
      last.rows.push(row);
      continue;
    }
    groups.push({ key: `${row.request_id ?? "single"}-${row.id}`, row, rows: [row] });
  }
  return groups;
}

/** 批次大小：取导入时写入的 payload.batchSize，旧数据没有则回退本页条数 */
function batchSizeOf(rows: AuditRow[]): number | null {
  for (const row of rows) {
    const value = row.payload?.batchSize;
    if (typeof value === "number" && value > 0) {
      return value;
    }
  }
  return null;
}

/** 折叠行的档案编号列表，用于一眼看到涉及哪些档案 */
function codesOf(rows: AuditRow[]): string[] {
  return rows
    .map((row) => row.target_code ?? text(row.payload, "code") ?? row.target_name)
    .filter((value): value is string => Boolean(value));
}

/**
 * 展示用时间：默认截断到秒（YYYY-MM-DD HH:mm:ss），
 * title 仍保留含毫秒与时区的完整 ISO 时间戳，便于高频排查。
 */
function splitAuditTime(value: string): { display: string; full: string } {
  const full = value || "";
  const display =
    full.length >= 19 && full.includes("T")
      ? `${full.slice(0, 10)} ${full.slice(11, 19)}`
      : full;
  return { display, full };
}

function describeAudit(row: AuditRow): { label: string; detail: string } {
  const payload = row.payload;
  const account = accountRef(row);
  switch (row.action) {
    case "department.created":
      return { label: "新增部门", detail: text(payload, "name") ?? "—" };
    case "department.updated":
      return { label: "修改部门名称", detail: text(payload, "name") ?? "—" };
    case "department.deleted":
      return { label: "删除部门", detail: text(payload, "name") ?? "—" };
    case "department.reordered": {
      const name = text(payload, "departmentName");
      const before = text(payload, "beforeName");
      return {
        label: "调整部门顺序",
        detail: name && before ? `「${name}」移到「${before}」前方` : "同级顺序调整",
      };
    }
    case "membership.created": {
      const parts = [text(payload, "title"), text(payload, "accessLevel")].filter(Boolean);
      const department = text(payload, "departmentName");
      return {
        label: "新增成员",
        detail: [department, ...parts].filter(Boolean).join(" · ") || "—",
      };
    }
    case "membership.removed": {
      const name = text(payload, "memberName") ?? "成员";
      const department = text(payload, "departmentName");
      return {
        label: "移出成员",
        detail: department ? `${name} · ${department}（已停用，可恢复）` : `${name}（已停用，可恢复）`,
      };
    }
    case "membership.restored": {
      const name = text(payload, "memberName") ?? "成员";
      const department = text(payload, "departmentName");
      return {
        label: "恢复成员",
        detail: department ? `${name} · ${department}` : name,
      };
    }
    case "membership.moved": {
      const name = text(payload, "memberName") ?? "成员";
      const from = text(payload, "fromName");
      const to = text(payload, "toName");
      return {
        label: "调整成员部门",
        detail: from && to ? `${name}：${from} → ${to}` : name,
      };
    }
    case "profile.core_updated": {
      const changes: string[] = [];
      if (flag(payload, "nameChanged")) {
        changes.push("姓名");
      }
      if (flag(payload, "phoneChanged")) {
        changes.push("手机号");
      }
      if (flag(payload, "avatarChanged")) {
        changes.push("头像");
      }
      return {
        label: "修改个人资料",
        detail: changes.length > 0 ? changes.join("、") : "资料保存",
      };
    }
    case "profile.email_added":
      return { label: "添加邮箱", detail: text(payload, "email") ?? "—" };
    case "profile.birthday_updated":
      return { label: "修改生日", detail: text(payload, "birthday") ?? "已清空" };
    case "profile.primary_email_changed":
      return { label: "切换默认主邮箱", detail: text(payload, "email") ?? "—" };
    case "profile.email_removed":
      return { label: "解绑邮箱", detail: text(payload, "email") ?? "—" };
    case "profile.membership_updated": {
      const changes: string[] = [];
      const previousTitle = text(payload, "previousTitle");
      const title = text(payload, "title");
      if (previousTitle !== title) {
        changes.push(`岗位 ${previousTitle ?? "—"} → ${title ?? "—"}`);
      }
      const previousLevel = text(payload, "previousAccessLevel");
      const level = text(payload, "accessLevel");
      if (previousLevel && level && previousLevel !== level) {
        changes.push(`等级 ${previousLevel} → ${level}`);
      }
      if (text(payload, "previousDepartmentId") !== text(payload, "departmentId")) {
        const department = text(payload, "departmentName");
        changes.push(department ? `所属部门 → ${department}` : "调整所属部门");
      }
      const isPermissionChange = previousLevel !== level && Boolean(level);
      return {
        label: isPermissionChange ? "权限变更" : "组织与岗位变更",
        detail: changes.join("；") || "无实质变化",
      };
    }
    case "member.basics_updated": {
      const parts = [
        text(payload, "memberName"),
        text(payload, "employeeNo"),
        text(payload, "position"),
      ].filter(Boolean);
      return { label: "修改员工资料", detail: parts.join(" · ") || "—" };
    }
    case "approval.reassigned":
      return {
        label: "转交待处理审批单",
        detail: `${String(payload?.count ?? 0)} 条`,
      };
    case "permission.template_updated":
      return {
        label: "修改角色模板",
        detail: `${text(payload, "level") ?? "—"} · ${String(payload?.count ?? 0)} 项`,
      };
    case "permission.member_grants_updated":
      return {
        label: "修改成员授权",
        detail: `${text(payload, "targetName") ?? "成员"} · ${String(payload?.count ?? 0)} 项`,
      };
    case "permission.member_grants_reset":
      return {
        label: "恢复默认权限",
        detail: text(payload, "targetName") ?? "成员",
      };
    case "membership.removal_requested": {
      const name = text(payload, "memberName") ?? "成员";
      const department = text(payload, "departmentName");
      const assetCount = Number(payload?.assetCount ?? 0);
      return {
        label: "发起离职交接",
        detail: `${department ? `${name} · ${department}` : name} · ${assetCount} 项资产`,
      };
    }
    case "approval.approved":
    case "approval.rejected":
    case "approval.cancelled": {
      const name = text(payload, "memberName") ?? "成员";
      const reason = text(payload, "reason");
      const label =
        row.action === "approval.approved"
          ? "通过交接审批"
          : row.action === "approval.rejected"
            ? "驳回交接审批"
            : "撤回交接申请";
      return {
        label,
        detail: reason ? `${name} · ${reason}` : name,
      };
    }
    case "auth.login":
      return { label: "登录工作台", detail: "—" };
    case "permission.resource_shared": {
      const detail = [
        account ?? text(payload, "accountName") ?? auditTargetLabel(row.target_type),
        text(payload, "granteeName"),
        auditCapabilityLabel(text(payload, "capability")),
      ]
        .filter((item) => item && item !== "—")
        .join(" · ");
      return { label: "共享客户资源", detail: detail || "—" };
    }
    case "permission.resource_unshared": {
      const detail = [
        account ?? auditTargetLabel(row.target_type),
        text(payload, "granteeName") ?? "成员",
        auditCapabilityLabel(text(payload, "capability")),
      ]
        .filter((item) => item !== "—")
        .join(" · ");
      return {
        label: row.target_type === "mail_account" ? "撤销邮箱共享" : "撤销共享客户资源",
        detail: detail || "—",
      };
    }
    case "permission.scope_grant_created": {
      const detail = [
        text(payload, "granteeName") ?? "成员",
        auditDomainLabel(text(payload, "domain")),
        auditScopeTypeLabel(text(payload, "scopeType")),
        auditCapabilityLabel(text(payload, "capability")),
      ]
        .filter((item) => item !== "—")
        .join(" · ");
      return { label: "新增数据范围例外", detail: detail || "—" };
    }
    case "permission.scope_grant_revoked": {
      const detail = [
        auditDomainLabel(text(payload, "domain")),
        auditCapabilityLabel(text(payload, "capability")),
      ]
        .filter((item) => item !== "—")
        .join(" · ");
      return { label: "撤销数据范围例外", detail: detail || "—" };
    }
    case "crm.pool.claimed":
      return { label: "领用公共池客户", detail: account ?? "客户档案" };
    case "crm.pool.claim_requested":
      return { label: "提交领用申请", detail: account ?? "客户档案" };
    case "crm.pool.claim_approved":
      return { label: "审批通过领用", detail: account ?? "客户档案" };
    case "crm.pool.claim_rejected":
      return { label: "驳回领用申请", detail: account ?? "客户档案" };
    case "crm.pool.released":
      return { label: "客户置入公共池", detail: account ?? "客户档案" };
    case "crm.pool.assigned":
      return { label: "分配客户", detail: account ?? "客户档案" };
    case "crm.pool.key_confirmed": {
      const detail = [account, text(payload, "reason")].filter(Boolean).join(" · ");
      return { label: "确认重点客户", detail: detail || "—" };
    }
    case "crm.pool.key_downgraded": {
      const detail = [account, text(payload, "reason")].filter(Boolean).join(" · ");
      return { label: "重点客户降级", detail: detail || "—" };
    }
    case "crm.account.merged": {
      const sourceCode = text(payload, "sourceCode");
      return {
        label: "合并客户档案",
        detail: sourceCode ? `${sourceCode} → ${account ?? "客户档案"}` : account ?? "客户档案",
      };
    }
    default:
      return {
        label: auditActionLabel(row.action),
        detail: account ?? auditTargetLabel(row.target_type),
      };
  }
}

/** 审计日志：按权限可见范围展示最近 200 条组织、成员、资料与权限变更 */
export async function AuditTab({
  logType = "all",
  order = "desc",
  page: requestedPage = 1,
}: {
  logType?: "all" | "permission" | "system";
  order?: "asc" | "desc";
  /** 页码：由 URL ?page= 决定，单页 50 条 */
  page?: number;
}) {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  const direction = order === "asc" ? "asc" : "desc";

  const data = await withUserContext(context, async (client) => {
    let actor: ResolvedPermissions | null = null;
    try {
      actor = await resolveContextPermissions(client, context);
    } catch {
      actor = null;
    }

    const canReadAudit = actor ? authorize(actor, "audit:read").allowed : false;
    if (!canReadAudit) {
      return { canReadAudit, rows: [] as AuditRow[], total: 0, page: 1, pageCount: 1 };
    }

    const counted = await client.query<{ total: number }>(
      `select count(*)::int as total
         from audit_events a
        where (
          $1::text = 'all'
          or ($1::text = 'permission' and a.action like 'permission.%')
          or ($1::text = 'system' and a.action not like 'permission.%')
        )`,
      [logType],
    );
    const total = counted.rows[0]?.total ?? 0;
    const pageCount = Math.max(1, Math.ceil(total / AUDIT_PAGE_SIZE));
    const page = Math.min(Math.max(1, Math.floor(requestedPage) || 1), pageCount);

    const result = await client.query<AuditRow>(
      `select a.id, a.action, a.target_type, a.target_id, a.payload, a.request_id,
              ca.code as target_code, ca.name as target_name,
              to_char(
                a.created_at at time zone 'Asia/Shanghai',
                'YYYY-MM-DD"T"HH24:MI:SS.MS'
              ) || '+08:00' as occurred_at,
              d.name as department_name,
              u.name as actor_name, u.phone as actor_phone, u.email as actor_email
         from audit_events a
         left join departments d on d.id = a.department_id
         left join users u on u.id = a.actor_user_id
         left join crm_accounts ca
                on a.target_type = 'crm_account' and ca.id = a.target_id
        where (
          $1::text = 'all'
          or ($1::text = 'permission' and a.action like 'permission.%')
          or ($1::text = 'system' and a.action not like 'permission.%')
        )
        order by a.created_at ${direction}, a.id ${direction}
        limit $2 offset $3`,
      [logType, AUDIT_PAGE_SIZE, (page - 1) * AUDIT_PAGE_SIZE],
    );
    return { canReadAudit, rows: result.rows, total, page, pageCount };
  });

  const scopeText = !data.canReadAudit
    ? "无权限"
    : context.accessLevel === "L1"
      ? "全部成员的操作"
      : context.accessLevel === "L2"
        ? "本人 + 本部门及下级部门的操作"
        : "无可见范围";

  /** 服务端分页：保留当前筛选与排序，仅切换页码 */
  function pageHref(target: number): string {
    const search = new URLSearchParams({ tab: "audit", type: logType, order });
    if (target > 1) {
      search.set("page", String(target));
    }
    return `/admin/permissions?${search.toString()}`;
  }

  return (
    <div>
      <div className="audit-toolbar">
        <p className="hint">当前可见范围：{scopeText}</p>
        <div className="approval-actions">
          {data.canReadAudit ? (
            <>
              <a
                className={buttonClassName("ghost")}
                href={`/api/audit/export?type=${logType}&format=csv`}
              >
                导出 CSV
              </a>
              <a
                className={buttonClassName("ghost")}
                href={`/api/audit/export?type=${logType}&format=jsonl`}
              >
                导出 JSONL
              </a>
            </>
          ) : null}
          <AuditTypeFilter type={logType} order={order} />
        </div>
      </div>

      {!data.canReadAudit ? (
        <Alert tone="warning">无权查看审计日志：当前账号缺少「查看审计日志」权限。</Alert>
      ) : null}

      <div className={cardPanel}>
        {data.rows.length === 0 ? (
          <p className="hint">暂无可见审计记录。</p>
        ) : (
          <ul className="audit-list">
            {foldAuditRows(data.rows).map((group) => {
              const first = group.row;
              const { label, detail } = describeAudit(first);
              const time = splitAuditTime(first.occurred_at);
              const actor =
                first.actor_name || first.actor_phone || first.actor_email || "系统";
              const meta = (
                <div className="audit-meta">
                  <span>{actor}</span>
                  <span className="audit-dept">{first.department_name ?? "全局"}</span>
                  <time dateTime={time.full} title={time.full}>
                    {time.display}
                  </time>
                </div>
              );

              if (group.rows.length === 1) {
                return (
                  <li className="audit-item" key={group.key}>
                    <div className="audit-main">
                      <span className="audit-action" title={first.action}>
                        {label}
                      </span>
                      <span className="audit-detail">{detail}</span>
                    </div>
                    {meta}
                  </li>
                );
              }

              const batch = batchSizeOf(group.rows);
              const batchText =
                batch && batch > group.rows.length
                  ? `本批 ${batch} 条（本页 ${group.rows.length} 条）`
                  : `本批 ${group.rows.length} 条`;
              const codes = codesOf(group.rows);
              const shownCodes = codes.slice(0, 6);
              const codeText =
                shownCodes.length > 0
                  ? ` · ${shownCodes.join("、")}${codes.length > shownCodes.length ? " …" : ""}`
                  : "";
              return (
                <li className="audit-item" key={group.key}>
                  <div className="min-w-0 flex-1">
                    <details>
                      <summary className="cursor-pointer">
                        <div className="audit-main">
                          <span className="audit-action" title={first.action}>
                            {label}
                          </span>
                          <span className="audit-detail">
                            {batchText}
                            {codeText}
                          </span>
                        </div>
                      </summary>
                      <ul className="audit-list mt-2 pl-4">
                        {group.rows.map((row) => {
                          const rowTime = splitAuditTime(row.occurred_at);
                          const line = row.payload?.line;
                          const ref = accountRef(row) ?? text(row.payload, "code") ?? "—";
                          return (
                            <li className="audit-item" key={row.id}>
                              <div className="audit-main">
                                <span className="audit-detail">
                                  {typeof line === "number" ? `第 ${line} 行 · ` : ""}
                                  {ref}
                                </span>
                              </div>
                              <div className="audit-meta">
                                <time dateTime={rowTime.full} title={rowTime.full}>
                                  {rowTime.display}
                                </time>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </details>
                  </div>
                  {meta}
                </li>
              );
            })}
          </ul>
        )}
        {data.canReadAudit && data.pageCount > 1 ? (
          <Pagination
            className="mt-4"
            page={data.page}
            pageCount={data.pageCount}
            summary={`共 ${data.total} 条`}
            prevHref={data.page > 1 ? pageHref(data.page - 1) : undefined}
            nextHref={data.page < data.pageCount ? pageHref(data.page + 1) : undefined}
          />
        ) : null}
        <p className="hint">
          按时间{order === "asc" ? "正序" : "倒序"}每页展示 50 条；同一次请求的批量操作（如批量导入）
          折叠为一条，点击可展开逐条明细。更早记录可用上方导出按范围获取。
          审计只追加，留存默认 365 天，由运维执行 <code>npm run audit:prune</code> 清理。
        </p>
      </div>
    </div>
  );
}
