"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { requireSession } from "@/lib/auth/session";
import { invalidateShellBellCounts } from "@/lib/bell-counts";
import {
  REJECT_REASON_REQUIRED_MESSAGE,
  clampRejectReason,
  isRejectReasonFilled,
} from "@/lib/crm/approval-reason";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { loadNotifyEmail, notifyApprovalDecision } from "@/lib/notifications/approval";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";

type SampleApprovalResult = { ok: true; message: string } | { ok: false; message: string };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveShipmentId(raw: string): string {
  const id = typeof raw === "string" ? raw.trim() : "";
  if (!UUID_PATTERN.test(id)) {
    throw new Error("寄样单标识格式不正确");
  }
  return id;
}

/** 把库内函数抛出的错误翻译成可读提示 */
function translateApprovalError(error: unknown): string {
  const pg = error as { code?: string; message?: string };
  const raw = typeof pg?.message === "string" ? pg.message.trim() : "";
  switch (pg?.code) {
    case "42501":
      return raw || "没有权限执行该操作";
    case "23514":
    case "22023":
    case "P0002":
      return raw || "当前状态不允许该操作";
    default:
      return toPermissionMessage(error);
  }
}

/** 提交寄样审批：L3 → L2、L2 → L1；L1 免审直接通过 */
export async function submitSampleShipmentApproval(
  shipmentId: string,
): Promise<SampleApprovalResult> {
  try {
    const id = resolveShipmentId(shipmentId);
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const status = await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "trade:sample_write");
      const result = await client.query<{ data: { status?: string } | null }>(
        "select app.sample_shipment_submit($1) as data",
        [id],
      );
      return typeof result.rows[0]?.data?.status === "string" ? result.rows[0].data.status : "";
    });

    revalidatePath("/crm/samples");
    revalidatePath("/me/approvals");
    invalidateShellBellCounts();
    return {
      ok: true,
      message: status === "approved" ? "已提交并直接通过（L1 免审）" : "已提交审批，等待上级处理",
    };
  } catch (error) {
    return { ok: false, message: translateApprovalError(error) };
  }
}

/** 审批寄样单：通过或驳回（驳回必须填写原因），结果通知提交人 */
export async function decideSampleShipmentApproval(
  shipmentId: string,
  approve: boolean,
  note: string,
): Promise<SampleApprovalResult> {
  try {
    const id = resolveShipmentId(shipmentId);
    const reason = clampRejectReason(typeof note === "string" ? note : "");
    if (!approve && !isRejectReasonFilled(reason)) {
      return { ok: false, message: REJECT_REASON_REQUIRED_MESSAGE };
    }
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    let notice:
      | {
          code: string;
          accountName: string | null;
          approverName: string | null;
          submitterEmail: string | null;
          submitterUserId: string | null;
        }
      | null = null;

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "trade:sample_write");
      const result = await client.query<{
        data: { code?: string; status?: string; submitted_by?: string | null } | null;
      }>("select app.sample_shipment_decide($1, $2, $3) as data", [id, approve, reason || null]);
      const data = result.rows[0]?.data;
      if (!data?.code) {
        throw new Error("寄样单审批失败，请刷新后重试");
      }

      const meta = await client.query<{ account_name: string | null }>(
        `select a.name as account_name
           from sample_shipments s
           left join crm_accounts a on a.id = s.account_id
          where s.id = $1 and s.tenant_id = $2`,
        [id, context.tenantId],
      );
      const approver = await client.query<{ name: string | null }>(
        "select name from users where id = $1",
        [context.userId],
      );
      notice = {
        code: data.code,
        accountName: meta.rows[0]?.account_name?.trim() || null,
        approverName: approver.rows[0]?.name?.trim() || null,
        submitterEmail: await loadNotifyEmail(client, data.submitted_by ?? null),
        submitterUserId: data.submitted_by ?? null,
      };
    });

    revalidatePath("/crm/samples");
    revalidatePath("/me/approvals");
    invalidateShellBellCounts();
    const noticeData = notice as {
      code: string;
      accountName: string | null;
      approverName: string | null;
      submitterEmail: string | null;
      submitterUserId: string | null;
    } | null;
    if (noticeData) {
      await notifyApprovalDecision({
        docType: "寄样单",
        code: noticeData.code,
        accountName: noticeData.accountName,
        decision: approve ? "approved" : "rejected",
        approverName: noticeData.approverName,
        note: reason || null,
        at: new Date().toISOString(),
        path: "/crm/samples",
        submitterEmail: noticeData.submitterEmail,
        submitterUserId: noticeData.submitterUserId,
        tenantId: context.tenantId,
      });
    }
    return { ok: true, message: approve ? "寄样审批已通过" : "已驳回该寄样单" };
  } catch (error) {
    return { ok: false, message: translateApprovalError(error) };
  }
}
