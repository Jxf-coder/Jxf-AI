import { headers } from "next/headers";

import { emptyState, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { RemindersClient } from "./RemindersClient";
import { RULE_META, type ReminderRow } from "./meta";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 200;

const STATUS_VALUES = ["open", "acked", "done", "all"];

interface QueryRow {
  id: string;
  rule_key: string;
  target_type: string;
  target_id: string;
  summary: string;
  severity: string;
  status: string;
  due_at: string | null;
  created_at: string;
  assignee_name: string | null;
  interaction_account_id: string | null;
  escalation_level: number;
  escalation_stopped: boolean;
}

function single(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

function reminderHref(row: QueryRow): string {
  if (row.target_type === "customer") {
    return `/crm/archives/${row.target_id}`;
  }
  if (row.target_type === "mail") {
    return "/crm/mail?folder=unreplied";
  }
  if (row.target_type === "receivable") {
    return "/crm/contracts/receivables";
  }
  if (row.target_type === "interaction" && row.interaction_account_id) {
    return `/crm/archives/${row.interaction_account_id}`;
  }
  return "/crm/archives";
}

export default async function RemindersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const statusRaw = single(raw.status);
  const ruleRaw = single(raw.rule);
  const filters = {
    status: STATUS_VALUES.includes(statusRaw) ? statusRaw : "open",
    rule: RULE_META[ruleRaw] ? ruleRaw : "",
  };
  const pageParam = Number(single(raw.page));
  const page = Number.isFinite(pageParam) && pageParam >= 1 ? Math.floor(pageParam) : 1;

  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法查看提醒中心。</div>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    if (!permissions.grants.has("crm:reminder_read")) {
      return {
        canRead: false,
        canManage: false,
        canUrge: false,
        rows: [] as QueryRow[],
        total: 0,
        openCount: 0,
        criticalCount: 0,
        escalatedCount: 0,
        page: 1,
        pageCount: 1,
      };
    }

    const values: unknown[] = [context.tenantId];
    const conditions: string[] = ["r.tenant_id = $1"];
    if (filters.status === "open") {
      // 与顶栏铃铛口径一致：稍后提醒未到点的暂不计入未处理
      conditions.push("r.status in ('open', 'snoozed') and (r.snoozed_until is null or r.snoozed_until <= now())");
    } else if (filters.status !== "all") {
      values.push(filters.status);
      conditions.push(`r.status = $${values.length}`);
    }
    if (filters.rule) {
      values.push(filters.rule);
      conditions.push(`r.rule_key = $${values.length}`);
    }

    const where = conditions.join(" and ");
    // 顶部徽标按全部筛选结果统计，翻页不会让未处理数量跳变
    const counts = await client.query<{
      total: number;
      open_count: number;
      critical_count: number;
      escalated_count: number;
    }>(
      `select count(*)::int as total,
              count(*) filter (
                where r.status in ('open', 'snoozed')
                  and (r.snoozed_until is null or r.snoozed_until <= now())
              )::int as open_count,
              count(*) filter (
                where r.severity = 'critical'
                  and r.status in ('open', 'snoozed')
                  and (r.snoozed_until is null or r.snoozed_until <= now())
              )::int as critical_count,
              count(*) filter (where r.escalation_level > 0 and not r.escalation_stopped)::int as escalated_count
         from reminders r
        where ${where}`,
      values,
    );
    const total = Number(counts.rows[0]?.total ?? 0);
    const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const currentPage = Math.min(page, pageCount);
    const pagedValues = [...values, PAGE_SIZE, (currentPage - 1) * PAGE_SIZE];

    const rows = await client.query<QueryRow>(
      `select r.id, r.rule_key, r.target_type, r.target_id, r.summary, r.severity, r.status,
              r.escalation_level, r.escalation_stopped,
              to_char(r.due_at at time zone 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI') as due_at,
              to_char(r.created_at at time zone 'Asia/Shanghai', 'MM-DD HH24:MI') as created_at,
              u.name as assignee_name,
              i.account_id as interaction_account_id
         from reminders r
         left join users u on u.id = r.assignee_user_id
         left join crm_interactions i on r.target_type = 'interaction' and i.id = r.target_id
        where ${where}
        order by case r.severity
                   when 'critical' then 0
                   when 'high' then 1
                   else 2
                 end,
                 r.due_at asc nulls last,
                 r.created_at desc
        limit $${pagedValues.length - 1} offset $${pagedValues.length}`,
      pagedValues,
    );
    return {
      canRead: true,
      canManage: permissions.grants.has("crm:reminder_manage"),
      canUrge: permissions.grants.has("crm:reminder_urge"),
      rows: rows.rows,
      total,
      openCount: Number(counts.rows[0]?.open_count ?? 0),
      criticalCount: Number(counts.rows[0]?.critical_count ?? 0),
      escalatedCount: Number(counts.rows[0]?.escalated_count ?? 0),
      page: currentPage,
      pageCount,
    };
  });

  if (!data.canRead) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有「查看提醒」权限。</div>
      </section>
    );
  }

  const rows: ReminderRow[] = data.rows.map((row) => ({
    id: row.id,
    ruleKey: row.rule_key,
    ruleLabel: RULE_META[row.rule_key] ?? row.rule_key,
    targetType: row.target_type,
    summary: row.summary,
    severity: row.severity,
    status: row.status,
    dueAt: row.due_at ?? "",
    assigneeName: row.assignee_name ?? "",
    createdAt: row.created_at,
    href: reminderHref(row),
    escalationLevel: row.escalation_level,
    escalationStopped: row.escalation_stopped,
  }));

  return (
    <RemindersClient
      rows={rows}
      filters={filters}
      canManage={data.canManage}
      canUrge={data.canUrge}
      canStopEscalation={context.accessLevel === "L1"}
      canViewBoard={context.accessLevel === "L1" || context.accessLevel === "L2"}
      total={data.total}
      openCount={data.openCount}
      criticalCount={data.criticalCount}
      escalatedCount={data.escalatedCount}
      page={data.page}
      pageCount={data.pageCount}
    />
  );
}
