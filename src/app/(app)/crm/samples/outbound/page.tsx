import { headers } from "next/headers";

import { pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { OutboundClient, type OutboundFilters, type OutboundRowView } from "./OutboundClient";
import { EmptyState } from "@/components/knowledge/EmptyState";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

interface OutboundQueryRow {
  id: string;
  code: string;
  borrow_date: string;
  borrower_name: string | null;
  warehouse: string | null;
  status: string;
  remark: string | null;
  item_count: number;
  total_qty: string | null;
}

function single(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

function dateOnly(value: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
}

export default async function SampleOutboundPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const filters: OutboundFilters = {
    q: single(raw.q),
    from: dateOnly(single(raw.from)),
    to: dateOnly(single(raw.to)),
  };
  const page = Math.max(1, Number.parseInt(single(raw.page), 10) || 1);

  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有有效任用，无法查看样品出库。</EmptyState>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    const values: unknown[] = [context.tenantId];
    const conditions: string[] = ["o.tenant_id = $1"];
    if (filters.from) {
      values.push(filters.from);
      conditions.push(`o.borrow_date >= $${values.length}::date`);
    }
    if (filters.to) {
      values.push(filters.to);
      conditions.push(`o.borrow_date <= $${values.length}::date`);
    }
    if (filters.q) {
      values.push(`%${filters.q.replace(/[\\%_]/g, (match) => `\\${match}`)}%`);
      const key = `$${values.length}`;
      conditions.push(
        `(o.code ilike ${key} or coalesce(u.name, '') ilike ${key} or coalesce(o.warehouse, '') ilike ${key})`,
      );
    }
    const where = conditions.join(" and ");

    const rows = await client.query<OutboundQueryRow>(
      `select o.id, o.code, o.borrow_date::text as borrow_date, u.name as borrower_name,
              o.warehouse, o.status, o.remark,
              (select count(*)::int from sample_outbound_items i
                where i.outbound_id = o.id and i.tenant_id = o.tenant_id) as item_count,
              (select coalesce(sum(i.qty), 0)::text from sample_outbound_items i
                where i.outbound_id = o.id and i.tenant_id = o.tenant_id) as total_qty
         from sample_outbounds o
         left join users u on u.id = o.borrower_user_id
        where ${where}
        order by o.borrow_date desc, o.code desc
        limit $${values.length + 1} offset $${values.length + 2}`,
      [...values, PAGE_SIZE, (page - 1) * PAGE_SIZE],
    );
    const total = await client.query<{ total: number }>(
      `select count(*)::int as total
         from sample_outbounds o
         left join users u on u.id = o.borrower_user_id
        where ${where}`,
      values,
    );

    return {
      rows: rows.rows,
      total: total.rows[0]?.total ?? 0,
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

  const rows: OutboundRowView[] = data.rows.map((row) => ({
    id: row.id,
    code: row.code,
    borrowDate: row.borrow_date,
    borrowerName: row.borrower_name ?? "",
    warehouse: row.warehouse ?? "",
    status: row.status as OutboundRowView["status"],
    remark: row.remark ?? "",
    itemCount: row.item_count,
    totalQty: row.total_qty ?? "0",
  }));

  return (
    <OutboundClient
      rows={rows}
      filters={filters}
      total={data.total}
      page={page}
      pageSize={PAGE_SIZE}
      canWrite={data.canWrite}
    />
  );
}
