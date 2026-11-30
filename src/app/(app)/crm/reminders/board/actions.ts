"use server";

import { headers } from "next/headers";

import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { loadReminderBoard } from "./load";
import type { ReminderBoard } from "./types";

export type ReminderBoardResult =
  | { ok: true; board: ReminderBoard }
  | { ok: false; message: string };

/** 团队看板只读刷新：30 秒轮询由客户端驱动，权限与可见范围与首屏一致 */
export async function refreshReminderBoard(): Promise<ReminderBoardResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    if (context.accessLevel !== "L1" && context.accessLevel !== "L2") {
      return { ok: false, message: "团队看板仅对 L1 / L2 开放" };
    }

    const board = await withUserContext(context, async (client) => {
      const permissions = await resolveContextPermissions(client, context);
      if (!permissions.grants.has("crm:reminder_read")) {
        throw new Error("当前账号没有「查看提醒」权限");
      }
      return loadReminderBoard(client, context.tenantId);
    });
    return { ok: true, board };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}
