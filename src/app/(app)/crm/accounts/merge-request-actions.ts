"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import { invalidateShellBellCounts } from "@/lib/bell-counts";
import {
  buildMergeChanges,
  sanitizeMergeChoices,
  summarizeMerge,
  type MergeRequestDetail,
  type MergeStats,
  type MergeTransferCounts,
} from "@/lib/crm/account-merge";
import {
  REJECT_REASON_REQUIRED_MESSAGE,
  clampRejectReason,
  isRejectReasonFilled,
} from "@/lib/crm/approval-reason";
import { loadMergeSnapshots } from "@/lib/crm/merge-snapshot";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";

export type MergeDecisionResult = { ok: true; message: string } | { ok: false; message: string };

export type MergeRequestDetailResult =
  | { ok: true; request: MergeRequestDetail }
  | { ok: false; message: string };

interface RequestQueryRow {
  id: string;
  status: string;
  reason: string;
  field_choices: unknown;
  requester_user_id: string;
  requester_level: string;
  requester_name: string | null;
  source_account_id: string;
  target_account_id: string;
  source_code: string;
  source_name: string;
  target_code: string;
  target_name: string;
  source_department_id: string;
  target_department_id: string;
  created_at: Date;
}

interface CountsQueryRow {
  contacts: number;
  contact_duplicates: number;
  interactions: number;
  mail_messages: number;
  customer_products: number;
  documents: number;
  quotes: number;
  contracts: number;
  samples: number;
  complaints: number;
  bank_accounts: number;
  credit_insurances: number;
  social_links: number;
}

interface DecideResult {
  status: "approved" | "rejected";
  merge_id: string | null;
  source_id: string;
  target_id: string;
  source_code: string;
  target_code: string;
  reason: string;
  field_choices: Record<string, string> | null;
  requester_user_id: string;
  requester_level: string;
  result: MergeStats | null;
}

const REQUEST_SELECT = `
  select r.id, r.status, r.reason, r.field_choices, r.requester_user_id, r.requester_level,
         r.source_account_id, r.target_account_id,
         r.source_code, r.source_name, r.target_code, r.target_name,
         s.department_id as source_department_id,
         t.department_id as target_department_id,
         u.name as requester_name,
         r.created_at
    from crm_merge_requests r
    join crm_accounts s on s.id = r.source_account_id
    join crm_accounts t on t.id = r.target_account_id
    left join users u on u.id = r.requester_user_id
   where r.id = $1
     and r.tenant_id = $2
`;

/** 待迁移关联数据统计：与 app.crm_merge_accounts 的迁移范围保持一致 */
const COUNTS_SQL = `
  select
    (select count(*) from crm_contacts where account_id = $1)::int as contacts,
    (select count(*) from crm_contacts c
      where c.account_id = $1
        and exists (
          select 1 from crm_contacts t
           where t.account_id = $2
             and (
               (coalesce(btrim(c.email), '') <> '' and lower(btrim(t.email)) = lower(btrim(c.email)))
               or (coalesce(btrim(c.mobile), '') <> '' and btrim(t.mobile) = btrim(c.mobile))
               or (coalesce(btrim(c.phone), '') <> '' and btrim(t.phone) = btrim(c.phone))
             )
        ))::int as contact_duplicates,
    (select count(*) from crm_interactions where account_id = $1)::int as interactions,
    (select count(*) from mail_messages where crm_account_id = $1 and folder <> 'trash')::int as mail_messages,
    (select count(*) from crm_customer_products where account_id = $1)::int as customer_products,
    (select count(*) from crm_documents where account_id = $1)::int as documents,
    (select count(*) from quotes where account_id = $1)::int as quotes,
    (select count(*) from contracts where account_id = $1)::int as contracts,
    (select count(*) from samples where account_id = $1)::int as samples,
    (select count(*) from crm_complaints where account_id = $1)::int as complaints,
    (select count(*) from crm_bank_accounts where account_id = $1)::int as bank_accounts,
    (select count(*) from crm_credit_insurances where account_id = $1)::int as credit_insurances,
    (select coalesce(jsonb_array_length(social_links), 0) from crm_accounts where id = $1)::int as social_links
`;

