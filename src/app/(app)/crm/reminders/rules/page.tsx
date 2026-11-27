import { headers } from "next/headers";

import { pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import {
  normalizeSeverity,
  REMINDER_RULES,
  thresholdFromMinutes,
  type ReminderRuleConfig,
} from "@/lib/crm/reminder-rules";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { ReminderRulesClient } from "./ReminderRulesClient";
import { EmptyState } from "@/components/knowledge/EmptyState";

export const dynamic = "force-dynamic";

interface OverrideRow {
  rule_key: string;
  enabled: boolean;
  severity: string;
  threshold_minutes: number;
}

export default async function ReminderRulesPage() {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有有效任用，无法查看提醒规则。</EmptyState>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    const canRead = permissions.grants.has("crm:reminder_read");
    const canManage = permissions.grants.has("crm:reminder_manage");
    if (!canRead) {
      return { canRead: false, canManage: false, rows: [] as OverrideRow[] };
    }
    const rows = context.activeDepartmentId
      ? await client.query<OverrideRow>(
          `select rule_key, enabled, severity, threshold_minutes
             from reminder_rules
            where tenant_id = $1 and department_id = $2`,
          [context.tenantId, context.activeDepartmentId],
        )
      : { rows: [] as OverrideRow[] };
    return { canRead: true, canManage, rows: rows.rows };
  });

  if (!data.canRead) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有「查看提醒」权限。</EmptyState>
      </section>
    );
  }

  const overrides = new Map(data.rows.map((row) => [row.rule_key, row]));
  const rules: ReminderRuleConfig[] = REMINDER_RULES.map((rule) => {
    const override = overrides.get(rule.key);
    return {
      ...rule,
      enabled: override ? override.enabled : true,
      configured: Boolean(override),
      severity: override ? normalizeSeverity(override.severity) : rule.severity,
      threshold: override ? thresholdFromMinutes(rule, override.threshold_minutes) : rule.threshold,
    };
  });

  return (
    <ReminderRulesClient
      rules={rules}
      canManage={data.canManage}
      departmentName={context.activeDepartmentName ?? "当前部门"}
    />
  );
}
