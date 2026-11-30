/**
 * CRM 提醒生成：由后台 runner 以 owner 连接执行，把规则命中的业务对象落成提醒实例。
 *
 * 当前落地九条有真实数据源的规则：
 * - mail.no_reply            入站客户邮件超过 24 小时未回复
 * - contract.receivable_due  应收到期前 3 天、以及逾期
 * - crm.next_follow_due      计划跟进到期（当日与逾期）
 * - crm.no_followup          客户建档后从未产生跟进记录
 * - crm.silent               有互动但最后互动后长期沉默
 * - quote.no_response        报价发出 7 天无响应 / 有效期前 2 天
 * - crm.protection_expiring  客户保护期 7 天内到期
 * - sample.no_feedback       寄样 14 天无回执且无新跟进
 * - campaign.bounce_rate     群发硬退信率超过 5%
 * - crm.key_pending_timeout  重点池候选在 TTL 前 24h 未确认（强提醒）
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
export const RULE_NO_FOLLOWUP = "crm.no_followup";
export const RULE_SILENT = "crm.silent";
export const RULE_QUOTE_NO_RESPONSE = "quote.no_response";
export const RULE_PROTECTION_EXPIRING = "crm.protection_expiring";
export const RULE_SAMPLE_NO_FEEDBACK = "sample.no_feedback";
export const RULE_CAMPAIGN_BOUNCE_RATE = "campaign.bounce_rate";
export const RULE_KEY_PENDING_TIMEOUT = "crm.key_pending_timeout";

/** 强提醒：每 24 小时催办一次，每满 3 天沿汇报线升一级 */
export const STRONG_RULE_KEYS = new Set<string>([RULE_KEY_PENDING_TIMEOUT]);
const STRONG_ESCALATION_DAYS = 3;

/** 升级间隔：48 小时 */
const ESCALATION_INTERVAL_MINUTES = 2880;
/** 升级链最多到 L1（第 3 级） */
const MAX_ESCALATION_LEVEL = 3;

