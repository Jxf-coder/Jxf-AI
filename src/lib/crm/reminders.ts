/**
 * CRM 提醒生成：由后台 runner 以 owner 连接执行，把规则命中的业务对象落成提醒实例。
 *
 * 当前落地三条有真实数据源的规则：
 * - mail.no_reply            入站客户邮件超过 24 小时未回复
 * - contract.receivable_due  应收到期前 3 天、以及逾期
 * - crm.next_follow_due      计划跟进到期（当日与逾期）
 *
 * 去重键由「规则 + 对象 + 时间窗」组成，同一对象在同一时间窗只生成一次；
 * 对象被处理（已回复 / 已收清 / 跟进已完成）后由本任务自动把提醒置为 done。
 * 未处理的提醒按 48 小时节奏沿汇报线升级：负责人 → 直属主管 → 上级主管 → L1。
 */

import type { Client } from "pg";

import { errorMessage, log } from "@/lib/logger";
import { unrepliedMailCondition } from "@/lib/mail/unreplied";

export const RULE_MAIL_NO_REPLY = "mail.no_reply";
export const RULE_RECEIVABLE_DUE = "contract.receivable_due";
export const RULE_NEXT_FOLLOW_DUE = "crm.next_follow_due";

/** 升级间隔：48 小时 */
const ESCALATION_INTERVAL_MINUTES = 2880;
/** 升级链最多到 L1（第 3 级） */
const MAX_ESCALATION_LEVEL = 3;

export interface ReminderRunSummary {
  mailNoReply: number;
  receivableDue: number;
  nextFollowDue: number;
  escalated: number;
  resolved: number;
}

async function insertReminders(owner: Client, candidateSql: string): Promise<number> {
  const result = await owner.query(
    `with candidate as (
       ${candidateSql}
     ),
     inserted as (
       insert into reminders
         (tenant_id, department_id, rule_key, target_type, target_id, summary,
          severity, assignee_user_id, due_at, dedupe_key)
       select tenant_id, department_id, rule_key, target_type, target_id, summary,
              severity, assignee_user_id, due_at, dedupe_key
         from candidate
       on conflict (tenant_id, dedupe_key) do nothing
       returning id, tenant_id
     )
     insert into reminder_events (tenant_id, reminder_id, event)
     select tenant_id, id, 'created' from inserted
     returning reminder_id`,
  );
  return result.rowCount ?? 0;
}

/** 把已不满足条件的提醒自动置为 done，并补一条系统事件 */
async function closeResolved(owner: Client, ruleKey: string, conditionSql: string): Promise<number> {
  const result = await owner.query(
    `with updated as (
       update reminders
          set status = 'done', updated_at = now()
        where rule_key = $1
          and status in ('open', 'snoozed', 'acked')
          and ${conditionSql}
        returning id, tenant_id
     )
     insert into reminder_events (tenant_id, reminder_id, event, note)
     select tenant_id, id, 'done', '对象已处理，系统自动完成' from updated
     returning reminder_id`,
    [ruleKey],
  );
  return result.rowCount ?? 0;
}

/** 部门停用某条规则后，把该规则下未处理的提醒收口 */
async function closeDisabledRules(owner: Client): Promise<number> {
  const result = await owner.query(
    `with updated as (
       update reminders
          set status = 'done', updated_at = now()
        where status in ('open', 'snoozed', 'acked')
          and exists (
            select 1 from reminder_rules rr
             where rr.tenant_id = reminders.tenant_id
               and rr.department_id = reminders.department_id
               and rr.rule_key = reminders.rule_key
               and rr.enabled = false
          )
        returning id, tenant_id
     )
     insert into reminder_events (tenant_id, reminder_id, event, note)
     select tenant_id, id, 'done', '规则已在该部门停用，系统自动完成' from updated
     returning reminder_id`,
  );
  return result.rowCount ?? 0;
}

/** 计算下一位升级接收人：直属主管，其次同租户 L1 */
async function nextEscalationAssignee(
  owner: Client,
  tenantId: string,
  assigneeUserId: string | null,
): Promise<string | null> {
  if (assigneeUserId) {
    const manager = await owner.query<{ manager_id: string | null }>(
      `select u.manager_user_id as manager_id
         from users u
         join memberships m
           on m.user_id = u.manager_user_id
          and m.tenant_id = $2
          and m.status = 'active'
        where u.id = $1
        limit 1`,
      [assigneeUserId, tenantId],
    );
    const managerId = manager.rows[0]?.manager_id ?? null;
    if (managerId && managerId !== assigneeUserId) {
      return managerId;
    }
  }

  const l1 = await owner.query<{ user_id: string }>(
    `select m.user_id
       from memberships m
       join users u on u.id = m.user_id and u.status = 'active'
      where m.tenant_id = $1 and m.access_level = 'L1' and m.status = 'active'
      order by m.created_at
      limit 1`,
    [tenantId],
  );
  const l1Id = l1.rows[0]?.user_id ?? null;
  return l1Id && l1Id !== assigneeUserId ? l1Id : null;
}

