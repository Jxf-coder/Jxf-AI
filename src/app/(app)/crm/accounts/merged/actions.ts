"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { canAccessMergeArchive } from "@/lib/crm/merge-archive-access";
import {
  loadMergeAuditChanges,
  type MergeArchiveAuditChange,
} from "@/lib/crm/merge-archive";
import { requireContextPermission } from "@/lib/permissions/server";

export type MergeArchiveActionResult =
  | { ok: true; message: string }
  | { ok: false; message: string };

export type MergeArchiveAuditResult =
  | { ok: true; changes: MergeArchiveAuditChange[] }
  | { ok: false; message: string };

const MAX_NOTE_LENGTH = 200;

/** 标记 / 撤销「已合并档案」的核对状态 */
export async function markMergeArchiveChecked(input: {
  sourceAccountId: string;
  note?: string;
  undo?: boolean;
}): Promise<MergeArchiveActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    if (!canAccessMergeArchive(context.userId)) {
      throw new Error("没有权限执行该操作");
    }

    const sourceAccountId = String(input.sourceAccountId ?? "").trim();
    if (!sourceAccountId) {
      throw new Error("缺少待核对的档案标识");
    }
    const note = String(input.note ?? "").trim();
    if (note.length > MAX_NOTE_LENGTH) {
      throw new Error(`备注不超过 ${MAX_NOTE_LENGTH} 字符`);
    }
    const undo = Boolean(input.undo);

    await withUserContext(context, async (client) => {
      const source = await client.query<{
        id: string;
        code: string;
        department_id: string;
        owner_user_id: string | null;
        target_code: string | null;
      }>(
        `select s.id, s.code, s.department_id, s.owner_user_id, t.code as target_code
           from crm_accounts s
           left join crm_accounts t on t.id = s.merged_into_id
          where s.id = $1
            and s.archived_at is not null
            and s.merged_into_id is not null`,
        [sourceAccountId],
      );
      const row = source.rows[0];
      if (!row) {
        throw new Error("档案不存在或不是已合并档案");
      }

      await requireContextPermission(client, context, "crm:write", {
        kind: "crm_account",
        id: row.id,
        departmentId: row.department_id,
        ownerUserId: row.owner_user_id,
      });

      await client.query(
        `update crm_accounts
            set merge_checked_at = $2,
                merge_checked_by = $3,
                merge_note = $4,
                updated_at = now()
          where id = $1
            and archived_at is not null
            and merged_into_id is not null`,
        [
          row.id,
          undo ? null : new Date().toISOString(),
          undo ? null : context.userId,
          undo ? null : note || null,
        ],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: row.department_id,
        action: "crm.account.merge_checked",
        targetType: "crm_account",
        targetId: row.id,
        payload: {
          sourceCode: row.code,
          targetCode: row.target_code,
          undone: undo,
          note: note || null,
        },
      });
    });

    revalidatePath("/crm/accounts/merged");
    return { ok: true, message: undo ? "已撤销核对标记" : "已标记为已核对" };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "操作失败，请稍后重试" };
  }
}

/** 详情抽屉按需读取合并时的字段选择；审计被裁剪时返回空数组 */
export async function fetchMergeAuditChanges(
  sourceAccountId: string,
): Promise<MergeArchiveAuditResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    if (!canAccessMergeArchive(context.userId)) {
      throw new Error("没有权限执行该操作");
    }

    const id = String(sourceAccountId ?? "").trim();
    if (!id) {
      throw new Error("缺少待核对的档案标识");
    }

    const changes = await withUserContext(context, (client) =>
      loadMergeAuditChanges(client, context.tenantId, id),
    );
    return { ok: true, changes };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "读取失败，请稍后重试" };
  }
}
