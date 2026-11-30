import { headers } from "next/headers";

import { emptyState, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { QuotesClient, type QuoteListFilters, type QuoteListRow } from "./QuotesClient";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
const STATUS_VALUES = ["draft", "sent", "accepted", "rejected", "expired", "converted", "archived"];
/** 审批状态筛选：与 quotes.approval_status 取值一致 */
const APPROVAL_VALUES = ["draft", "pending", "approved", "rejected"];

interface QuoteRowQuery {
  id: string;
  code: string;
  quote_date: string;
  valid_until: string | null;
  account_name: string | null;
  status: string;
  approval_status: string;
  confirmed_on: string | null;
  sales_name: string | null;
  total_amount: string;
  currency: string;
  revision_no: number;
  inquiry_ref: string | null;
  contract_code: string | null;
  contract_id: string | null;
  sent_to: string | null;
}

function single(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

export default async function CrmQuotesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const status = STATUS_VALUES.includes(single(raw.status)) ? single(raw.status) : "";
  const approval = APPROVAL_VALUES.includes(single(raw.approval)) ? single(raw.approval) : "";
  const filters: QuoteListFilters = { q: single(raw.q), status, approval };
  const page = Math.max(1, Number.parseInt(single(raw.page), 10) || 1);

  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法查看报价。</div>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    const counts = await client.query<{ status: string; total: number }>(
      `select status, count(*)::int as total
         from quotes
        where tenant_id = $1
        group by status`,
      [context.tenantId],
    );

    const values: unknown[] = [context.tenantId];
    const conditions: string[] = ["q.tenant_id = $1"];
    if (status) {
      values.push(status);
      conditions.push(`q.status = $${values.length}`);
    }
    if (filters.approval) {
      values.push(filters.approval);
      conditions.push(`q.approval_status = $${values.length}`);
    }
    if (filters.q) {
      values.push(`%${filters.q.replace(/[\\%_]/g, (match) => `\\${match}`)}%`);
      const key = `$${values.length}`;
      conditions.push(
        `(q.code ilike ${key} or coalesce(a.name, '') ilike ${key} or coalesce(q.inquiry_ref, '') ilike ${key})`,
      );
    }
    const where = conditions.join(" and ");
    const rows = await client.query<QuoteRowQuery>(
      `select q.id, q.code, q.quote_date::text as quote_date, q.valid_until::text as valid_until,
              a.name as account_name, q.status, q.approval_status,
              q.confirmed_on::text as confirmed_on,
              u.name as sales_name, q.total_amount::text as total_amount, q.currency,
              q.revision_no, q.inquiry_ref, q.contract_code, q.contract_id, q.sent_to
         from quotes q
         left join crm_accounts a on a.id = q.account_id
         left join users u on u.id = q.sales_user_id
        where ${where}
        order by q.quote_date desc, q.code desc
        limit $${values.length + 1} offset $${values.length + 2}`,
      [...values, PAGE_SIZE, (page - 1) * PAGE_SIZE],
    );
    const total = await client.query<{ total: number }>(
      `select count(*)::int as total
         from quotes q
         left join crm_accounts a on a.id = q.account_id
        where ${where}`,
      values,
    );

    return {
      counts: counts.rows,
      rows: rows.rows,
      total: total.rows[0]?.total ?? 0,
      canRead: permissions.grants.has("trade:quote_read"),
      canWrite: permissions.grants.has("trade:quote_write"),
      canPrice: permissions.grants.has("trade:price_read"),
      canFx: permissions.grants.has("trade:fx_lock_read"),
      canExport: permissions.grants.has("trade:export"),
    };
  });

  if (!data.canRead) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有「查看报价」权限，无法查看报价单。</div>
      </section>
    );
  }

  const quotes: QuoteListRow[] = data.rows.map((row) => ({
    id: row.id,
    code: row.code,
    quoteDate: row.quote_date,
    validUntil: row.valid_until ?? "",
    accountName: row.account_name ?? "",
    status: row.status,
    approvalStatus: row.approval_status,
    confirmedOn: row.confirmed_on ?? "",
    salesName: row.sales_name ?? "",
    totalAmount: row.total_amount,
    currency: row.currency,
    revisionNo: row.revision_no,
    inquiryRef: row.inquiry_ref ?? "",
    contractCode: row.contract_code ?? "",
    contractId: row.contract_id ?? "",
    sentTo: row.sent_to ?? "",
  }));

  const countMap: Record<string, number> = {};
  for (const row of data.counts) {
    countMap[row.status] = row.total;
  }

  return (
    <QuotesClient
      quotes={quotes}
      filters={filters}
      counts={countMap}
      total={data.total}
      page={page}
      pageSize={PAGE_SIZE}
      canWrite={data.canWrite}
      canPrice={data.canPrice}
      canFx={data.canFx}
      canExport={data.canExport}
      isL1={context.accessLevel === "L1"}
    />
  );
}