/** 未处理提醒沿汇报线升级：每次推进一级，最多到 L1 */
async function escalateReminders(owner: Client): Promise<number> {
  const { rows } = await owner.query<{
    id: string;
    tenant_id: string;
    assignee_user_id: string | null;
    escalation_level: number;
  }>(
    `select id, tenant_id, assignee_user_id, escalation_level
       from reminders
      where status = 'open'
        and escalation_stopped = false
        and escalation_level < $1
        and created_at <= now() - ($2::int * interval '1 minute')
        and (escalated_at is null or escalated_at <= now() - ($2::int * interval '1 minute'))
      order by created_at
      limit 50`,
    [MAX_ESCALATION_LEVEL, ESCALATION_INTERVAL_MINUTES],
  );

  let escalated = 0;
  for (const row of rows) {
    const next = await nextEscalationAssignee(owner, row.tenant_id, row.assignee_user_id);
    if (!next) {
      continue;
    }
    const level = row.escalation_level + 1;
    const updated = await owner.query(
      `update reminders
          set assignee_user_id = $3,
              escalation_level = $4,
              escalated_at = now(),
              updated_at = now()
        where id = $1
          and tenant_id = $2
          and status = 'open'
          and escalation_stopped = false
          and escalation_level = $5
        returning id`,
      [row.id, row.tenant_id, next, level, row.escalation_level],
    );
    if ((updated.rowCount ?? 0) === 0) {
      continue;
    }
    await owner.query(
      `insert into reminder_events (tenant_id, reminder_id, event, note)
       values ($1, $2, 'escalated', $3)`,
      [row.tenant_id, row.id, `升级至第 ${level} 级`],
    );
    escalated += 1;
  }
  return escalated;
}

