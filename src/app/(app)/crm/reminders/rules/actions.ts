"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import {
  normalizeSeverity,
  reminderRuleByKey,
  thresholdToMinutes,
} from "@/lib/crm/reminder-rules";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";

type ActionResult = { ok: true; message: string } | { ok: false; message: string };

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function refresh(): void {
  revalidatePath("/crm/reminders/rules");
  revalidatePath("/crm/reminders");
}

/**
 * 保存当前部门的提醒规则覆盖。
 * 规则定义与阈值范围来自代码目录，库内只落部门级覆盖值。
 */
export async function saveReminderRule(input: {
  ruleKey: string;
  enabled: boolean;
  severity: string;
  threshold: number;
}): Promise<ActionResult> {
  try {
    const rule = reminderRuleByKey(text(input.ruleKey));
    if (!rule) {
      throw new Error("提醒规则不存在");
    }
    if (!rule.overridable) {
      throw new Error("该规则阈值固定，不支持部门覆盖");
    }
    const severity = text(input.severity);
    if (!["normal", "high", "critical"].includes(severity)) {
      throw new Error("请选择有效的提醒级别");
    }
    const threshold = Number(input.threshold);
    if (!Number.isInteger(threshold) || threshold < rule.min || threshold > rule.max) {
      throw new Error(`阈值需为 ${rule.min} 到 ${rule.max} 之间的整数`);
    }
    const enabled = input.enabled === true;

    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const departmentId = context.activeDepartmentId;
    if (!departmentId) {
      throw new Error("当前账号没有生效部门，无法保存提醒规则");
    }

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:reminder_manage", {
        kind: "department",
        id: departmentId,
        departmentId,
      });

      await client.query(
        `insert into reminder_rules
           (tenant_id, department_id, rule_key, enabled, severity, threshold_minutes, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (tenant_id, department_id, rule_key) do update
            set enabled = excluded.enabled,
                severity = excluded.severity,
                threshold_minutes = excluded.threshold_minutes,
                updated_by = excluded.updated_by,
                updated_at = now()`,
        [
          context.tenantId,
          departmentId,
          rule.key,
          enabled,
          normalizeSeverity(severity),
          thresholdToMinutes(rule, threshold),
          context.userId,
        ],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: "reminder.rule.update",
        targetType: "reminder_rule",
        targetId: rule.key,
        payload: {
          ruleKey: rule.key,
          enabled,
          severity,
          threshold,
          unit: rule.unit,
          thresholdMinutes: thresholdToMinutes(rule, threshold),
        },
      });
    });

    refresh();
    return { ok: true, message: "提醒规则已保存" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 恢复默认：删除当前部门的覆盖行，之后按代码默认值执行 */
export async function resetReminderRule(ruleKey: string): Promise<ActionResult> {
  try {
    const rule = reminderRuleByKey(text(ruleKey));
    if (!rule) {
      throw new Error("提醒规则不存在");
    }

    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const departmentId = context.activeDepartmentId;
    if (!departmentId) {
      throw new Error("当前账号没有生效部门，无法修改提醒规则");
    }

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:reminder_manage", {
        kind: "department",
        id: departmentId,
        departmentId,
      });

      await client.query(
        `delete from reminder_rules
          where tenant_id = $1 and department_id = $2 and rule_key = $3`,
        [context.tenantId, departmentId, rule.key],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: "reminder.rule.reset",
        targetType: "reminder_rule",
        targetId: rule.key,
        payload: { ruleKey: rule.key },
      });
    });

    refresh();
    return { ok: true, message: "已恢复默认规则" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}
