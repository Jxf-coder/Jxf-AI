import { headers } from "next/headers";

import { Alert } from "@/components/ui/alert";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { authorize } from "@/lib/permissions/authorize";
import { resolveContextPermissions } from "@/lib/permissions/server";
import { listPendingHandoffs } from "@/lib/team/delegation";
import type { ResolvedPermissions } from "@/types/permission";

import { ApprovalsClient, type PendingApproval, type DecidedApproval } from "./ApprovalsClient";
import { ClaimApprovals, type ClaimApprovalItem } from "./ClaimApprovals";
import { ContractApprovals, type ContractApprovalItem } from "./ContractApprovals";
import { MergeApprovals, type MergeApprovalItem } from "./MergeApprovals";

import { HandoffApprovals } from "./HandoffApprovals";
import { PipelineApprovals, type PipelineGateApprovalItem } from "./PipelineApprovals";
import { QuoteApprovals, type QuoteApprovalItem } from "./QuoteApprovals";
import { SampleApprovals, type SampleApprovalItem } from "./SampleApprovals";

export const dynamic = "force-dynamic";

interface ApprovalRow {
  id: string;
  status: string;
  created_at: Date;
  decided_at: Date | null;
  membership_id: string;
  department_id: string;
  access_level: "L1" | "L2" | "L3";
  title: string;
  member_name: string | null;
  phone: string | null;
  department_name: string;
  requester_name: string | null;
  asset_count: number;
}

interface HandoverRow {
  approval_id: string;
  asset_type: string | null;
  item_count: number;
  to_name: string | null;
}

interface ClaimQueryRow {
  id: string;
  account_id: string;
  account_code: string;
  account_name: string;
  department_name: string | null;
  requester_name: string | null;
  requester_level: string | null;
  created_at: Date;
}

interface QuoteQueryRow {
  id: string;
  code: string;
  account_name: string | null;
  department_name: string | null;
  submitter_name: string | null;
  submitted_level: string | null;
  total_amount: string;
  currency: string;
  submitted_at: string | null;
}

interface ContractQueryRow {
  id: string;
  code: string;
  account_name: string | null;
  quote_code: string | null;
  department_name: string | null;
  sales_name: string | null;
  total_amount: string;
  currency: string;
  submitted_at: string | null;
}

interface SampleApprovalQueryRow {
  id: string;
  code: string;
  target_type: string;
  counterparty: string | null;
  submitter_name: string | null;
  submitted_level: string | null;
  submitted_at: string | null;
}

interface PipelineGateQueryRow {
  id: string;
  step_title: string;
  pipeline_name: string;
  department_name: string | null;
  requester_name: string | null;
  requester_level: string | null;
  requested_at: string;
}

const TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

function formatTime(value: Date | null): string {
  return value ? TIME_FORMATTER.format(value) : "—";
}

const APPROVAL_SELECT = `
  select ar.id, ar.status, ar.created_at, ar.decided_at,
         m.id as membership_id, m.department_id, m.access_level, m.title,
         u.name as member_name, u.phone,
         d.name as department_name,
         ru.name as requester_name,
         (select count(*)::int from handover_items hi where hi.approval_id = ar.id) as asset_count
    from approval_requests ar
    join memberships m on m.id = ar.subject_id
    join users u on u.id = m.user_id
    join departments d on d.id = m.department_id
    join users ru on ru.id = ar.requester_id
   where ar.type = 'membership_removal'
`;