/**
 * 审批人的合并预览：申请信息 + 双方字段快照 + 待迁移数据统计。
 *
 * 只读；申请可见性由 crm_merge_requests 的 RLS 收口，
 * 双方档案不可读时仍返回申请与原因，但把审批标为不可执行。
 */
export async function loadMergeRequest(input: {
  requestId: string;
}): Promise<MergeRequestDetailResult> {
  try {
    const requestId = typeof input.requestId === "string" ? input.requestId.trim() : "";
    if (!requestId) {
      throw new Error("缺少申请标识");
    }

    const session = await requireSession();
    const context = await resolveUserContext(session.userId);

    const detail = await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:merge", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });

      const result = await client.query<RequestQueryRow>(REQUEST_SELECT, [
        requestId,
        context.tenantId,
      ]);
      const row = result.rows[0];
      if (!row) {
        throw new Error("合并申请不存在或你无权查看");
      }

      const snapshots = await loadMergeSnapshots(client, [
        row.source_account_id,
        row.target_account_id,
      ]);
      const sourceSnapshot = snapshots.get(row.source_account_id) ?? null;
      const targetSnapshot = snapshots.get(row.target_account_id) ?? null;

      const countsRow = await client.query<CountsQueryRow>(COUNTS_SQL, [
        row.source_account_id,
        row.target_account_id,
      ]);
      const counts: MergeTransferCounts = {
        contacts: countsRow.rows[0]?.contacts ?? 0,
        contactDuplicates: countsRow.rows[0]?.contact_duplicates ?? 0,
        interactions: countsRow.rows[0]?.interactions ?? 0,
        mailMessages: countsRow.rows[0]?.mail_messages ?? 0,
        customerProducts: countsRow.rows[0]?.customer_products ?? 0,
        documents: countsRow.rows[0]?.documents ?? 0,
        quotes: countsRow.rows[0]?.quotes ?? 0,
        contracts: countsRow.rows[0]?.contracts ?? 0,
        samples: countsRow.rows[0]?.samples ?? 0,
        complaints: countsRow.rows[0]?.complaints ?? 0,
        bankAccounts: countsRow.rows[0]?.bank_accounts ?? 0,
        creditInsurances: countsRow.rows[0]?.credit_insurances ?? 0,
        socialLinks: countsRow.rows[0]?.social_links ?? 0,
      };

      const level = context.accessLevel;
      let canDecide = false;
      let blockedReason = "";
      if (row.status !== "pending") {
        blockedReason = "该申请已处理";
      } else if (row.requester_user_id === context.userId) {
        blockedReason = "不能审批自己提交的申请";
      } else if (level === "L1") {
        canDecide = true;
      } else if (level === "L2") {
        if (row.requester_level !== "L3") {
          blockedReason = "L2 只能审批 L3 提交的合并申请";
        } else {
          const writable = await client.query<{ ok: boolean }>(
            "select app.can_write($1) as ok",
            [row.source_department_id],
          );
          if (!writable.rows[0]?.ok) {
            blockedReason = "该申请不在你的管辖部门";
          } else {
            canDecide = true;
          }
        }
      } else {
        blockedReason = "当前职级不能审批合并申请";
      }
      if (canDecide && (!sourceSnapshot || !targetSnapshot)) {
        canDecide = false;
        blockedReason = "档案已归档或已合并，无法执行合并";
      }

      const request: MergeRequestDetail = {
        id: row.id,
        status: row.status,
        reason: row.reason,
        requesterName: row.requester_name?.trim() || "未命名成员",
        requesterLevel: row.requester_level,
        createdAt: row.created_at.toISOString(),
        source: { id: row.source_account_id, code: row.source_code, name: row.source_name },
        target: { id: row.target_account_id, code: row.target_code, name: row.target_name },
        choices: sanitizeMergeChoices(row.field_choices),
        sourceSnapshot,
        targetSnapshot,
        counts,
        canDecide,
        blockedReason,
      };
      return request;
    });

    return { ok: true, request: detail };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/**
 * 审批合并申请：通过时由 app.crm_merge_decide 在同一事务内执行合并并回写申请状态；
 * 驳回只改申请状态，原档案不做任何改动。审计挂在主档案（通过）或被合并档案（驳回）上。
 */
