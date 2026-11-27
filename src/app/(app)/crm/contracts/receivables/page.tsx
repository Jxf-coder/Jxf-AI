import { headers } from "next/headers";

import { pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { ReceivablesClient, type ReceivableRow } from "./ReceivablesClient";
import { EmptyState } from "@/components/knowledge/EmptyState";

export const dynamic = "force-dynamic";

const STATUS_VALUES = ["open", "partial", "paid", "overdue"];
const PAGE_SIZE = 200;

interface QueryRow {
  id: string;
  invoice_no: string | null;
  invoice_date: string | null;
  contract_code: string;
  account_name: string | null;
  country: string | null;
  currency: string;
  amount: string;
  received_amount: string;
  status: string;
  exporter: string | null;
  payment_term: string | null;
  sales_name: string | null;
}

function single(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

export default async function ReceivablesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const pageParam = Number(single(raw.page));
  const page = Number.isInteger(pageParam) && pageParam > 0 ? pageParam : 1;
  const filters = {
    invoiceNo: single(raw.invoiceNo),
    contractCode: single(raw.contractCode),
    account: single(raw.account),
    currency: single(raw.currency).toUpperCase(),
    status: STATUS_VALUES.includes(single(raw.status)) ? single(raw.status) : "",
    dateFrom: single(raw.dateFrom),
    dateTo: single(raw.dateTo),
  };

  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有有效任用，无法查看应收款。</EmptyState>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    if (!permissions.grants.has("trade:receivable_read")) {
      return {
        canRead: false,
        canWrite: false,
        rows: [] as QueryRow[],
        total: 0,
        totalReceivable: 0,
        totalReceived: 0,
        page: 1,
        pageCount: 1,
      };
    }
    const values: unknown[] = [context.tenantId];
    const conditions: string[] = ["r.tenant_id = $1"];
    if (filters.invoiceNo) {
      values.push(likePattern(filters.invoiceNo));
      conditions.push(`coalesce(r.invoice_no, '') ilike $${values.length}`);
    }
    if (filters.contractCode) {
      values.push(likePattern(filters.contractCode));
      conditions.push(`c.code ilike $${values.length}`);
    }
    if (filters.account) {
      values.push(likePattern(filters.account));
      conditions.push(`coalesce(a.name, '') ilike $${values.length}`);
    }
    if (filters.currency) {
      values.push(filters.currency);
      conditions.push(`r.currency = $${values.length}`);
    }
    if (filters.status) {
      values.push(filters.status);
      conditions.push(`r.status = $${values.length}`);
    }
    if (filters.dateFrom) {
      values.push(filters.dateFrom);
      conditions.push(`r.invoice_date >= $${values.length}::date`);
    }
    if (filters.dateTo) {
      values.push(filters.dateTo);
      conditions.push(`r.invoice_date <= $${values.length}::date`);
    }
    const where = conditions.join(" and ");
    // 先取总数与合计：分页后头部徽标仍展示「全部筛选结果」的应收 / 已收
    const totals = await client.query<{ total: string; amount: string; received: string }>(
      `select count(*)::text as total,
              coalesce(sum(r.amount), 0)::text as amount,
              coalesce(sum(r.received_amount), 0)::text as received
         from receivables r
         join contracts c on c.id = r.contract_id
         left join crm_accounts a on a.id = c.account_id
         left join users u on u.id = c.sales_user_id
        where ${where}`,
      values,
    );
    const total = Number(totals.rows[0]?.total ?? 0);
    const totalReceivable = Number(totals.rows[0]?.amount ?? 0);
    const totalReceived = Number(totals.rows[0]?.received ?? 0);
    const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const currentPage = Math.min(page, pageCount);

    const pagedValues = [...values, PAGE_SIZE, (currentPage - 1) * PAGE_SIZE];
    const rows = await client.query<QueryRow>(
      `select r.id, r.invoice_no, r.invoice_date::text as invoice_date, c.code as contract_code,
              a.name as account_name, a.country, r.currency, r.amount::text as amount,
              r.received_amount::text as received_amount, r.status, c.exporter, c.payment_term,
              u.name as sales_name
         from receivables r
         join contracts c on c.id = r.contract_id
         left join crm_accounts a on a.id = c.account_id
         left join users u on u.id = c.sales_user_id
        where ${where}
        order by r.invoice_date desc nulls last, c.code desc
        limit $${pagedValues.length - 1} offset $${pagedValues.length}`,
      pagedValues,
    );
    return {
      canRead: true,
      canWrite: permissions.grants.has("trade:receivable_write"),
      rows: rows.rows,
      total,
      totalReceivable,
      totalReceived,
      page: currentPage,
      pageCount,
    };
  });

  if (!data.canRead) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有「查看应收台账」权限。</EmptyState>
      </section>
    );
  }

  const rows: ReceivableRow[] = data.rows.map((row) => ({
    id: row.id,
    invoiceNo: row.invoice_no ?? "",
    invoiceDate: row.invoice_date ?? "",
    contractCode: row.contract_code,
    accountName: row.account_name ?? "",
    country: row.country ?? "",
    currency: row.currency,
    amount: row.amount,
    receivedAmount: row.received_amount,
    status: row.status,
    exporter: row.exporter ?? "",
    paymentTerm: row.payment_term ?? "",
    salesName: row.sales_name ?? "",
  }));

  return (
    <ReceivablesClient
      rows={rows}
      filters={filters}
      canWrite={data.canWrite}
      total={data.total}
      totalReceivable={data.totalReceivable}
      totalReceived={data.totalReceived}
      page={data.page}
      pageCount={data.pageCount}
    />
  );
}
