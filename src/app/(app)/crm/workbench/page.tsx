import { headers } from "next/headers";

import { emptyState, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { unrepliedMailCondition } from "@/lib/mail/unreplied";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { parseWidgetPrefs, WORKBENCH_PAGE_KEY } from "./widgets";
import { WorkbenchClient } from "./WorkbenchClient";
import { reminderRuleByKey } from "@/lib/crm/reminder-rules";

export const dynamic = "force-dynamic";

const DONE_CONTRACT_STATUSES = "('approved', 'shipping', 'completed')";

const CHANNEL_LABEL: Record<string, string> = {
  call: "电话",
  mail: "邮件",
  wechat: "微信",
  whatsapp: "WhatsApp",
  meeting: "会面",
  note: "备注",
  task: "任务",
};

const timeFormatter = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** YYYY-MM-DD：作为趋势筛选的“今天”，避免服务端与浏览器时区差异造成水合不一致 */
const dayKeyFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export default async function WorkbenchPage() {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法查看工作台。</div>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    const canCrm = permissions.grants.has("crm:read");
    const canApprove = permissions.grants.has("trade:contract_approve");
    const canContract = permissions.grants.has("trade:contract_read");
    const canAssign = permissions.grants.has("crm:assign");
    const canReceivable = permissions.grants.has("trade:receivable_read");
    const canMail = permissions.grants.has("mail:account_read");
    const canReminder = permissions.grants.has("crm:reminder_read");
    const isL1 = context.accessLevel === "L1";
    const isManager = context.accessLevel === "L1" || context.accessLevel === "L2";

    const prefRow = await client.query<{ prefs: unknown }>(
      "select prefs from user_ui_prefs where tenant_id = $1 and user_id = $2 and page_key = $3",
      [context.tenantId, context.userId, WORKBENCH_PAGE_KEY],
    );
    const widgets = parseWidgetPrefs(prefRow.rows[0]?.prefs ?? null);

    const myAccounts = canCrm
      ? await client.query<{
          total: number;
          private_count: number;
          key_count: number;
          new_this_month: number;
        }>(
          `select count(*)::int as total,
                  count(*) filter (where pool_status = 'private')::int as private_count,
                  count(*) filter (where pool_status in ('key', 'key_pending'))::int as key_count,
                  count(*) filter (where created_at >= date_trunc('month', current_date))::int as new_this_month
             from crm_accounts
            where tenant_id = $1 and archived_at is null and owner_user_id = $2`,
          [context.tenantId, context.userId],
        )
      : { rows: [] };

    const poolAvailable = canCrm
      ? await client.query<{ total: number }>(
          `select count(*)::int as total
             from crm_accounts
            where tenant_id = $1 and archived_at is null and pool_status = 'public'`,
          [context.tenantId],
        )
      : { rows: [] };

    const contractApprovals = canApprove
      ? await client.query<{ total: number }>(
          `select count(*)::int as total from contracts
            where tenant_id = $1 and status = 'pending_approval'`,
          [context.tenantId],
        )
      : null;

    const claimRequests = canAssign
      ? await client.query<{ total: number }>(
          `select count(*)::int as total
             from crm_claim_requests r
             join crm_accounts a on a.id = r.account_id
            where r.tenant_id = $1 and r.status = 'pending'
              and r.requester_user_id <> $2
              and a.pool_status = 'public' and a.archived_at is null`,
          [context.tenantId, context.userId],
        )
      : null;

    const reminders = canReminder
      ? await client.query<{ total: number }>(
          `select count(*)::int as total
             from reminders
            where tenant_id = $1
              and status in ('open', 'snoozed')
              and (snoozed_until is null or snoozed_until <= now())`,
          [context.tenantId],
        )
      : null;

    // 红线告警（仅 L1）：未处理且 severity=critical、或已升级到 L1 的提醒
    const redline =
      isL1 && canReminder
        ? await (async () => {
            const rows = await client.query<{
              id: string;
              rule_key: string;
              summary: string;
              due_at: string | null;
              severity: string;
            }>(
              `select r.id, r.rule_key, r.summary, r.due_at::text as due_at, r.severity
                 from reminders r
                where r.tenant_id = $1
                  and r.status in ('open', 'snoozed')
                  and (r.snoozed_until is null or r.snoozed_until <= now())
                  and (
                    r.severity = 'critical'
                    or exists (
                      select 1 from memberships m
                       where m.tenant_id = r.tenant_id
                         and m.user_id = r.assignee_user_id
                         and m.status = 'active'
                         and m.access_level = 'L1'
                    )
                  )
                order by (r.severity = 'critical') desc, r.due_at asc nulls last, r.created_at asc
                limit 5`,
              [context.tenantId],
            );
            const totalRow = await client.query<{ total: number }>(
              `select count(*)::int as total
                 from reminders r
                where r.tenant_id = $1
                  and r.status in ('open', 'snoozed')
                  and (r.snoozed_until is null or r.snoozed_until <= now())
                  and (
                    r.severity = 'critical'
                    or exists (
                      select 1 from memberships m
                       where m.tenant_id = r.tenant_id
                         and m.user_id = r.assignee_user_id
                         and m.status = 'active'
                         and m.access_level = 'L1'
                    )
                  )`,
              [context.tenantId],
            );
            return {
              total: totalRow.rows[0]?.total ?? 0,
              items: rows.rows.map((row) => ({
                id: row.id,
                ruleLabel: reminderRuleByKey(row.rule_key)?.label ?? row.rule_key,
                summary: row.summary,
                dueAt: row.due_at,
                severity: row.severity,
              })),
            };
          })()
        : null;

    const overdueReceivables = canReceivable
      ? await client.query<{ total: number }>(
          `select count(*)::int as total
             from receivables
            where tenant_id = $1 and status in ('open', 'partial', 'overdue') and due_date < current_date`,
          [context.tenantId],
        )
      : null;

    const unrepliedMails = canMail
      ? await client.query<{ total: number }>(
          `select count(*)::int as total
             from mail_messages m
            where m.tenant_id = $1 and ${unrepliedMailCondition("m")}`,
          [context.tenantId],
        )
      : null;

    const followUps = canCrm
      ? await client.query<{
          id: string;
          account_id: string;
          account_name: string;
          subject: string | null;
          purpose: string | null;
          channel: string;
          next_follow_at: string;
        }>(
          `select i.id, i.account_id, a.name as account_name, i.subject, i.purpose,
                  i.channel, i.next_follow_at::text as next_follow_at
             from crm_interactions i
             join crm_accounts a on a.id = i.account_id
            where i.tenant_id = $1
              and i.status = 'pending'
              and i.next_follow_at is not null
              and i.next_follow_at < (current_date + interval '1 day')
            order by i.next_follow_at
            limit 8`,
          [context.tenantId],
        )
      : { rows: [] };

    const team =
      isManager && canCrm
        ? await client.query<{
            members: number;
            accounts: number;
            month_contracts: number;
            month_amount: string;
          }>(
            `select
               (select count(*) from memberships
                 where tenant_id = $1 and status = 'active')::int as members,
               (select count(*) from crm_accounts
                 where tenant_id = $1 and archived_at is null)::int as accounts,
               (select count(*) from contracts
                 where tenant_id = $1 and status in ${DONE_CONTRACT_STATUSES}
                   and contract_date >= date_trunc('month', current_date))::int as month_contracts,
               (select coalesce(sum(amount_cny), 0) from contracts
                 where tenant_id = $1 and status in ${DONE_CONTRACT_STATUSES}
                   and contract_date >= date_trunc('month', current_date)
               )::numeric(18,2)::text as month_amount`,
            [context.tenantId],
          )
        : null;

    const trend = canContract
      ? await client.query<{ day: string; orders: number; amount_cny: string }>(
          `select to_char(c.contract_date, 'YYYY-MM-DD') as day,
                  count(*)::int as orders,
                  coalesce(sum(c.amount_cny), 0)::numeric(18,2)::text as amount_cny
             from contracts c
            where c.tenant_id = $1
              and c.status in ${DONE_CONTRACT_STATUSES}
              and c.contract_date >= (current_date - interval '366 days')
              and c.contract_date <= current_date
            group by 1
            order by 1`,
          [context.tenantId],
        )
      : { rows: [] };

    const gradeBuckets = canCrm
      ? await client.query<{ label: string; total: number }>(
          `select coalesce(d.label, nullif(btrim(a.grade), ''), '未分级') as label,
                  count(*)::int as total
             from crm_accounts a
             left join trade_dictionaries d
               on d.tenant_id = a.tenant_id
              and d.dict_type = 'customer_grade'
              and d.code = a.grade
              and d.enabled
            where a.tenant_id = $1
              and a.archived_at is null
              and a.owner_user_id = $2
            group by 1
            order by 2 desc, 1
            limit 8`,
          [context.tenantId, context.userId],
        )
      : { rows: [] };

    const accountRow = myAccounts.rows[0];

    return {
      widgets,
      myAccounts: canCrm
        ? {
            total: accountRow?.total ?? 0,
            privateCount: accountRow?.private_count ?? 0,
            keyCount: accountRow?.key_count ?? 0,
            newThisMonth: accountRow?.new_this_month ?? 0,
            poolAvailable: poolAvailable.rows[0]?.total ?? 0,
          }
        : null,
      todo: {
        contractApprovals: contractApprovals?.rows[0]?.total ?? null,
        claimRequests: claimRequests?.rows[0]?.total ?? null,
        reminders: reminders?.rows[0]?.total ?? null,
        overdueReceivables: overdueReceivables?.rows[0]?.total ?? null,
        unrepliedMails: unrepliedMails?.rows[0]?.total ?? null,
      },
      redline,
      followUps: followUps.rows.map((row) => ({
        id: row.id,
        accountId: row.account_id,
        accountName: row.account_name,
        subject: row.subject || row.purpose || "未填写主题",
        channel: CHANNEL_LABEL[row.channel] ?? row.channel,
        nextFollowAt: timeFormatter.format(new Date(row.next_follow_at)),
      })),
      team: team
        ? {
            members: team.rows[0]?.members ?? 0,
            accounts: team.rows[0]?.accounts ?? 0,
            monthContracts: team.rows[0]?.month_contracts ?? 0,
            monthAmount: team.rows[0]?.month_amount ?? "0",
          }
        : null,
      trendDaily: trend.rows.map((row) => ({
        day: row.day,
        orders: row.orders,
        amountCny: row.amount_cny,
      })),
      gradeBuckets: gradeBuckets.rows.map((row) => ({ label: row.label, total: row.total })),
      todayKey: dayKeyFormatter.format(new Date()),
    };
  });

  return (
    <WorkbenchClient
      widgets={data.widgets}
      myAccounts={data.myAccounts}
      todo={data.todo}
      redline={data.redline}
      followUps={data.followUps}
      team={data.team}
      trendDaily={data.trendDaily}
      gradeBuckets={data.gradeBuckets}
      todayKey={data.todayKey}
    />
  );
}