export default async function ApprovalsPage() {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  const handoffs = await listPendingHandoffs(context, 50).catch(() => []);
  const data = await withUserContext(context, async (client) => {
    let actor: ResolvedPermissions | null = null;
    let permissionError = false;
    try {
      actor = await resolveContextPermissions(client, context);
    } catch {
      actor = null;
      permissionError = true;
    }

    const canApprove = actor
      ? authorize(actor, "member:manage", {
          kind: "department",
          id: context.activeDepartmentId ?? undefined,
          departmentId: context.activeDepartmentId,
        }).allowed
      : false;
    const canApproveContracts = actor?.grants.has("trade:contract_approve") ?? false;
    // 审批职责：L1/L2 拥有客户领用、合并与报价审批；合同审批另需 trade:contract_approve
    const hasApprovalDuty =
      context.accessLevel === "L1" ||
      context.accessLevel === "L2" ||
      canApprove ||
      canApproveContracts;

    // 权限解析失败或无审批职责时直接返回，由页面给出对应状态，避免落到「暂无数据」的误导文案
    if (permissionError || !hasApprovalDuty) {
      return {
        permissionError,
        hasApprovalDuty,
        canApprove,
        claims: [] as ClaimApprovalItem[],
        quotes: [] as QuoteApprovalItem[],
        contracts: [] as ContractApprovalItem[],
        samples: [] as SampleApprovalItem[],
        merges: [] as MergeApprovalItem[],
        gates: [] as PipelineGateApprovalItem[],
        pending: [] as PendingApproval[],
        decided: [] as DecidedApproval[],
      };
    }

    const claimRows = await client.query<ClaimQueryRow>(
      `select r.id, r.account_id, a.code as account_code, a.name as account_name,
              d.name as department_name, u.name as requester_name,
              app.effective_access_level(r.requester_user_id) as requester_level,
              r.created_at
         from crm_claim_requests r
         join crm_accounts a
           on a.id = r.account_id
          and a.pool_status = 'public'
          and a.archived_at is null
         left join users u on u.id = r.requester_user_id
         left join departments d on d.id = r.department_id
        where r.tenant_id = $1
          and r.status = 'pending'
          and r.requester_user_id <> app.current_user_id()
          and (
            app.current_access_level() = 'L1'
            or (app.current_access_level() = 'L2'
                and app.can_write(r.department_id)
                and app.effective_access_level(r.requester_user_id) = 'L3')
          )
        order by r.created_at`,
      [context.tenantId],
    );

    const claims: ClaimApprovalItem[] = claimRows.rows.map((row) => ({
      id: row.id,
      accountId: row.account_id,
      accountLabel: `${row.account_name}（${row.account_code}）`,
      departmentName: row.department_name ?? "未知部门",
      requesterName: row.requester_name?.trim() || "未命名成员",
      requesterLevel: row.requester_level ?? "L3",
      submittedAt: formatTime(row.created_at),
    }));

    // 报价审批：L2 批 L3、L1 批 L2，与 app.quote_decide 规则一致
    const quoteRows = await client.query<QuoteQueryRow>(
      `select q.id, q.code, a.name as account_name, d.name as department_name,
              u.name as submitter_name, q.submitted_level,
              q.total_amount::text as total_amount, q.currency,
              to_char(q.submitted_at at time zone 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI') as submitted_at
         from quotes q
         left join crm_accounts a on a.id = q.account_id
         left join departments d on d.id = q.department_id
         left join users u on u.id = q.submitted_by
        where q.tenant_id = $1
          and q.approval_status = 'pending'
          and q.submitted_by <> app.current_user_id()
          and (
            (app.current_access_level() = 'L1' and q.submitted_level = 'L2')
            or (app.current_access_level() = 'L2'
                and q.submitted_level = 'L3'
                and app.can_write(q.department_id))
          )
        order by q.submitted_at`,
      [context.tenantId],
    );

    const quotes: QuoteApprovalItem[] = quoteRows.rows.map((row) => ({
      id: row.id,
      code: row.code,
      accountName: row.account_name?.trim() || "未命名客户",
      departmentName: row.department_name ?? "未知部门",
      submitterName: row.submitter_name?.trim() || "未命名成员",
      submitterLevel: row.submitted_level ?? "L3",
      totalAmount: row.total_amount,
      currency: row.currency,
      submittedAt: row.submitted_at ?? "—",
    }));

    const contractRows = canApproveContracts
      ? await client.query<ContractQueryRow>(
          `select c.id, c.code, a.name as account_name, c.quote_code,
                  d.name as department_name, u.name as sales_name,
                  c.total_amount::text as total_amount, c.currency,
                  to_char(c.submitted_at, 'YYYY-MM-DD HH24:MI') as submitted_at
             from contracts c
             left join crm_accounts a on a.id = c.account_id
             left join departments d on d.id = c.department_id
             left join users u on u.id = c.sales_user_id
            where c.tenant_id = $1 and c.status = 'pending_approval'
            order by c.submitted_at asc
            limit 20`,
          [context.tenantId],
        )
      : { rows: [] as ContractQueryRow[] };

    const contractApprovals: ContractApprovalItem[] = contractRows.rows.map((row) => ({
      id: row.id,
      code: row.code,
      accountName: row.account_name?.trim() || "",
      quoteCode: row.quote_code ?? "",
      departmentName: row.department_name ?? "",
      salesName: row.sales_name ?? "",
      totalAmount: row.total_amount,
      currency: row.currency,
      submittedAt: row.submitted_at ?? "—",
    }));

    // 寄样审批：L1 批全部，L2 只能批本部门 L3 提交（与 app.sample_shipment_decide 一致）
    const sampleRows = await client.query<SampleApprovalQueryRow>(
      `select s.id, s.code, s.target_type,
              coalesce(a.name, s.supplier_name) as counterparty,
              u.name as submitter_name, s.submitted_level,
              to_char(s.submitted_at at time zone 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI') as submitted_at
         from sample_shipments s
         left join crm_accounts a on a.id = s.account_id
         left join users u on u.id = s.submitted_by
        where s.tenant_id = $1
          and s.status = 'pending_approval'
          and s.submitted_by <> app.current_user_id()
          and (
            app.current_access_level() = 'L1'
            or (app.current_access_level() = 'L2'
                and s.submitted_level = 'L3'
                and app.can_write(s.department_id))
          )
        order by s.submitted_at`,
      [context.tenantId],
    );

    const sampleApprovals: SampleApprovalItem[] = sampleRows.rows.map((row) => ({
      id: row.id,
      code: row.code,
      targetType: row.target_type,
      counterparty: row.counterparty?.trim() || "",
      submitterName: row.submitter_name?.trim() || "未命名成员",
      submitterLevel: row.submitted_level ?? "L3",
      submittedAt: row.submitted_at ?? "—",
    }));

    // 合并申请：L1 可审批全部，L2 只能审批本部门 L3 的申请（与 app.crm_merge_decide 一致）
    const mergeRows = await client.query<{
      id: string;
      source_account_id: string;
      target_account_id: string;
      source_code: string;
      source_name: string;
      target_code: string;
      target_name: string;
      reason: string;
      requester_level: string;
      requester_name: string | null;
      created_at: Date;
    }>(
      `select r.id, r.source_account_id, r.target_account_id,
              r.source_code, r.source_name, r.target_code, r.target_name,
              r.reason, r.requester_level, u.name as requester_name, r.created_at
         from crm_merge_requests r
         left join users u on u.id = r.requester_user_id
        where r.tenant_id = $1
          and r.status = 'pending'
          and r.requester_user_id <> app.current_user_id()
          and (
            app.current_access_level() = 'L1'
            or (app.current_access_level() = 'L2'
                and r.requester_level = 'L3'
                and app.can_write(r.department_id))
          )
        order by r.created_at`,
      [context.tenantId],
    );

    const mergeApprovals: MergeApprovalItem[] = mergeRows.rows.map((row) => ({
      id: row.id,
      sourceId: row.source_account_id,
      sourceLabel: `${row.source_name}（${row.source_code}）`,
      targetId: row.target_account_id,
      targetLabel: `${row.target_name}（${row.target_code}）`,
      requesterName: row.requester_name?.trim() || "未命名成员",
      requesterLevel: row.requester_level,
      reason: row.reason,
      submittedAt: formatTime(row.created_at),
    }));

    // 产线人工卡点：可见范围由 pipeline_run_gates 的 RLS 裁剪，L1/L2 或运行发起人可裁决
    const gateRows = await client.query<PipelineGateQueryRow>(
      `select g.id, g.step_title, p.name as pipeline_name,
              d.name as department_name, u.name as requester_name,
              app.effective_access_level(r.requested_by) as requester_level,
              to_char(g.requested_at at time zone 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI') as requested_at
         from pipeline_run_gates g
         join pipeline_runs r on r.id = g.pipeline_run_id
         join pipelines p on p.id = r.pipeline_id
         left join departments d on d.id = r.department_id
         left join users u on u.id = r.requested_by
        where g.tenant_id = $1
          and g.status = 'pending'
          and r.finished_at is null
        order by g.requested_at`,
      [context.tenantId],
    );

    const pipelineGates: PipelineGateApprovalItem[] = gateRows.rows.map((row) => ({
      id: row.id,
      pipelineName: row.pipeline_name,
      stepTitle: row.step_title,
      departmentName: row.department_name ?? "未知部门",
      requesterName: row.requester_name?.trim() || "未命名成员",
      requesterLevel: row.requester_level ?? "L3",
      requestedAt: row.requested_at ?? "—",
    }));

    if (!canApprove) {
      return {
        permissionError,
        hasApprovalDuty,
        canApprove,
        claims,
        quotes,
        contracts: contractApprovals,
        samples: sampleApprovals,
        merges: mergeApprovals,
        gates: pipelineGates,
        pending: [] as PendingApproval[],
        decided: [] as DecidedApproval[],
      };
    }

    const pendingRows = await client.query<ApprovalRow>(
      `${APPROVAL_SELECT} and ar.status = 'pending' order by ar.created_at asc`,
    );
    const decidedRows = await client.query<ApprovalRow>(
      `${APPROVAL_SELECT} and ar.status <> 'pending' order by ar.decided_at desc nulls last limit 20`,
    );

    const approvalIds = [...pendingRows.rows, ...decidedRows.rows].map((row) => row.id);
    const itemResult =
      approvalIds.length > 0
        ? await client.query<HandoverRow>(
            `select hi.approval_id, hi.asset_type,
                    count(*)::int as item_count,
                    tu.name as to_name
               from handover_items hi
               left join users tu on tu.id = hi.to_user_id
              where hi.approval_id = any($1::uuid[])
              group by hi.approval_id, hi.asset_type, hi.to_user_id, tu.name
              order by hi.asset_type, tu.name`,
            [approvalIds],
          )
        : { rows: [] as HandoverRow[] };

    const itemsByApproval = new Map<string, HandoverRow[]>();
    for (const item of itemResult.rows) {
      const bucket = itemsByApproval.get(item.approval_id) ?? [];
      bucket.push(item);
      itemsByApproval.set(item.approval_id, bucket);
    }

    const toPending = (row: ApprovalRow): PendingApproval => ({
      id: row.id,
      membershipId: row.membership_id,
      memberName: row.member_name ?? row.phone ?? "未命名成员",
      departmentName: row.department_name ?? "未知部门",
      title: row.title ?? "—",
      level: row.access_level ?? "L3",
      requesterName: row.requester_name ?? "系统",
      submittedAt: formatTime(row.created_at),
      assetCount: row.asset_count ?? 0,
      items: (itemsByApproval.get(row.id) ?? []).map((item) => ({
        assetType: item.asset_type ?? "资产",
        count: Number(item.item_count ?? 0),
        toName: item.to_name ?? "未知接收人",
      })),
    });

    const toDecided = (row: ApprovalRow): DecidedApproval => ({
      id: row.id,
      memberName: row.member_name ?? row.phone ?? "未命名成员",
      departmentName: row.department_name,
      status: row.status,
      decidedAt: row.decided_at ? formatTime(row.decided_at) : null,
      assetCount: row.asset_count,
    });

    return {
      permissionError,
      hasApprovalDuty,
      canApprove,
      claims,
      quotes,
      contracts: contractApprovals,
      samples: sampleApprovals,
      merges: mergeApprovals,
      gates: pipelineGates,
      pending: pendingRows.rows.map(toPending),
      decided: decidedRows.rows.map(toDecided),
    };
  });

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1 className="page-title">审批中心</h1>
          <p className="page-subtitle">
            客户领用、客户合并、报价单、合同与离职交接审批统一在这里处理；处理结果立即生效，其他审批人的列表同步消失。
          </p>
        </div>
      </header>

      {data.permissionError ? (
        <Alert tone="error">
          审批权限加载失败，请刷新页面重试；如仍失败请联系管理员。
        </Alert>
      ) : !data.hasApprovalDuty ? (
        <Alert tone="error">
          无权访问审批中心：当前账号不具备审批职责，审批中心仅对 L1、L2 及具备合同审批权限的成员开放。
        </Alert>
      ) : (
        <>
          {/* 常驻挂载：处理完最后一条后列表会清空，成功提示仍需展示 */}
          <ClaimApprovals requests={data.claims} />
          <MergeApprovals requests={data.merges} />
          <QuoteApprovals requests={data.quotes} />
          <ContractApprovals contracts={data.contracts} />
          <SampleApprovals shipments={data.samples} />
          <PipelineApprovals gates={data.gates} />
          <HandoffApprovals items={handoffs} />

          {!data.canApprove ? (
            data.claims.length === 0 &&
            data.merges.length === 0 &&
            data.quotes.length === 0 &&
            data.contracts.length === 0 &&
            data.samples.length === 0 &&
            data.gates.length === 0 &&
            handoffs.length === 0 ? (
              <p className="hint">当前没有待处理的审批。</p>
            ) : null
          ) : (
            <ApprovalsClient pending={data.pending} decided={data.decided} />
          )}
        </>
      )}
    </div>
  );
}
