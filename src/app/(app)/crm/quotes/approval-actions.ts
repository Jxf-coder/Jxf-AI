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
import { collectOutwardChineseIssues, outwardChineseMessage } from "@/lib/crm/outward-text";
import { resolveSelectableQuoteContact } from "@/lib/crm/quote-contact";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { loadNotifyEmail, notifyApprovalDecision } from "@/lib/notifications/approval";
import { toPermissionMessage } from "@/lib/permissions/guard";

import type { QuoteApprovalResult } from "./types";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveQuoteId(quoteId: string): string {
  const id = typeof quoteId === "string" ? quoteId.trim() : "";
  if (!UUID_PATTERN.test(id)) {
    throw new Error("报价单标识格式不正确");
  }
  return id;
}

/**
 * 把库内 SECURITY DEFINER 函数抛出的错误翻译成中文提示：
 * - 42501：无权限 / 不能审批自己提交的报价 / 等级不符；
 * - 23514、22023：业务状态或参数不满足；
 * - P0002：单据不存在。
 * 其余错误沿用统一权限映射。
 */
function translateApprovalError(error: unknown): string {
  const pg = error as { code?: string; message?: string };
  const raw = typeof pg?.message === "string" ? pg.message.trim() : "";
  switch (pg?.code) {
    case "42501":
      // 库内抽象的 permission denied / missing identity 统一给出通用提示
      if (!raw || raw === "permission denied" || raw === "missing identity") {
        return "没有权限执行该操作";
      }
      return raw;
    case "23514":
    case "22023":
    case "P0002":
      return raw || "当前状态不允许该操作";
    default:
      return toPermissionMessage(error);
  }
}

/** jsonb → 客户地址 / 国家（对外英文校验只用这两个字段） */
function readCustomerOutward(raw: unknown): { address: string; country: string } {
  const source = (raw ?? {}) as Record<string, unknown>;
  const pick = (key: string) =>
    typeof source[key] === "string" ? (source[key] as string) : "";
  return { address: pick("address"), country: pick("country") };
}

/** 读取快照里固化的对外联系方式（成员 id） */
function readSnapshotContactUserId(raw: unknown): string {
  if (!raw || typeof raw !== "object") {
    return "";
  }
  const value = (raw as Record<string, unknown>).contactUserId;
  return typeof value === "string" ? value.trim() : "";
}

/** 提交审批：L3 → L2、L2 → L1，L1 免审直接通过 */
export async function submitQuoteForApproval(quoteId: string): Promise<QuoteApprovalResult> {
  try {
    const id = resolveQuoteId(quoteId);
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const data = await withUserContext(context, async (client) => {
      // 提交前对库内最新数据做两道门禁：对外英文字段不得含中文、联系方式不得越权。
      const header = await client.query<{
        price_term_note: string | null;
        payment_term: string | null;
        port_loading: string | null;
        port_destination: string | null;
        remark: string | null;
        customer_info: Record<string, unknown> | null;
        letterhead_snapshot: Record<string, unknown> | null;
        account_address: string | null;
        account_country: string | null;
      }>(
        `select q.price_term_note, q.payment_term, q.port_loading, q.port_destination,
                q.remark, q.customer_info, q.letterhead_snapshot,
                a.address as account_address, a.country as account_country
           from quotes q
           left join crm_accounts a on a.id = q.account_id
          where q.id = $1 and q.tenant_id = $2`,
        [id, context.tenantId],
      );
      const row = header.rows[0];
      if (!row) {
        throw new Error("报价单不存在或你无权提交");
      }
      const items = await client.query<{
        line_no: number;
        name_cn: string | null;
        name_en: string | null;
        spec_cn: string | null;
        material: string | null;
        carton_spec: string | null;
        lead_time: string | null;
        remark: string | null;
      }>(
        `select line_no, name_cn, name_en, spec_cn, material, carton_spec,
                lead_time, remark
           from quote_items
          where quote_id = $1 and tenant_id = $2
          order by line_no`,
        [id, context.tenantId],
      );
      // 客户信息同样按对外单据口径取值：customer_info 优先，空字段回退客户档案
      const customerInfo = readCustomerOutward(row.customer_info);
      const issues = collectOutwardChineseIssues(
        {
          priceTermNote: row.price_term_note ?? "",
          paymentTerm: row.payment_term ?? "",
          portLoading: row.port_loading ?? "",
          portDestination: row.port_destination ?? "",
          remark: row.remark ?? "",
        },
        items.rows.map((item) => ({
          lineNo: item.line_no,
          nameEn: item.name_en ?? "",
          nameCn: item.name_cn ?? "",
          specCn: item.spec_cn ?? "",
          material: item.material ?? "",
          cartonSpec: item.carton_spec ?? "",
          leadTime: item.lead_time ?? "",
          remark: item.remark ?? "",
        })),
        {
          address: customerInfo.address || row.account_address || "",
          country: customerInfo.country || row.account_country || "",
        },
      );
      if (issues.length > 0) {
        throw new Error(outwardChineseMessage(issues));
      }
      const contactUserId = readSnapshotContactUserId(row.letterhead_snapshot);
      if (contactUserId) {
        await resolveSelectableQuoteContact(client, context, contactUserId);
      }

      const result = await client.query<{ data: Record<string, unknown> | null }>(
        "select app.quote_submit($1) as data",
        [id],
      );
      return result.rows[0]?.data ?? {};
    });

    revalidatePath("/crm/quotes");
    revalidatePath("/me/approvals");
    revalidatePath(`/crm/quotes/${id}/edit`);
    revalidatePath("/crm/quotes/query");
    invalidateShellBellCounts();
    const status = typeof data.approval_status === "string" ? data.approval_status : "";
    if (status === "approved") {
      return { ok: true, message: "审批已通过（L1 免审直接生效）" };
    }
    const required = typeof data.required_approver_level === "string" ? data.required_approver_level : "上级";
    return { ok: true, message: `已提交审批，等待 ${required} 审批` };
  } catch (error) {
    return { ok: false, message: translateApprovalError(error) };
  }
}