export async function decideMergeRequest(input: {
  requestId: string;
  approve: boolean;
  note?: string;
}): Promise<MergeDecisionResult> {
  const approve = Boolean(input.approve);
  let sourceId = "";
  let targetId = "";
  let message = "";

  try {
    const requestId = typeof input.requestId === "string" ? input.requestId.trim() : "";
    const note = typeof input.note === "string" ? clampRejectReason(input.note) : "";
    if (!requestId) {
      throw new Error("缺少申请标识");
    }
    // 驳回原因必填：与审批中心四类审批的客户端校验保持一致，避免绕过界面直接调用
    if (!approve && !isRejectReasonFilled(note)) {
      return { ok: false, message: REJECT_REASON_REQUIRED_MESSAGE };
    }

    const session = await requireSession();
    const traceId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, traceId);

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:merge", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });

      const before = await client.query<RequestQueryRow>(REQUEST_SELECT, [
        requestId,
        context.tenantId,
      ]);
      const row = before.rows[0];
      if (!row) {
        throw new Error("合并申请不存在或你无权处理");
      }

      const approver = await client.query<{ name: string | null }>(
        "select name from users where id = $1",
        [context.userId],
      );
      const approverName = approver.rows[0]?.name?.trim() || "审批人";

      const decided = await client.query<{ result: DecideResult }>(
        "select app.crm_merge_decide($1, $2, $3) as result",
        [requestId, approve, note || null],
      );
      const result = decided.rows[0]?.result;
      if (!result) {
        throw new Error("审批失败，请刷新后重试");
      }

      sourceId = result.source_id;
      targetId = result.target_id;
      const stats: MergeStats = result.result ?? {};
      // 摘要优先展示客户名称，编码仅作兜底
      stats.source_name = row.source_name;
      stats.target_name = row.target_name;
      const requesterLabel = `${row.requester_name?.trim() || "申请人"}（${result.requester_level}）`;
      const approvalLine = {
        field: "approval",
        label: "合并申请",
        from: `${requesterLabel}申请`,
        to: `${approverName}${approve ? "批准" : "驳回"}`,
      };
      const changes = approve
        ? [
            approvalLine,
            ...buildMergeChanges(stats, result.reason),
            ...(note ? [{ field: "decision_note", label: "审批意见", from: "", to: note }] : []),
          ]
        : [
            approvalLine,
            { field: "reason", label: "申请原因", from: "", to: result.reason },
            ...(note ? [{ field: "decision_note", label: "驳回说明", from: "", to: note }] : []),
          ];

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: approve ? row.target_department_id : row.source_department_id,
        action: approve ? "crm.account.merge_approved" : "crm.account.merge_rejected",
        targetType: "crm_account",
        targetId: approve ? result.target_id : result.source_id,
        payload: {
          requestId,
          requesterUserId: result.requester_user_id,
          requesterLevel: result.requester_level,
          approverUserId: context.userId,
          approverName,
          decidedAt: new Date().toISOString(),
          sourceCode: result.source_code,
          targetCode: result.target_code,
          reason: result.reason,
          fieldChoices: result.field_choices ?? {},
          counts: stats,
          changes,
        },
      });

      message = approve ? summarizeMerge(stats) : "已驳回合并申请，原档案未做任何改动";
    });

    revalidatePath("/crm/accounts");
    revalidatePath("/crm/archives");
    revalidatePath("/me/approvals");
    invalidateShellBellCounts();
    if (sourceId) revalidatePath(`/crm/archives/${sourceId}`);
    if (targetId) revalidatePath(`/crm/archives/${targetId}`);

    return { ok: true, message };
  } catch (error) {
    const text = toPermissionMessage(error);
    if (/request is not pending/i.test(text)) {
      return { ok: false, message: "该申请已被其他审批人处理，请刷新后查看" };
    }
    if (/cannot decide your own request/i.test(text)) {
      return { ok: false, message: "不能审批自己提交的申请" };
    }
    if (/L2 can only approve L3/i.test(text)) {
      return { ok: false, message: "L2 只能审批 L3 提交的合并申请" };
    }
    return { ok: false, message: text };
  }
}