export async function generateCrmReminders(owner: Client): Promise<ReminderRunSummary> {
  let mailNoReply = 0;
  let receivableDue = 0;
  let nextFollowDue = 0;
  let escalated = 0;
  let resolved = 0;

  try {
    mailNoReply = await insertReminders(
      owner,
      `select m.tenant_id,
              ca.department_id,
              '${RULE_MAIL_NO_REPLY}' as rule_key,
              'mail' as target_type,
              m.id as target_id,
              coalesce(nullif(btrim(coalesce(m.subject, '')), ''), '(无主题)') as summary,
              coalesce(rr.severity, 'normal') as severity,
              ca.owner_user_id as assignee_user_id,
              coalesce(m.received_at, m.created_at)
                + coalesce(rr.threshold_minutes, 1440) * interval '1 minute' as due_at,
              '${RULE_MAIL_NO_REPLY}:mail:' || m.id::text as dedupe_key
         from mail_messages m
         join crm_accounts ca on ca.id = m.crm_account_id
         left join reminder_rules rr
                on rr.tenant_id = ca.tenant_id
               and rr.department_id = ca.department_id
               and rr.rule_key = '${RULE_MAIL_NO_REPLY}'
        where coalesce(rr.enabled, true)
          and ${unrepliedMailCondition(
            "m",
            "(coalesce(rr.threshold_minutes, 1440) * interval '1 minute')",
          )}`,
    );
  } catch (error) {
    log("warn", "reminder_mail_scan_failed", { error: errorMessage(error) });
  }

  try {
    receivableDue = await insertReminders(
      owner,
      `select r.tenant_id,
              c.department_id,
              '${RULE_RECEIVABLE_DUE}' as rule_key,
              'receivable' as target_type,
              r.id as target_id,
              '应收 ' || c.code || ' ' || r.currency || ' ' ||
                to_char(r.amount, 'FM999999990.00') || ' · 到期 ' ||
                to_char(r.due_date, 'YYYY-MM-DD') as summary,
              coalesce(rr.severity, 'high') as severity,
              coalesce(c.sales_user_id, c.created_by) as assignee_user_id,
              case when r.due_date >= current_date
                   then r.due_date::timestamptz
                   else (r.due_date + interval '1 day')::timestamptz
              end as due_at,
              '${RULE_RECEIVABLE_DUE}:receivable:' || r.id::text || ':' ||
                case when r.due_date >= current_date then 'pre' else 'overdue' end as dedupe_key
         from receivables r
         join contracts c on c.id = r.contract_id
         left join reminder_rules rr
                on rr.tenant_id = c.tenant_id
               and rr.department_id = c.department_id
               and rr.rule_key = '${RULE_RECEIVABLE_DUE}'
        where r.status in ('open', 'partial', 'overdue')
          and r.due_date is not null
          and coalesce(rr.enabled, true)
          and r.due_date <= current_date
              + (coalesce(rr.threshold_minutes, 4320) / 1440)::int`,
    );
  } catch (error) {
    log("warn", "reminder_receivable_scan_failed", { error: errorMessage(error) });
  }

  try {
    nextFollowDue = await insertReminders(
      owner,
      `select i.tenant_id,
              i.department_id,
              '${RULE_NEXT_FOLLOW_DUE}' as rule_key,
              'interaction' as target_type,
              i.id as target_id,
              coalesce(nullif(btrim(coalesce(i.subject, '')), ''),
                       nullif(btrim(coalesce(i.purpose, '')), ''),
                       '计划跟进') as summary,
              coalesce(rr.severity, 'normal') as severity,
              coalesce(i.owner_user_id, i.created_by) as assignee_user_id,
              i.next_follow_at as due_at,
              '${RULE_NEXT_FOLLOW_DUE}:interaction:' || i.id::text || ':' ||
                case when i.next_follow_at::date = current_date then 'day' else 'overdue' end as dedupe_key
         from crm_interactions i
         left join reminder_rules rr
                on rr.tenant_id = i.tenant_id
               and rr.department_id = i.department_id
               and rr.rule_key = '${RULE_NEXT_FOLLOW_DUE}'
        where i.status = 'pending'
          and i.next_follow_at is not null
          and coalesce(rr.enabled, true)
          and i.next_follow_at
              <= now() - coalesce(rr.threshold_minutes, 0) * interval '1 minute'`,
    );
  } catch (error) {
    log("warn", "reminder_follow_scan_failed", { error: errorMessage(error) });
  }

  // 对象已处理：邮件已回复、应收已收清、跟进记录已完成
  try {
    resolved += await closeResolved(
      owner,
      RULE_MAIL_NO_REPLY,
      `target_type = 'mail' and not exists (
         select 1 from mail_messages m
          where m.id = reminders.target_id and ${unrepliedMailCondition("m")}
       )`,
    );
  } catch (error) {
    log("warn", "reminder_mail_close_failed", { error: errorMessage(error) });
  }

  try {
    resolved += await closeResolved(
      owner,
      RULE_RECEIVABLE_DUE,
      `target_type = 'receivable' and exists (
         select 1 from receivables r
          where r.id = reminders.target_id
            and (r.status = 'paid' or (r.amount > 0 and r.received_amount >= r.amount))
       )`,
    );
    // 逾期后不再保留「到期前」那条提醒
    resolved += await closeResolved(
      owner,
      RULE_RECEIVABLE_DUE,
      `dedupe_key like '%:pre' and exists (
         select 1 from receivables r
          where r.id = reminders.target_id and r.due_date < current_date
       )`,
    );
  } catch (error) {
    log("warn", "reminder_receivable_close_failed", { error: errorMessage(error) });
  }

  try {
    resolved += await closeResolved(
      owner,
      RULE_NEXT_FOLLOW_DUE,
      `target_type = 'interaction' and exists (
         select 1 from crm_interactions i
          where i.id = reminders.target_id and i.status <> 'pending'
       )`,
    );
  } catch (error) {
    log("warn", "reminder_follow_close_failed", { error: errorMessage(error) });
  }

  try {
    resolved += await closeDisabledRules(owner);
  } catch (error) {
    log("warn", "reminder_disabled_close_failed", { error: errorMessage(error) });
  }

  try {
    escalated = await escalateReminders(owner);
  } catch (error) {
    log("warn", "reminder_escalation_failed", { error: errorMessage(error) });
  }

  const summary: ReminderRunSummary = {
    mailNoReply,
    receivableDue,
    nextFollowDue,
    escalated,
    resolved,
  };
  if (mailNoReply + receivableDue + nextFollowDue + escalated + resolved > 0) {
    log("info", "crm_reminder_scan", {
      mail_no_reply: mailNoReply,
      receivable_due: receivableDue,
      next_follow_due: nextFollowDue,
      escalated,
      resolved,
    });
  }
  return summary;
}
