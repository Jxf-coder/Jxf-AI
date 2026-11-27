import { headers } from "next/headers";

import { pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { QuoteQueryClient, type QuoteQueryFilters, type QuoteQueryRow } from "./QuoteQueryClient";
import { EmptyState } from "@/components/knowledge/EmptyState";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
const STATUS_VALUES = ["draft", "sent", "accepted", "rejected", "expired", "converted", "archived"];

interface QueryRow {
  item_id: string;
  quote_id: string;
  quote_code: string;
  quote_date: string;
  account_name: string | null;
  product_code: string | null;
  customer_sku: string | null;
  hs_code: string | null;
  name_cn: string | null;
  spec_cn: string | null;
  model: string | null;
  material: string | null;
  unit: string | null;
  unit_price: string;
  qty: string;
  amount: string;
  currency: string;
  remark: string | null;
}

function single(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

export default async function QuoteQueryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const filters: QuoteQueryFilters = {
    q: single(raw.q),
    status: STATUS_VALUES.includes(single(raw.status)) ? single(raw.status) : "",
    account: single(raw.account),
    product: single(raw.product),
    dateFrom: single(raw.dateFrom),
    dateTo: single(raw.dateTo),
  };
  const page = Math.max(1, Number.parseInt(single(raw.page), 10) || 1);

  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有有效任用，无法查看报价。</EmptyState>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    if (!permissions.grants.has("trade:quote_read")) {
      return { canRead: false, canExport: false, rows: [] as QueryRow[], total: 0 };
    }

    const values: unknown[] = [context.tenantId];
    const conditions: string[] = ["q.tenant_id = $1"];
    if (filters.status) {
      values.push(filters.status);
      conditions.push(`q.status = $${values.length}`);
    }
    if (filters.account) {
      values.push(likePattern(filters.account));
      conditions.push(`coalesce(a.name, '') ilike $${values.length}`);
    }
    if (filters.product) {
      values.push(likePattern(filters.product));
      const key = `$${values.length}`;
      conditions.push(
        `(coalesce(i.product_code, '') ilike ${key} or coalesce(i.name_cn, '') ilike ${key}
          or coalesce(i.customer_sku, '') ilike ${key})`,
      );
    }
    if (filters.q) {
      values.push(likePattern(filters.q));
      const key = `$${values.length}`;
      conditions.push(
        `(q.code ilike ${key} or coalesce(a.name, '') ilike ${key}
          or coalesce(i.product_code, '') ilike ${key} or coalesce(i.name_cn, '') ilike ${key})`,
      );
    }
    if (filters.dateFrom) {
      values.push(filters.dateFrom);
      conditions.push(`q.quote_date >= $${values.length}::date`);
    }
    if (filters.dateTo) {
      values.push(filters.dateTo);
      conditions.push(`q.quote_date <= $${values.length}::date`);
    }
    const where = conditions.join(" and ");
    const from = `from quote_items i
      join quotes q on q.id = i.quote_id
      left join crm_accounts a on a.id = q.account_id`;

    const rows = await client.query<QueryRow>(
      `select i.id as item_id, q.id as quote_id, q.code as quote_code,
              q.quote_date::text as quote_date, a.name as account_name,
              i.product_code, i.customer_sku, i.hs_code, i.name_cn, i.spec_cn,
              i.model, i.material, i.unit,
              i.unit_price::text as unit_price, i.qty::text as qty, i.amount::text as amount,
              i.currency, i.remark
         ${from}
        where ${where}
        order by q.quote_date desc, q.code desc, i.line_no
        limit $${values.length + 1} offset $${values.length + 2}`,
      [...values, PAGE_SIZE, (page - 1) * PAGE_SIZE],
    );
    const total = await client.query<{ total: number }>(
      `select count(*)::int as total ${from} where ${where}`,
      values,
    );

    return {
      canRead: true,
      canExport: permissions.grants.has("trade:export"),
      rows: rows.rows,
      total: total.rows[0]?.total ?? 0,
    };
  });

  if (!data.canRead) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有「查看报价」权限，无法查询报价明细。</EmptyState>
      </section>
    );
  }

  const rows: QuoteQueryRow[] = data.rows.map((row) => ({
    id: row.item_id,
    quoteId: row.quote_id,
    quoteCode: row.quote_code,
    quoteDate: row.quote_date,
    accountName: row.account_name ?? "",
    productCode: row.product_code ?? "",
    customerSku: row.customer_sku ?? "",
    hsCode: row.hs_code ?? "",
    nameCn: row.name_cn ?? "",
    specCn: row.spec_cn ?? "",
    model: row.model ?? "",
    material: row.material ?? "",
    unit: row.unit ?? "",
    unitPrice: row.unit_price,
    qty: row.qty,
    amount: row.amount,
    currency: row.currency,
    remark: row.remark ?? "",
  }));

  return (
    <QuoteQueryClient
      rows={rows}
      filters={filters}
      total={data.total}
      page={page}
      pageSize={PAGE_SIZE}
      canExport={data.canExport}
    />
  );
}
