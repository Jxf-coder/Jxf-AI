/**
 * 团队提醒看板数据加载：计数、按人分布、加权 Top 20、近 7 天新增/完成。
 *
 * 只读，靠 reminders 的 RLS 限制可见范围（L1 全部 / L2 部门子树）；
 * 排序权重与 W0-03 决策一致：升级层级 × 100 + 停留天数 × 10 + 严重度。
 */

import type { PoolClient } from "pg";

import { RULE_META } from "../meta";

import type {
  ReminderBoard,
  ReminderBoardPerson,
  ReminderBoardRow,
  ReminderBoardTrendPoint,
} from "./types";

interface CountRow {
  open: number;
  critical: number;
  escalated: number;
  overdue: number;
}

interface TopRow {
  id: string;
  rule_key: string;
  target_type: string;
  target_id: string;
  summary: string;
  severity: string;
  status: string;
  escalation_level: number;
  assignee_name: string | null;
  interaction_account_id: string | null;
  due_at: string | null;
  created_at: string;
  days_open: number;
  score: number;
}

interface PersonRow {
  name: string | null;
  open: number;
  max_days: number | null;
}

interface TrendRow {
  day: string;
  created: number;
  closed: number;
}

function reminderHref(row: Pick<TopRow, "target_type" | "target_id" | "interaction_account_id">): string {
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

export async function loadReminderBoard(client: PoolClient, tenantId: string): Promise<ReminderBoard> {
  const counts = await client.query<CountRow>(
    `select count(*) filter (where status in ('open', 'snoozed'))::int as open,
            count(*) filter (where severity = 'critical' and status in ('open', 'snoozed'))::int as critical,
            count(*) filter (where escalation_level > 0 and not escalation_stopped
                              and status in ('open', 'snoozed'))::int as escalated,
            count(*) filter (where status in ('open', 'snoozed')
                              and due_at is not null and due_at < now())::int as overdue
       from reminders
      where tenant_id = $1`,
    [tenantId],
  );

  const rows = await client.query<TopRow>(
    `select r.id, r.rule_key, r.target_type, r.target_id, r.summary, r.severity, r.status,
            r.escalation_level,
            u.name as assignee_name,
            i.account_id as interaction_account_id,
            to_char(r.due_at at time zone 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI') as due_at,
            to_char(r.created_at at time zone 'Asia/Shanghai', 'MM-DD HH24:MI') as created_at,
            floor(extract(epoch from (now() - r.created_at)) / 86400)::int as days_open,
            (r.escalation_level * 100
             + least(greatest(floor(extract(epoch from (now() - r.created_at)) / 86400), 0), 30)::int * 10
             + case r.severity when 'critical' then 3 when 'high' then 2 else 1 end)::int as score
       from reminders r
       left join users u on u.id = r.assignee_user_id
       left join crm_interactions i on r.target_type = 'interaction' and i.id = r.target_id
      where r.tenant_id = $1 and r.status in ('open', 'snoozed')
      order by score desc, r.due_at asc nulls last, r.created_at asc
      limit 20`,
    [tenantId],
  );

  const people = await client.query<PersonRow>(
    `select coalesce(nullif(btrim(u.name), ''), '未分配') as name,
            count(*)::int as open,
            max(floor(extract(epoch from (now() - r.created_at)) / 86400))::int as max_days
       from reminders r
       left join users u on u.id = r.assignee_user_id
      where r.tenant_id = $1 and r.status in ('open', 'snoozed')
      group by 1
      order by open desc, max_days desc nulls last
      limit 10`,
    [tenantId],
  );

  const trend = await client.query<TrendRow>(
    `select to_char(d.day, 'MM-DD') as day,
            (select count(*)::int from reminders r
              where r.tenant_id = $1 and r.created_at::date = d.day::date) as created,
            (select count(*)::int from reminders r
              where r.tenant_id = $1 and r.status = 'done'
                and r.updated_at::date = d.day::date) as closed
       from generate_series(current_date - 6, current_date, interval '1 day') as d(day)
      order by d.day`,
    [tenantId],
  );

  const boardRows: ReminderBoardRow[] = rows.rows.map((row) => ({
    id: row.id,
    ruleKey: row.rule_key,
    ruleLabel: RULE_META[row.rule_key] ?? row.rule_key,
    summary: row.summary,
    severity: row.severity,
    status: row.status,
    assigneeName: row.assignee_name ?? "未分配",
    dueAt: row.due_at ?? "",
    createdAt: row.created_at,
    daysOpen: Number(row.days_open ?? 0),
    score: Number(row.score ?? 0),
    escalationLevel: Number(row.escalation_level ?? 0),
    href: reminderHref(row),
  }));

  const boardPeople: ReminderBoardPerson[] = people.rows.map((row) => ({
    name: row.name ?? "未分配",
    open: Number(row.open ?? 0),
    maxDays: Number(row.max_days ?? 0),
  }));

  const boardTrend: ReminderBoardTrendPoint[] = trend.rows.map((row) => ({
    day: row.day,
    created: Number(row.created ?? 0),
    closed: Number(row.closed ?? 0),
  }));

  const countRow = counts.rows[0];
  return {
    counts: {
      open: Number(countRow?.open ?? 0),
      critical: Number(countRow?.critical ?? 0),
      escalated: Number(countRow?.escalated ?? 0),
      overdue: Number(countRow?.overdue ?? 0),
    },
    rows: boardRows,
    people: boardPeople,
    trend: boardTrend,
    generatedAt: new Date().toISOString(),
  };
}
