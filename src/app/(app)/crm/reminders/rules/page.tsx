import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { emptyState, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

export const dynamic = "force-dynamic";

/** 提醒规则已并入 CRM 设置，旧地址直达对应 tab */
export default async function ReminderRulesPage() {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法查看提醒规则。</div>
      </section>
    );
  }

  const permission = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    return {
      canRead: permissions.grants.has("crm:reminder_read"),
      canManage: permissions.grants.has("crm:reminder_manage"),
    };
  });

  if (!permission.canRead) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有「查看提醒」权限。</div>
      </section>
    );
  }

  // 规则维护已并入 CRM 设置；只有查看权限的账号回提醒中心
  redirect(permission.canManage ? "/crm/settings?tab=reminder" : "/crm/reminders");
}