/** 撤回审批：仅提交人本人或 L1 可撤回待审批报价 */
export async function withdrawQuoteApproval(quoteId: string): Promise<QuoteApprovalResult> {
  try {
    const id = resolveQuoteId(quoteId);
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    await withUserContext(context, async (client) => {
      await client.query("select app.quote_withdraw($1) as data", [id]);
    });

    revalidatePath("/crm/quotes");
    revalidatePath("/me/approvals");
    revalidatePath(`/crm/quotes/${id}/edit`);
    revalidatePath("/crm/quotes/query");
    invalidateShellBellCounts();
    return { ok: true, message: "已撤回审批，报价单回到待提交状态" };
  } catch (error) {
    return { ok: false, message: translateApprovalError(error) };
  }
}

/** 审批决策：通过或驳回（驳回必须填写原因） */
export async function decideQuoteApproval(
  quoteId: string,
  approve: boolean,
  note: string,
): Promise<QuoteApprovalResult> {
  try {
    const id = resolveQuoteId(quoteId);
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
      await client.query("select app.quote_decide($1, $2, $3) as data", [id, approve, reason]);

      // 审批结果通知：取提交人与审批人信息，失败不影响审批本身
      const meta = await client.query<{
        code: string;
        submitted_by: string | null;
        account_name: string | null;
      }>(
        `select q.code, q.submitted_by, a.name as account_name
           from quotes q
           left join crm_accounts a on a.id = q.account_id
          where q.id = $1 and q.tenant_id = $2`,
        [id, context.tenantId],
      );
      const row = meta.rows[0];
      if (row) {
        const approver = await client.query<{ name: string | null }>(
          "select name from users where id = $1",
          [context.userId],
        );
        notice = {
          code: row.code,
          accountName: row.account_name?.trim() || null,
          approverName: approver.rows[0]?.name?.trim() || null,
          submitterEmail: await loadNotifyEmail(client, row.submitted_by),
          submitterUserId: row.submitted_by,
        };
      }
    });

    revalidatePath("/crm/quotes");
    revalidatePath("/me/approvals");
    revalidatePath(`/crm/quotes/${id}/edit`);
    revalidatePath("/crm/quotes/query");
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
        docType: "报价单",
        code: noticeData.code,
        accountName: noticeData.accountName,
        decision: approve ? "approved" : "rejected",
        approverName: noticeData.approverName,
        note: reason || null,
        at: new Date().toISOString(),
        path: "/crm/quotes",
        submitterEmail: noticeData.submitterEmail,
        submitterUserId: noticeData.submitterUserId,
        tenantId: context.tenantId,
      });
    }
    return { ok: true, message: approve ? "审批已通过" : "已驳回该报价单" };
  } catch (error) {
    return { ok: false, message: translateApprovalError(error) };
  }
}
