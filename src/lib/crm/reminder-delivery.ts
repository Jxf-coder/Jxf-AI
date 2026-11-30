/**
 * CRM 提醒投递：把已生成、尚未外发的提醒按「租户 + 规则」聚合成一条通知，
 * 交给现有通知分发层（邮件 / 飞书 / 企微）。
 *
 * - 普通提醒：只处理 status='open' 且 sent_at 为空；夜间（20:00–09:00，Asia/Shanghai）不外发；
 * - 强提醒（如重点池候选超时）：绕过免打扰，首次立即发送，之后每 24 小时催办一次（event='urged'）；
 * - 投递成功回写 sent_at + reminder_events(sent)；无渠道时只回写 sent_at，避免每轮重复命中；
 * - 全部渠道失败时保留未发送状态，下一轮重试。
 */

import type { Client } from "pg";

import {
  REMINDER_RULES,
  reminderRuleByKey,
} from "@/lib/crm/reminder-rules";
import { errorMessage, log } from "@/lib/logger";
import type { CrmReminderItem, CrmReminderLike } from "@/lib/notifications/content";
import { notifyCrmReminder, type DispatchResult } from "@/lib/notifications/events";

/** 单轮最多处理的提醒数，与升级扫描保持一致 */
const DELIVERY_BATCH = 20;
/** 强提醒催办间隔（小时） */
const URGE_INTERVAL_HOURS = 24;
/** 夜间免打扰：20:00 起、09:00 前 */
const QUIET_HOUR_START = 20;
const QUIET_HOUR_END = 9;

interface PendingRow {
  id: string;
  tenant_id: string;
  rule_key: string;
  summary: string;
  severity: string;
}

export interface ReminderDeliverySummary {
  delivered: number;
  urged: number;
  groups: number;
  failed: number;
  quietHours: boolean;
}

export function isQuietHour(hour: number): boolean {
  return hour >= QUIET_HOUR_START || hour < QUIET_HOUR_END;
}

/** 取 Asia/Shanghai 时区的小时数，避免依赖宿主机时区 */
export function crmLocalHour(now: Date): number {
  const raw = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    hour12: false,
  }).format(now);
  const hour = Number.parseInt(raw, 10);
  return Number.isFinite(hour) ? hour % 24 : 0;
}

function strongRuleKeys(): string[] {
  return REMINDER_RULES.filter((rule) => rule.strong).map((rule) => rule.key);
}

function groupByRule(rows: PendingRow[]): Map<string, PendingRow[]> {
  const groups = new Map<string, PendingRow[]>();
  for (const row of rows) {
    const key = `${row.tenant_id}:${row.rule_key}`;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }
  return groups;
}

function toItem(row: PendingRow): CrmReminderItem {
  return {
    ruleLabel: reminderRuleByKey(row.rule_key)?.label ?? row.rule_key,
    summary: row.summary,
    severity: row.severity,
  };
}

async function markSent(owner: Client, ids: string[], recordEvent: boolean): Promise<void> {
  if (ids.length === 0) {
    return;
  }
  if (!recordEvent) {
    await owner.query(
      `update reminders
          set sent_at = now(), updated_at = now()
        where id = any($1::uuid[]) and sent_at is null`,
      [ids],
    );
    return;
  }
  await owner.query(
    `with updated as (
       update reminders
          set sent_at = now(), updated_at = now()
        where id = any($1::uuid[]) and sent_at is null
        returning id, tenant_id
     )
     insert into reminder_events (tenant_id, reminder_id, event)
     select tenant_id, id, 'sent' from updated`,
    [ids],
  );
}

async function recordUrged(owner: Client, ids: string[]): Promise<void> {
  if (ids.length === 0) {
    return;
  }
  await owner.query(
    `insert into reminder_events (tenant_id, reminder_id, event, note)
     select r.tenant_id, r.id, 'urged', '24 小时强提醒催办'
       from reminders r
      where r.id = any($1::uuid[])`,
    [ids],
  );
}

