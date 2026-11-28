"use server";

import { requireSession } from "@/lib/auth/session";
import type { MergeAccountSnapshot } from "@/lib/crm/account-merge";
import { loadMergeSnapshots } from "@/lib/crm/merge-snapshot";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { resolveContextPermissions } from "@/lib/permissions/server";

export type MergePreviewResult =
  | { ok: true; account: MergeAccountSnapshot; candidate: MergeAccountSnapshot }
  | { ok: false; message: string };

/**
 * 合并弹窗的字段对比数据（提交人视角）。
 *
 * 只做读取：可见性由 crm_accounts 的 RLS 收口（两边都必须可读），
 * 另外要求当前账号具备 crm:merge 功能权限，避免无合并能力的人拿到对比数据。
 */
export async function loadMergePreview(input: {
  accountId: string;
  candidateId: string;
}): Promise<MergePreviewResult> {
  try {
    const accountId = typeof input.accountId === "string" ? input.accountId.trim() : "";
    const candidateId = typeof input.candidateId === "string" ? input.candidateId.trim() : "";
    if (!accountId || !candidateId) {
      throw new Error("请选择要对比的客户");
    }
    if (accountId === candidateId) {
      throw new Error("不能与自身合并");
    }

    const session = await requireSession();
    const context = await resolveUserContext(session.userId);

    const snapshots = await withUserContext(context, async (client) => {
      const permissions = await resolveContextPermissions(client, context);
      if (!permissions.grants.has("crm:merge")) {
        throw new Error("当前账号没有合并客户的权限");
      }

      const byId = await loadMergeSnapshots(client, [accountId, candidateId]);
      const account = byId.get(accountId);
      const candidate = byId.get(candidateId);
      if (!account || !candidate) {
        throw new Error("客户不存在、无权限、已归档或已合并，无法对比");
      }
      return { account, candidate };
    });

    return { ok: true, ...snapshots };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}
