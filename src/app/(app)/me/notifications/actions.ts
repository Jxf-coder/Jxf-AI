"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { requireSession } from "@/lib/auth/session";
import { invalidateShellBellCounts } from "@/lib/bell-counts";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";

type ActionResult = { ok: true } | { ok: false; message: string };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 站内通知已读：只更新本人通知。
 * 权限由库内 RLS 收口（tenant + user_id = 当前用户），越权更新为 0 行。
 */
export async function markNotificationRead(id: string): Promise<ActionResult> {
  try {
    const notificationId = typeof id === "string" ? id.trim() : "";
    if (!UUID_PATTERN.test(notificationId)) {
      return { ok: false, message: "通知标识格式不正确" };
    }

    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    await withUserContext(context, async (client) => {
      await client.query(
        `update user_notifications
            set read_at = now()
          where id = $1
            and tenant_id = $2
            and user_id = $3
            and read_at is null`,
        [notificationId, context.tenantId, context.userId],
      );
    });

    invalidateShellBellCounts();
    revalidatePath("/me/notifications");
    return { ok: true };
  } catch {
    return { ok: false, message: "操作失败，请稍后重试" };
  }
}

/** 一键把本人全部未读通知标为已读 */
export async function markAllNotificationsRead(): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    await withUserContext(context, async (client) => {
      await client.query(
        `update user_notifications
            set read_at = now()
          where tenant_id = $1
            and user_id = $2
            and read_at is null`,
        [context.tenantId, context.userId],
      );
    });

    invalidateShellBellCounts();
    revalidatePath("/me/notifications");
    return { ok: true };
  } catch {
    return { ok: false, message: "操作失败，请稍后重试" };
  }
}
