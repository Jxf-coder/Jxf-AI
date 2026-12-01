import { headers } from "next/headers";

import { emptyState, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { SamplesClient, type SampleListFilters, type SampleRowView } from "./SamplesClient";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
const STATUS_VALUES = [
  "requested",
  "pending_approval",
  "approved",
  "rejected",
  "preparing",
  "shipped",
  "received",
  "returned",
  "cancelled",
];
const TARGET_VALUES = ["customer", "supplier", "general"];

interface SampleShipmentQueryRow {
  id: string;
  code: string;
  target_type: string;
  status: string;
  ship_date: string | null;
  account_name: string | null;
  supplier_name: string | null;
  receiver_name: string | null;
  courier_company: string | null;
  courier_type: string | null;
  tracking_no: string | null;
  courier_fee: string;
  sample_fee: string;
  currency: string;
  item_count: number;
  sales_name: string | null;
  approval_note: string | null;
}

function single(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

export default async function SamplesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const status = STATUS_VALUES.includes(single(raw.status)) ? single(raw.status) : "";
  const target = TARGET_VALUES.includes(single(raw.target)) ? single(raw.target) : "";
  const filters: SampleListFilters = { q: single(raw.q), status, target };
  const page = Math.max(1, Number.parseInt(single(raw.page), 10) || 1);

  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法查看寄样记录。</div>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    const counts = await client.query<{ status: string; total: number }>(
      `select status, count(*)::int as total
         from sample_shipments
        where tenant_id = $1
        group by status`,
      [context.tenantId],
    );

    const values: unknown[] = [context.tenantId];
    const conditions: string[] = ["s.tenant_id = $1"];
    if (status) {
      values.push(status);
      conditions.push(`s.status = $${values.length}`);
    }
    if (target) {
      values.push(target);
      conditions.push(`s.target_type = $${values.length}`);
    }
    if (filters.q) {
      values.push(`%${filters.q.replace(/[\\%_]/g, (match) => `\\${match}`)}%`);
      const key = `$${values.length}`;
      conditions.push(
        `(s.code ilike ${key} or coalesce(s.tracking_no, '') ilike ${key}
          or coalesce(s.receiver_name, '') ilike ${key}
          or coalesce(s.supplier_name, '') ilike ${key}
          or coalesce(a.name, '') ilike ${key})`,
      );
    }
    const where = conditions.join(" and ");

    const rows = await client.query<SampleShipmentQueryRow>(
      `select s.id, s.code, s.target_type, s.status, s.ship_date::text as ship_date,
              a.name as account_name, s.supplier_name, s.receiver_name,
              s.courier_company, s.courier_type, s.tracking_no,
              s.courier_fee::text as courier_fee, s.sample_fee::text as sample_fee,
              s.currency,
              (select count(*)::int from sample_shipment_items i where i.shipment_id = s.id) as item_count,
              u.name as sales_name, s.approval_note
         from sample_shipments s
         left join crm_accounts a on a.id = s.account_id
         left join users u on u.id = s.sales_user_id
        where ${where}
        order by coalesce(s.ship_date, s.created_at::date) desc, s.code desc
        limit $${values.length + 1} offset $${values.length + 2}`,
      [...values, PAGE_SIZE, (page - 1) * PAGE_SIZE],
    );
    const total = await client.query<{ total: number }>(
      `select count(*)::int as total
         from sample_shipments s
         left join crm_accounts a on a.id = s.account_id
        where ${where}`,
      values,
    );

    return {
      counts: counts.rows,
      rows: rows.rows,
      total: total.rows[0]?.total ?? 0,
      canRead: permissions.grants.has("trade:sample_read"),
      canWrite: permissions.grants.has("trade:sample_write"),
    };
  });

  if (!data.canRead) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有「查看样品与寄样」权限。</div>
      </section>
    );
  }

  const rows: SampleRowView[] = data.rows.map((row) => ({
    id: row.id,
    code: row.code,
    targetType: row.target_type as SampleRowView["targetType"],
    status: row.status as SampleRowView["status"],
    shipDate: row.ship_date ?? "",
    accountName: row.account_name ?? "",
    supplierName: row.supplier_name ?? "",
    receiverName: row.receiver_name ?? "",
    courierCompany: row.courier_company ?? "",
    courierType: row.courier_type ?? "",
    trackingNo: row.tracking_no ?? "",
    courierFee: row.courier_fee,
    sampleFee: row.sample_fee,
    currency: row.currency,
    approvalNote: row.approval_note ?? "",
    itemCount: row.item_count,
    salesName: row.sales_name ?? "",
  }));

  const countMap: Record<string, number> = {};
  for (const row of data.counts) {
    countMap[row.status] = row.total;
  }

  return (
    <SamplesClient
      rows={rows}
      filters={filters}
      counts={countMap}
      total={data.total}
      page={page}
      pageSize={PAGE_SIZE}
      canWrite={data.canWrite}
    />
  );
}
