import { headers } from "next/headers";

import { pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import type { SampleListItem, SampleSource } from "../types";
import { InboundClient, type InboundFilters } from "./InboundClient";
import { EmptyState } from "@/components/knowledge/EmptyState";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
const SOURCE_VALUES = ["customer", "supplier", "self"];

interface SampleQueryRow {
  id: string;
  code: string;
  cn_name: string;
  en_name: string | null;
  spec: string | null;
  unit: string;
  warehouse: string | null;
  qty_on_hand: string;
  source: string;
  account_id: string | null;
  account_name: string | null;
  supplier_name: string | null;
  barcode: string | null;
  unit_price: string | null;
  currency: string;
  received_at: string | null;
  expires_at: string | null;
  remark: string | null;
  product_id: string | null;
}

function single(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

export default async function SampleInboundPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const source = SOURCE_VALUES.includes(single(raw.source)) ? single(raw.source) : "";
  const filters: InboundFilters = {
    q: single(raw.q),
    source,
    warehouse: single(raw.warehouse),
  };
  const page = Math.max(1, Number.parseInt(single(raw.page), 10) || 1);

  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有有效任用，无法查看样品台账。</EmptyState>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    const values: unknown[] = [context.tenantId];
    const conditions: string[] = ["s.tenant_id = $1"];
    if (source) {
      values.push(source);
      conditions.push(`s.source = $${values.length}`);
    }
    if (filters.warehouse) {
      values.push(filters.warehouse);
      conditions.push(`coalesce(s.warehouse, '') = $${values.length}`);
    }
    if (filters.q) {
      values.push(`%${filters.q.replace(/[\\%_]/g, (match) => `\\${match}`)}%`);
      const key = `$${values.length}`;
      conditions.push(
        `(s.code ilike ${key} or s.cn_name ilike ${key} or coalesce(s.en_name, '') ilike ${key}
          or coalesce(s.barcode, '') ilike ${key})`,
      );
    }
    const where = conditions.join(" and ");

    const rows = await client.query<SampleQueryRow>(
      `select s.id, s.code, s.cn_name, s.en_name, s.spec, s.unit, s.warehouse,
              s.qty_on_hand::text as qty_on_hand, s.source, s.account_id,
              a.name as account_name, s.supplier_name, s.barcode,
              s.unit_price::text as unit_price, s.currency,
              s.received_at::text as received_at, s.expires_at::text as expires_at,
              s.remark, s.product_id
         from samples s
         left join crm_accounts a on a.id = s.account_id
        where ${where}
        order by s.received_at desc nulls last, s.code
        limit $${values.length + 1} offset $${values.length + 2}`,
      [...values, PAGE_SIZE, (page - 1) * PAGE_SIZE],
    );
    const total = await client.query<{ total: number }>(
      `select count(*)::int as total from samples s where ${where}`,
      values,
    );
    const warehouses = await client.query<{ warehouse: string }>(
      `select distinct btrim(warehouse) as warehouse
         from samples
        where tenant_id = $1 and coalesce(btrim(warehouse), '') <> ''
        order by warehouse
        limit 100`,
      [context.tenantId],
    );

    return {
      rows: rows.rows,
      total: total.rows[0]?.total ?? 0,
      warehouses: warehouses.rows.map((row) => row.warehouse),
      canRead: permissions.grants.has("trade:sample_read"),
      canWrite: permissions.grants.has("trade:sample_write"),
    };
  });

  if (!data.canRead) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有「查看样品与寄样」权限。</EmptyState>
      </section>
    );
  }

  const samples: SampleListItem[] = data.rows.map((row) => ({
    id: row.id,
    code: row.code,
    cnName: row.cn_name,
    enName: row.en_name ?? "",
    spec: row.spec ?? "",
    unit: row.unit,
    warehouse: row.warehouse ?? "",
    qtyOnHand: row.qty_on_hand,
    source: row.source as SampleSource,
    accountId: row.account_id ?? "",
    accountName: row.account_name ?? "",
    supplierName: row.supplier_name ?? "",
    barcode: row.barcode ?? "",
    unitPrice: row.unit_price ?? "",
    currency: row.currency,
    receivedAt: row.received_at ?? "",
    expiresAt: row.expires_at ?? "",
    remark: row.remark ?? "",
    productId: row.product_id ?? "",
  }));

  return (
    <InboundClient
      samples={samples}
      filters={filters}
      warehouses={data.warehouses}
      total={data.total}
      page={page}
      pageSize={PAGE_SIZE}
      canWrite={data.canWrite}
    />
  );
}