export async function deliverPendingCrmReminders(
  owner: Client,
  options: {
    now?: Date;
    dispatch?: (input: CrmReminderLike) => Promise<DispatchResult[]>;
  } = {},
): Promise<ReminderDeliverySummary> {
  const now = options.now ?? new Date();
  const quietHours = isQuietHour(crmLocalHour(now));
  const strongKeys = strongRuleKeys();
  const dispatch = options.dispatch ?? notifyCrmReminder;

  let delivered = 0;
  let urged = 0;
  let failed = 0;
  let groups = 0;

  // 1. 首次外发：夜间只处理强提醒
  {
    const params: unknown[] = [DELIVERY_BATCH];
    let sql = `select id, tenant_id, rule_key, summary, severity
                 from reminders
                where status = 'open' and sent_at is null`;
    if (quietHours) {
      if (strongKeys.length === 0) {
        return { delivered: 0, urged: 0, groups: 0, failed: 0, quietHours: true };
      }
      params.push(strongKeys);
      sql += ` and rule_key = any($2::text[])`;
    }
    sql += ` order by created_at limit $1`;

    const { rows } = await owner.query<PendingRow>(sql, params);
    const pendingGroups = groupByRule(rows);
    groups += pendingGroups.size;

    for (const group of pendingGroups.values()) {
      let results: DispatchResult[];
      try {
        results = await dispatch({ items: group.map(toItem) });
      } catch (error) {
        failed += group.length;
        log("warn", "crm_reminder_delivery_failed", {
          rule_key: group[0]?.rule_key,
          count: group.length,
          error: errorMessage(error),
        });
        continue;
      }
      const hasJob = results.length > 0;
      const anyOk = results.some((result) => result.ok);
      if (hasJob && !anyOk) {
        failed += group.length;
        log("warn", "crm_reminder_delivery_failed", {
          rule_key: group[0]?.rule_key,
          count: group.length,
          error: results.find((result) => result.error)?.error ?? null,
        });
        continue;
      }
      await markSent(owner, group.map((row) => row.id), hasJob);
      delivered += group.length;
      if (!hasJob) {
        log("info", "crm_reminder_delivery_no_channel", {
          rule_key: group[0]?.rule_key,
          count: group.length,
        });
      }
    }
  }

  // 2. 强提醒 24 小时催办：不受免打扰限制；L1 后继续，直至确认/终止
  if (strongKeys.length > 0) {
    const { rows } = await owner.query<PendingRow>(
      `select r.id, r.tenant_id, r.rule_key, r.summary, r.severity
         from reminders r
        where r.rule_key = any($1::text[])
          and r.status = 'open'
          and r.sent_at is not null
          and coalesce(
                (select max(e.created_at)
                   from reminder_events e
                  where e.reminder_id = r.id and e.event in ('sent', 'urged')),
                r.sent_at
              ) <= now() - ($2::int * interval '1 hour')
        order by r.created_at
        limit $3`,
      [strongKeys, URGE_INTERVAL_HOURS, DELIVERY_BATCH],
    );
    const urgeGroups = groupByRule(rows);
    groups += urgeGroups.size;

    for (const group of urgeGroups.values()) {
      let results: DispatchResult[];
      try {
        results = await dispatch({ items: group.map(toItem) });
      } catch (error) {
        failed += group.length;
        log("warn", "crm_reminder_urge_failed", {
          rule_key: group[0]?.rule_key,
          count: group.length,
          error: errorMessage(error),
        });
        continue;
      }
      const hasJob = results.length > 0;
      const anyOk = results.some((result) => result.ok);
      if (hasJob && !anyOk) {
        failed += group.length;
        log("warn", "crm_reminder_urge_failed", {
          rule_key: group[0]?.rule_key,
          count: group.length,
          error: results.find((result) => result.error)?.error ?? null,
        });
        continue;
      }
      // 无渠道时也记一次 urged，避免每轮重试
      await recordUrged(owner, group.map((row) => row.id));
      urged += group.length;
    }
  }

  return { delivered, urged, groups, failed, quietHours };
}
