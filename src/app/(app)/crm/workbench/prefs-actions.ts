"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";

import { WORKBENCH_PAGE_KEY, WORKBENCH_WIDGET_KEYS } from "./widgets";

export type WorkbenchPrefsResult = { ok: true; message: string } | { ok: false; message: string };

/** 保存个人工作台展示项：只影响本人的 user_ui_prefs 行 */
export async function saveWorkbenchPrefs(widgets: string[]): Promise<WorkbenchPrefsResult> {
  try {
    const selected = Array.isArray(widgets)
      ? widgets.filter((item) => WORKBENCH_WIDGET_KEYS.includes(item))
      : [];

    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "profile:edit_self", {
        kind: "membership",
        id: context.activeMembershipId ?? undefined,
        departmentId: context.activeDepartmentId,
        ownerUserId: context.userId,
      });
      await client.query(
        `insert into user_ui_prefs (tenant_id, user_id, page_key, prefs)
         values ($1, $2, $3, jsonb_build_object('widgets', $4::jsonb))
         on conflict (tenant_id, user_id, page_key) do update
            set prefs = jsonb_set(user_ui_prefs.prefs, '{widgets}', $4::jsonb, true),
                updated_at = now()`,
        [context.tenantId, context.userId, WORKBENCH_PAGE_KEY, JSON.stringify(selected)],
      );
    });

    revalidatePath("/crm/workbench", "layout");
    return { ok: true, message: "工作台展示项已保存" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}
