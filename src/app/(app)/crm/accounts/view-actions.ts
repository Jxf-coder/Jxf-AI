"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { PoolClient } from "pg";

import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext, type UserContext } from "@/lib/db/user-context";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";

import {
  ACCOUNT_VIEW_MAX,
  ACCOUNT_VIEW_PAGE_KEY,
  parseAccountViews,
  type AccountSavedView,
} from "./query";

const MAX_NAME_LENGTH = 40;
const MAX_QUERY_LENGTH = 2000;

async function readViews(client: PoolClient, context: UserContext): Promise<AccountSavedView[]> {
  const result = await client.query<{ prefs: unknown }>(
    "select prefs from user_ui_prefs where tenant_id = $1 and user_id = $2 and page_key = $3",
    [context.tenantId, context.userId, ACCOUNT_VIEW_PAGE_KEY],
  );
  return parseAccountViews(result.rows[0]?.prefs ?? null);
}

/** 视图列表整体覆盖写回，保留 prefs 里其它页面偏好键 */
async function writeViews(
  client: PoolClient,
  context: UserContext,
  views: AccountSavedView[],
): Promise<void> {
  await client.query(
    `insert into user_ui_prefs (tenant_id, user_id, page_key, prefs)
     values ($1, $2, $3, jsonb_build_object('views', $4::jsonb))
     on conflict (tenant_id, user_id, page_key) do update
        set prefs = jsonb_set(user_ui_prefs.prefs, '{views}', $4::jsonb, true),
            updated_at = now()`,
    [context.tenantId, context.userId, ACCOUNT_VIEW_PAGE_KEY, JSON.stringify(views)],
  );
}

/** 保存当前查询条件为个人视图；同名视图直接覆盖，不产生重复项 */
export async function saveAccountView(input: {
  name: string;
  query: string;
}): Promise<{ ok: boolean; message: string }> {
  try {
    const name = input.name.trim();
    const query = input.query.trim();
    if (!name) {
      throw new Error("请填写视图名称");
    }
    if (name.length > MAX_NAME_LENGTH) {
      throw new Error(`视图名称最多 ${MAX_NAME_LENGTH} 个字`);
    }
    if (!query.startsWith("/crm/accounts")) {
      throw new Error("只支持保存客户查询页的条件");
    }
    if (query.length > MAX_QUERY_LENGTH) {
      throw new Error("查询条件过长，请精简后再保存");
    }

    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    let replaced = false;
    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:read", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });

      const views = await readViews(client, context);
      const existing = views.find((view) => view.name === name);
      replaced = Boolean(existing);
      const next: AccountSavedView[] = existing
        ? views.map((view) => (view.name === name ? { ...view, query } : view))
        : [
            ...views,
            { id: crypto.randomUUID(), name, query, createdAt: new Date().toISOString() },
          ];
      if (next.length > ACCOUNT_VIEW_MAX) {
        throw new Error(`最多保存 ${ACCOUNT_VIEW_MAX} 个视图，请先删除不用的`);
      }
      await writeViews(client, context, next);
    });

    revalidatePath("/crm/accounts");
    return {
      ok: true,
      message: replaced ? `已更新视图「${name}」` : `已保存视图「${name}」`,
    };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 删除个人视图；视图属于本人，越权或已删除按不存在处理 */
export async function deleteAccountView(viewId: string): Promise<{ ok: boolean; message: string }> {
  try {
    const id = viewId.trim();
    if (!id) {
      throw new Error("缺少视图标识");
    }

    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:read", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });

      const views = await readViews(client, context);
      const next = views.filter((view) => view.id !== id);
      if (next.length === views.length) {
        throw new Error("视图不存在或已被删除");
      }
      await writeViews(client, context, next);
    });

    revalidatePath("/crm/accounts");
    return { ok: true, message: "已删除视图" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}