export interface ReminderRunSummary {
  mailNoReply: number;
  receivableDue: number;
  nextFollowDue: number;
  noFollowup: number;
  silent: number;
  quoteNoResponse: number;
  protectionExpiring: number;
  sampleNoFeedback: number;
  campaignBounceRate: number;
  keyPendingTimeout: number;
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
        and rule_key <> $3
        and escalation_level < $1
        and created_at <= now() - ($2::int * interval '1 minute')
        and (escalated_at is null or escalated_at <= now() - ($2::int * interval '1 minute'))
      order by created_at
      limit 50`,
    [MAX_ESCALATION_LEVEL, ESCALATION_INTERVAL_MINUTES, RULE_KEY_PENDING_TIMEOUT],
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

/** 强提醒升级：每满 3 天推进一级，最多到 L1；到顶后由投递层继续每 24h 催办 */
async function escalateStrongReminders(owner: Client): Promise<number> {
  const { rows } = await owner.query<{
    id: string;
    tenant_id: string;
    assignee_user_id: string | null;
    escalation_level: number;
  }>(
    `select id, tenant_id, assignee_user_id, escalation_level
       from reminders
      where rule_key = $3
        and status = 'open'
        and escalation_stopped = false
        and escalation_level < $1
        and created_at <= now() - ($2::int * interval '1 day')
        and (escalated_at is null or escalated_at <= now() - ($2::int * interval '1 day'))
      order by created_at
      limit 50`,
    [MAX_ESCALATION_LEVEL, STRONG_ESCALATION_DAYS, RULE_KEY_PENDING_TIMEOUT],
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
      [row.tenant_id, row.id, `强提醒升级至第 ${level} 级`],
    );
    escalated += 1;
  }
  return escalated;
}

export async function generateCrmReminders(owner: Client): Promise<ReminderRunSummary> {
  let mailNoReply = 0;
  let receivableDue = 0;
  let nextFollowDue = 0;
  let noFollowup = 0;
  let silent = 0;
  let quoteNoResponse = 0;
  let protectionExpiring = 0;
  let sampleNoFeedback = 0;
  let campaignBounceRate = 0;
  let keyPendingTimeout = 0;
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

  // 建档后从未跟进：按客户等级取默认阈值，部门覆盖存在时统一生效
  try {
    noFollowup = await insertReminders(
      owner,
      `select a.tenant_id,
              a.department_id,
              '${RULE_NO_FOLLOWUP}' as rule_key,
              'customer' as target_type,
              a.id as target_id,
              coalesce(nullif(btrim(a.name), ''), '客户') || ' 建档后未跟进' as summary,
              coalesce(rr.severity, 'normal') as severity,
              a.owner_user_id as assignee_user_id,
              a.created_at
                + coalesce(
                    rr.threshold_minutes,
                    (case a.grade when 'A' then 3 when 'B' then 7 when 'C' then 14 else 30 end) * 1440
                  ) * interval '1 minute' as due_at,
              '${RULE_NO_FOLLOWUP}:customer:' || a.id::text as dedupe_key
         from crm_accounts a
         left join reminder_rules rr
                on rr.tenant_id = a.tenant_id
               and rr.department_id = a.department_id
               and rr.rule_key = '${RULE_NO_FOLLOWUP}'
        where a.archived_at is null
          and a.merged_into_id is null
          and a.owner_user_id is not null
          and coalesce(rr.enabled, true)
          and a.created_at <= now()
              - coalesce(
                  rr.threshold_minutes,
                  (case a.grade when 'A' then 3 when 'B' then 7 when 'C' then 14 else 30 end) * 1440
                ) * interval '1 minute'
          and not exists (
            select 1 from crm_interactions i
             where i.tenant_id = a.tenant_id and i.account_id = a.id
          )`,
    );
  } catch (error) {
    log("warn", "reminder_no_followup_scan_failed", { error: errorMessage(error) });
  }

  // 长期沉默：至少有过一次互动才进入本规则，避免与「建档后未跟进」重复
  try {
    silent = await insertReminders(
      owner,
      `with last_touch as (
         select i.tenant_id, i.account_id, max(i.occurred_at) as last_at, count(*) as touch_count
           from crm_interactions i
          group by i.tenant_id, i.account_id
       )
       select a.tenant_id,
              a.department_id,
              '${RULE_SILENT}' as rule_key,
              'customer' as target_type,
              a.id as target_id,
              coalesce(nullif(btrim(a.name), ''), '客户') || ' 已长期无互动' as summary,
              coalesce(rr.severity, 'normal') as severity,
              a.owner_user_id as assignee_user_id,
              lt.last_at + coalesce(rr.threshold_minutes, 43200) * interval '1 minute' as due_at,
              '${RULE_SILENT}:customer:' || a.id::text || ':' || to_char(now(), 'YYYY-MM') as dedupe_key
         from crm_accounts a
         join last_touch lt
           on lt.account_id = a.id
          and lt.tenant_id = a.tenant_id
         left join reminder_rules rr
                on rr.tenant_id = a.tenant_id
               and rr.department_id = a.department_id
               and rr.rule_key = '${RULE_SILENT}'
        where a.archived_at is null
          and a.merged_into_id is null
          and a.owner_user_id is not null
          and coalesce(rr.enabled, true)
          and lt.touch_count > 0
          and lt.last_at <= now() - coalesce(rr.threshold_minutes, 43200) * interval '1 minute'`,
    );
  } catch (error) {
    log("warn", "reminder_silent_scan_failed", { error: errorMessage(error) });
  }

  // 报价发出无响应：7 天未响应
  try {
    quoteNoResponse += await insertReminders(
      owner,
      `select q.tenant_id,
              q.department_id,
              '${RULE_QUOTE_NO_RESPONSE}' as rule_key,
              'quote' as target_type,
              q.id as target_id,
              '报价 ' || q.code || ' 发出后未响应' as summary,
              coalesce(rr.severity, 'high') as severity,
              coalesce(q.sales_user_id, q.created_by) as assignee_user_id,
              q.sent_at + coalesce(rr.threshold_minutes, 10080) * interval '1 minute' as due_at,
              '${RULE_QUOTE_NO_RESPONSE}:quote:' || q.id::text
                || ':r' || q.revision_no::text || ':7d' as dedupe_key
         from quotes q
         left join reminder_rules rr
                on rr.tenant_id = q.tenant_id
               and rr.department_id = q.department_id
               and rr.rule_key = '${RULE_QUOTE_NO_RESPONSE}'
        where q.status = 'sent'
          and q.sent_at is not null
          and coalesce(rr.enabled, true)
          and q.sent_at <= now() - coalesce(rr.threshold_minutes, 10080) * interval '1 minute'`,
    );
  } catch (error) {
    log("warn", "reminder_quote_scan_failed", { error: errorMessage(error) });
  }

  // 报价有效期前 2 天再次提醒（次级阈值不参与部门覆盖）
  try {
    quoteNoResponse += await insertReminders(
      owner,
      `select q.tenant_id,
              q.department_id,
              '${RULE_QUOTE_NO_RESPONSE}' as rule_key,
              'quote' as target_type,
              q.id as target_id,
              '报价 ' || q.code || ' 将于 ' || to_char(q.valid_until, 'MM-DD') || ' 到期' as summary,
              coalesce(rr.severity, 'high') as severity,
              coalesce(q.sales_user_id, q.created_by) as assignee_user_id,
              (q.valid_until - 2)::timestamptz as due_at,
              '${RULE_QUOTE_NO_RESPONSE}:quote:' || q.id::text
                || ':r' || q.revision_no::text || ':pre2d' as dedupe_key
         from quotes q
         left join reminder_rules rr
                on rr.tenant_id = q.tenant_id
               and rr.department_id = q.department_id
               and rr.rule_key = '${RULE_QUOTE_NO_RESPONSE}'
        where q.status = 'sent'
          and q.valid_until is not null
          and coalesce(rr.enabled, true)
          and q.valid_until >= current_date
          and q.valid_until - current_date <= 2`,
    );
  } catch (error) {
    log("warn", "reminder_quote_expiry_scan_failed", { error: errorMessage(error) });
  }

  // 保护期即将到期
  try {
    protectionExpiring = await insertReminders(
      owner,
      `select a.tenant_id,
              a.department_id,
              '${RULE_PROTECTION_EXPIRING}' as rule_key,
              'customer' as target_type,
              a.id as target_id,
              coalesce(nullif(btrim(a.name), ''), '客户') || ' 保护期即将到期' as summary,
              coalesce(rr.severity, 'high') as severity,
              a.owner_user_id as assignee_user_id,
              a.protection_until - coalesce(rr.threshold_minutes, 10080) * interval '1 minute' as due_at,
              '${RULE_PROTECTION_EXPIRING}:customer:' || a.id::text
                || ':' || to_char(a.protection_until, 'YYYY-MM-DD') as dedupe_key
         from crm_accounts a
         left join reminder_rules rr
                on rr.tenant_id = a.tenant_id
               and rr.department_id = a.department_id
               and rr.rule_key = '${RULE_PROTECTION_EXPIRING}'
        where a.archived_at is null
          and a.merged_into_id is null
          and a.owner_user_id is not null
          and a.protection_until is not null
          and coalesce(rr.enabled, true)
          and a.protection_until > now()
          and a.protection_until <= now() + coalesce(rr.threshold_minutes, 10080) * interval '1 minute'`,
    );
  } catch (error) {
    log("warn", "reminder_protection_scan_failed", { error: errorMessage(error) });
  }

  // 样品寄出无反馈：有回执状态按回执判断（received/returned 不生成），无回执时看寄样后是否有新跟进
  try {
    sampleNoFeedback = await insertReminders(
      owner,
      `select s.tenant_id,
              s.department_id,
              '${RULE_SAMPLE_NO_FEEDBACK}' as rule_key,
              'sample' as target_type,
              s.id as target_id,
              '寄样单 ' || s.code || ' 寄出后无反馈' as summary,
              coalesce(rr.severity, 'normal') as severity,
              coalesce(s.sales_user_id, s.created_by) as assignee_user_id,
              s.ship_date::timestamptz
                + coalesce(rr.threshold_minutes, 20160) * interval '1 minute' as due_at,
              '${RULE_SAMPLE_NO_FEEDBACK}:sample:' || s.id::text as dedupe_key
         from sample_shipments s
         left join reminder_rules rr
                on rr.tenant_id = s.tenant_id
               and rr.department_id = s.department_id
               and rr.rule_key = '${RULE_SAMPLE_NO_FEEDBACK}'
        where s.target_type = 'customer'
          and s.status = 'shipped'
          and s.ship_date is not null
          and s.account_id is not null
          and coalesce(rr.enabled, true)
          and s.ship_date <= current_date - (coalesce(rr.threshold_minutes, 20160) / 1440)::int
          and not exists (
            select 1 from crm_interactions i
             where i.tenant_id = s.tenant_id
               and i.account_id = s.account_id
               and i.occurred_at >= s.ship_date::timestamptz
          )`,
    );
  } catch (error) {
    log("warn", "reminder_sample_scan_failed", { error: errorMessage(error) });
  }

  // 群发硬退信率超阈值：任务完成或已发满 20 封后统计，分母为实际已发数（不含 skipped）
  try {
    campaignBounceRate = await insertReminders(
      owner,
      `select c.tenant_id,
              c.department_id,
              '${RULE_CAMPAIGN_BOUNCE_RATE}' as rule_key,
              'campaign' as target_type,
              c.id as target_id,
              '群发「' || left(c.subject, 40) || '」硬退信率 '
                || round(100.0 * b.bounced / b.sent, 1) || '%' as summary,
              coalesce(rr.severity, 'high') as severity,
              c.created_by as assignee_user_id,
              coalesce(c.finished_at, now()) as due_at,
              '${RULE_CAMPAIGN_BOUNCE_RATE}:campaign:' || c.id::text as dedupe_key
         from mail_campaigns c
         join lateral (
           select count(*) filter (where r.status = 'sent')::int as sent,
                  count(*) filter (where m.dsn_status = 'failed')::int as bounced
             from mail_campaign_recipients r
             left join mail_messages m on m.id = r.message_id
            where r.campaign_id = c.id
         ) b on true
         left join reminder_rules rr
                on rr.tenant_id = c.tenant_id
               and rr.department_id = c.department_id
               and rr.rule_key = '${RULE_CAMPAIGN_BOUNCE_RATE}'
        where coalesce(rr.enabled, true)
          and (c.status = 'done' or c.sent_count >= 20)
          and b.sent > 0
          and b.bounced * 100.0 / b.sent > 5`,
    );
  } catch (error) {
    log("warn", "reminder_campaign_scan_failed", { error: errorMessage(error) });
  }

  // 重点池候选待确认：TTL 前 24 小时触发强提醒，到期由回落函数收口
  try {
    keyPendingTimeout = await insertReminders(
      owner,
      `select a.tenant_id,
              a.department_id,
              '${RULE_KEY_PENDING_TIMEOUT}' as rule_key,
              'customer' as target_type,
              a.id as target_id,
              coalesce(nullif(btrim(a.name), ''), '客户') || ' 重点池候选待确认' as summary,
              coalesce(rr.severity, 'critical') as severity,
              a.owner_user_id as assignee_user_id,
              a.key_pending_at
                + (coalesce(p.key_pending_ttl_days, 7) || ' days')::interval
                - interval '1 day' as due_at,
              '${RULE_KEY_PENDING_TIMEOUT}:customer:' || a.id::text || ':'
                || to_char(a.key_pending_at, 'YYYY-MM-DD') as dedupe_key
         from crm_accounts a
         left join crm_pool_policies p
                on p.tenant_id = a.tenant_id
               and p.department_id = a.department_id
         left join reminder_rules rr
                on rr.tenant_id = a.tenant_id
               and rr.department_id = a.department_id
               and rr.rule_key = '${RULE_KEY_PENDING_TIMEOUT}'
        where a.pool_status = 'key_pending'
          and a.archived_at is null
          and a.key_pending_at is not null
          and coalesce(rr.enabled, true)
          and now() >= a.key_pending_at
              + (coalesce(p.key_pending_ttl_days, 7) || ' days')::interval
              - interval '1 day'`,
    );
  } catch (error) {
    log("warn", "reminder_key_pending_scan_failed", { error: errorMessage(error) });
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
    resolved += await closeResolved(
      owner,
      RULE_NO_FOLLOWUP,
      `target_type = 'customer' and exists (
         select 1 from crm_accounts a
          where a.id = reminders.target_id
            and (
              a.archived_at is not null
              or a.merged_into_id is not null
              or a.owner_user_id is null
              or exists (
                select 1 from crm_interactions i
                 where i.tenant_id = a.tenant_id and i.account_id = a.id
              )
            )
       )`,
    );
  } catch (error) {
    log("warn", "reminder_no_followup_close_failed", { error: errorMessage(error) });
  }

  try {
    resolved += await closeResolved(
      owner,
      RULE_SILENT,
      `target_type = 'customer' and exists (
         select 1 from crm_accounts a
          where a.id = reminders.target_id
            and (
              a.archived_at is not null
              or a.merged_into_id is not null
              or a.owner_user_id is null
              or exists (
                select 1 from crm_interactions i
                 where i.tenant_id = a.tenant_id
                   and i.account_id = a.id
                   and i.occurred_at > reminders.created_at
              )
            )
       )`,
    );
  } catch (error) {
    log("warn", "reminder_silent_close_failed", { error: errorMessage(error) });
  }

  try {
    resolved += await closeResolved(
      owner,
      RULE_QUOTE_NO_RESPONSE,
      `target_type = 'quote' and exists (
         select 1 from quotes q
          where q.id = reminders.target_id
            and (
              q.status <> 'sent'
              or 'r' || q.revision_no::text <> split_part(reminders.dedupe_key, ':', 4)
              or (
                reminders.dedupe_key like '%:pre2d'
                and q.valid_until < current_date
              )
            )
       )`,
    );
  } catch (error) {
    log("warn", "reminder_quote_close_failed", { error: errorMessage(error) });
  }

  try {
    resolved += await closeResolved(
      owner,
      RULE_PROTECTION_EXPIRING,
      `target_type = 'customer' and exists (
         select 1 from crm_accounts a
          where a.id = reminders.target_id
            and (
              a.archived_at is not null
              or a.merged_into_id is not null
              or a.owner_user_id is null
              or a.protection_until is null
              or a.protection_until < now()
              or reminders.dedupe_key <> '${RULE_PROTECTION_EXPIRING}:customer:'
                 || a.id::text || ':' || to_char(a.protection_until, 'YYYY-MM-DD')
            )
       )`,
    );
  } catch (error) {
    log("warn", "reminder_protection_close_failed", { error: errorMessage(error) });
  }

  try {
    resolved += await closeResolved(
      owner,
      RULE_SAMPLE_NO_FEEDBACK,
      `target_type = 'sample' and exists (
         select 1 from sample_shipments s
          where s.id = reminders.target_id
            and (
              s.status in ('received', 'returned', 'cancelled')
              or s.account_id is null
              or s.ship_date is null
              or exists (
                select 1 from crm_interactions i
                 where i.tenant_id = s.tenant_id
                   and i.account_id = s.account_id
                   and i.occurred_at >= s.ship_date::timestamptz
              )
            )
       )`,
    );
  } catch (error) {
    log("warn", "reminder_sample_close_failed", { error: errorMessage(error) });
  }

  try {
    resolved += await closeResolved(
      owner,
      RULE_CAMPAIGN_BOUNCE_RATE,
      `target_type = 'campaign' and not exists (
         select 1 from mail_campaigns c
          where c.id = reminders.target_id and c.status <> 'cancelled'
       )`,
    );
  } catch (error) {
    log("warn", "reminder_campaign_close_failed", { error: errorMessage(error) });
  }

  try {
    resolved += await closeResolved(
      owner,
      RULE_KEY_PENDING_TIMEOUT,
      `target_type = 'customer' and exists (
         select 1 from crm_accounts a
          where a.id = reminders.target_id
            and (
              a.archived_at is not null
              or a.pool_status <> 'key_pending'
              or a.key_pending_at is null
              or reminders.dedupe_key <> '${RULE_KEY_PENDING_TIMEOUT}:customer:'
                 || a.id::text || ':' || to_char(a.key_pending_at, 'YYYY-MM-DD')
            )
       )`,
    );
  } catch (error) {
    log("warn", "reminder_key_pending_close_failed", { error: errorMessage(error) });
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

  try {
    escalated += await escalateStrongReminders(owner);
  } catch (error) {
    log("warn", "reminder_strong_escalation_failed", { error: errorMessage(error) });
  }

  const summary: ReminderRunSummary = {
    mailNoReply,
    receivableDue,
    nextFollowDue,
    noFollowup,
    silent,
    quoteNoResponse,
    protectionExpiring,
    sampleNoFeedback,
    campaignBounceRate,
    keyPendingTimeout,
    escalated,
    resolved,
  };
  if (
    mailNoReply +
      receivableDue +
      nextFollowDue +
      noFollowup +
      silent +
      quoteNoResponse +
      protectionExpiring +
      sampleNoFeedback +
      campaignBounceRate +
      keyPendingTimeout +
      escalated +
      resolved >
    0
  ) {
    log("info", "crm_reminder_scan", {
      mail_no_reply: mailNoReply,
      receivable_due: receivableDue,
      next_follow_due: nextFollowDue,
      no_followup: noFollowup,
      silent,
      quote_no_response: quoteNoResponse,
      protection_expiring: protectionExpiring,
      sample_no_feedback: sampleNoFeedback,
      campaign_bounce_rate: campaignBounceRate,
      key_pending_timeout: keyPendingTimeout,
      escalated,
      resolved,
    });
  }
  return summary;
}
