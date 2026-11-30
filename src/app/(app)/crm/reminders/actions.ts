"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import { invalidateShellBellCounts } from "@/lib/bell-counts";
import { reminderRuleByKey } from "@/lib/crm/reminder-rules";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";
import { notifyCrmReminder } from "@/lib/notifications/events";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";

type ActionResult = { ok: true; message: string } | { ok: false; message: string };

/** 稍后提醒的时长白名单（小时） */
const SNOOZE_HOURS = [1, 4, 24, 72];

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

type Transition = "ack" | "snooze" | "done";

const TRANSITION_META: Record<
  Transition,
  { action: string; message: string }
> = {
  ack: { action: "reminder.ack", message: "已确认提醒" },
  snooze: { action: "reminder.snooze", message: "已设置稍后提醒" },
  done: { action: "reminder.done", message: "提醒已标记完成" },
};

async function applyTransition(
  reminderId: string,
  kind: Transition,
  hours?: number,
): Promise<ActionResult> {
  try {
    const id = text(reminderId);
    if (!id) {
      throw new Error("提醒不存在");
    }
    if (kind === "snooze" && (!hours || !SNOOZE_HOURS.includes(hours))) {
      throw new Error("请选择有效的稍后时长");
    }

    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    await withUserContext(context, async (client) => {
      const current = await client.query<{
        rule_key: string;
        department_id: string | null;
        assignee_user_id: string | null;
      }>(
        "select rule_key, department_id, assignee_user_id from reminders where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      const reminder = current.rows[0];
      if (!reminder) {
        throw new Error("提醒不存在或你无权处理");
      }

      // SELF 范围的查看权限必须带资源上下文，否则守卫无法判定归属会直接拒绝
      await requireContextPermission(client, context, "crm:reminder_read", {
        kind: "reminder",
        id,
        departmentId: reminder.department_id,
        ownerUserId: reminder.assignee_user_id,
      });

      // 状态流转统一走「未处理」的前置条件，已处理的提醒不重复写
      const updated =
        kind === "ack"
          ? await client.query<{ id: string }>(
              `update reminders
                  set status = 'acked', acked_at = now(), snoozed_until = null, updated_at = now()
                where id = $1 and tenant_id = $2 and status in ('open', 'snoozed')
                returning id`,
              [id, context.tenantId],
            )
          : kind === "snooze"
            ? await client.query<{ id: string }>(
                `update reminders
                    set status = 'snoozed',
                        snoozed_until = now() + ($3::int * interval '1 hour'),
                        updated_at = now()
                  where id = $1 and tenant_id = $2 and status in ('open', 'snoozed', 'acked')
                  returning id`,
                [id, context.tenantId, hours],
              )
            : await client.query<{ id: string }>(
                `update reminders
                    set status = 'done', updated_at = now()
                  where id = $1 and tenant_id = $2 and status in ('open', 'snoozed', 'acked')
                  returning id`,
                [id, context.tenantId],
              );

      if (updated.rowCount === 0) {
        throw new Error("该提醒已处理，或你无权修改");
      }

      await client.query(
        `insert into reminder_events (tenant_id, reminder_id, event, actor_user_id, note)
         values ($1, $2, $3, $4, $5)`,
        [
          context.tenantId,
          id,
          kind === "ack" ? "acked" : kind === "snooze" ? "snoozed" : "done",
          context.userId,
          kind === "snooze" ? `稍后 ${hours} 小时` : null,
        ],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: reminder.department_id,
        action: TRANSITION_META[kind].action,
        targetType: "reminder",
        targetId: id,
        payload: {
          ruleKey: reminder.rule_key,
          hours: kind === "snooze" ? hours : null,
          source: "crm_reminder_center",
        },
      });
    });

    revalidatePath("/crm/reminders");
    revalidatePath("/crm/workbench");
    invalidateShellBellCounts();
    return { ok: true, message: TRANSITION_META[kind].message };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

export async function ackReminder(reminderId: string): Promise<ActionResult> {
  return applyTransition(reminderId, "ack");
}

export async function snoozeReminder(reminderId: string, hours: number): Promise<ActionResult> {
  return applyTransition(reminderId, "snooze", hours);
}

export async function doneReminder(reminderId: string): Promise<ActionResult> {
  return applyTransition(reminderId, "done");
}

/**
 * 督办：催办一条仍未处理的提醒。
 *
 * reminders 的 UPDATE RLS 只校验负责人或部门可写，比 crm:reminder_urge 更宽，
 * 因此必须在这里显式判定权限键；事件写入 `urged` 同时重置 24 小时自动催办计时。
 */
export async function urgeReminder(reminderId: string): Promise<ActionResult> {
  try {
    const id = text(reminderId);
    if (!id) {
      throw new Error("提醒不存在");
    }

    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    let notifyTarget: { ruleLabel: string; summary: string; severity: string } | null = null;

    await withUserContext(context, async (client) => {
      const current = await client.query<{
        rule_key: string;
        summary: string;
        severity: string;
        status: string;
        department_id: string | null;
        assignee_user_id: string | null;
      }>(
        `select rule_key, summary, severity, status, department_id, assignee_user_id
           from reminders
          where id = $1 and tenant_id = $2`,
        [id, context.tenantId],
      );
      const reminder = current.rows[0];
      if (!reminder) {
        throw new Error("提醒不存在或你无权处理");
      }
      if (reminder.status === "done") {
        throw new Error("该提醒已完成，无需督办");
      }

      await requireContextPermission(client, context, "crm:reminder_urge", {
        kind: "reminder",
        id,
        departmentId: reminder.department_id,
        ownerUserId: reminder.assignee_user_id,
      });

      await client.query(
        `insert into reminder_events (tenant_id, reminder_id, event, actor_user_id, note)
         values ($1, $2, 'urged', $3, '主管督办')`,
        [context.tenantId, id, context.userId],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: reminder.department_id,
        action: "reminder.urge",
        targetType: "reminder",
        targetId: id,
        payload: { ruleKey: reminder.rule_key, source: "crm_reminder_center" },
      });

      notifyTarget = {
        ruleLabel: reminderRuleByKey(reminder.rule_key)?.label ?? reminder.rule_key,
        summary: reminder.summary,
        severity: reminder.severity,
      };
    });

    // 通知失败不影响督办事件落库，避免“督办成功但请求报错”的假失败
    if (notifyTarget) {
      try {
        await notifyCrmReminder({ items: [notifyTarget] });
      } catch (error) {
        log("warn", "crm_reminder_manual_urge_notify_failed", {
          reminder_id: id,
          error: errorMessage(error),
        });
      }
    }

    revalidatePath("/crm/reminders");
    revalidatePath("/crm/workbench");
    invalidateShellBellCounts();
    return { ok: true, message: "已督办，并已通知订阅渠道" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** L1 终止单条提醒的后续升级 */
export async function stopEscalation(reminderId: string): Promise<ActionResult> {
  try {
    const id = text(reminderId);
    if (!id) {
      throw new Error("提醒不存在");
    }

    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    if (context.accessLevel !== "L1") {
      throw new Error("只有 L1 可以终止提醒升级");
    }

    await withUserContext(context, async (client) => {
      const current = await client.query<{
        rule_key: string;
        department_id: string | null;
        assignee_user_id: string | null;
      }>(
        "select rule_key, department_id, assignee_user_id from reminders where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      const reminder = current.rows[0];
      if (!reminder) {
        throw new Error("提醒不存在或你无权处理");
      }

      // 终止升级属于红线告警操作，走 crm:alert_close 而不是普通查看权限
      await requireContextPermission(client, context, "crm:alert_close", {
        kind: "reminder",
        id,
        departmentId: reminder.department_id,
        ownerUserId: reminder.assignee_user_id,
      });

      const updated = await client.query<{ id: string }>(
        `update reminders
            set escalation_stopped = true, updated_at = now()
          where id = $1 and tenant_id = $2 and escalation_stopped = false
          returning id`,
        [id, context.tenantId],
      );
      if (updated.rowCount === 0) {
        throw new Error("该提醒不在升级中，或你无权修改");
      }

      await client.query(
        `insert into reminder_events (tenant_id, reminder_id, event, actor_user_id, note)
         values ($1, $2, 'escalation_stopped', $3, 'L1 终止升级')`,
        [context.tenantId, id, context.userId],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: reminder.department_id,
        action: "reminder.terminate",
        targetType: "reminder",
        targetId: id,
        payload: { ruleKey: reminder.rule_key, source: "crm_reminder_center" },
      });
    });

    revalidatePath("/crm/reminders");
    revalidatePath("/crm/workbench");
    invalidateShellBellCounts();
    return { ok: true, message: "已终止升级" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}
