import { headers } from "next/headers";

import { pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { ContractApprovalsClient, type ContractApprovalRow } from "./ContractApprovalsClient";
import { EmptyState } from "@/components/knowledge/EmptyState";

export const dynamic = "force-dynamic";

interface ApprovalRowQuery {
  id: string;
  code: string;
  contract_date: string;
  account_name: string | null;
  sales_name: string | null;
  currency: string;
  exporter: string | null;
  total_amount: string;
  shipping_deadline: string | null;
  port_destination: string | null;
  submitted_at: string | null;
  attachment_count: number;
}

export default async function ContractApprovalsPage() {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有有效任用，无法查看合同审批。</EmptyState>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    if (!permissions.grants.has("trade:contract_approve")) {
      return { canApprove: false, rows: [] as ApprovalRowQuery[] };
    }
    const rows = await client.query<ApprovalRowQuery>(
      `select c.id, c.code, c.contract_date::text as contract_date,
              a.name as account_name, u.name as sales_name, c.currency, c.exporter,
              c.total_amount::text as total_amount, c.shipping_deadline, c.port_destination,
              to_char(c.submitted_at, 'YYYY-MM-DD HH24:MI') as submitted_at,
              coalesce((select count(*)::int from contract_documents d
                         where d.contract_id = c.id and d.tenant_id = c.tenant_id), 0) as attachment_count
         from contracts c
         left join crm_accounts a on a.id = c.account_id
         left join users u on u.id = c.sales_user_id
        where c.tenant_id = $1 and c.status = 'pending_approval'
        order by c.submitted_at asc nulls last, c.code desc
        limit 200`,
      [context.tenantId],
    );
    return { canApprove: true, rows: rows.rows };
  });

  if (!data.canApprove) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有「合同审批」权限。</EmptyState>
      </section>
    );
  }

  const rows: ContractApprovalRow[] = data.rows.map((row) => ({
    id: row.id,
    code: row.code,
    contractDate: row.contract_date,
    accountName: row.account_name ?? "",
    salesName: row.sales_name ?? "",
    currency: row.currency,
    exporter: row.exporter ?? "",
    totalAmount: row.total_amount,
    shippingDeadline: row.shipping_deadline ?? "",
    portDestination: row.port_destination ?? "",
    submittedAt: row.submitted_at ?? "",
    attachmentCount: row.attachment_count ?? 0,
  }));

  return <ContractApprovalsClient rows={rows} />;
}
