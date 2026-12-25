import { headers } from "next/headers";

import { emptyState, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";
import { dateParam } from "@/lib/crm/params";

import { ContractsClient, type ContractListFilters, type ContractListRow } from "./ContractsClient";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
const STATUS_VALUES = [
  "draft",
  "revising",
  "pending_approval",
  "approved",
  "approved_group",
  "signed",
  "rejected",
  "shipping",
  "completed",
  "cancelled",
  "archived",
];
const EXECUTION_VALUES = ["not_started", "partial", "completed"];

interface ContractRowQuery {
  id: string;
  code: string;
  contract_date: string;
  account_name: string | null;
  quote_code: string | null;
  status: string;
  execution_status: string;
  sales_name: string | null;
  total_amount: string;
  currency: string;
  latest_ship_date: string | null;
  approved_at: string | null;
  exporter: string | null;
  shipping_deadline: string | null;
  port_destination: string | null;
  attachment_count: number;
  approved_by_name: string | null;
  rejected_reason: string | null;
}

function single(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

export default async function CrmContractsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const status = STATUS_VALUES.includes(single(raw.status)) ? single(raw.status) : "";
  const execution = EXECUTION_VALUES.includes(single(raw.execution)) ? single(raw.execution) : "";
  const filters: ContractListFilters = {
    q: single(raw.q),
    status,
    execution,
    dateFrom: dateParam(single(raw.dateFrom)),
    dateTo: dateParam(single(raw.dateTo)),
    account: single(raw.account),
    contractCode: single(raw.contractCode),
    exporter: single(raw.exporter),
    product: single(raw.product),
    hsCode: single(raw.hsCode),
  };
  const page = Math.max(1, Number.parseInt(single(raw.page), 10) || 1);

  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法查看合同。</div>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    const counts = await client.query<{ status: string; total: number }>(
      `select status, count(*)::int as total
         from contracts
        where tenant_id = $1
        group by status`,
      [context.tenantId],
    );

    const executionCounts = await client.query<{ execution_status: string; total: number }>(
      `select execution_status, count(*)::int as total
         from contracts
        where tenant_id = $1
        group by execution_status`,
      [context.tenantId],
    );

    const values: unknown[] = [context.tenantId];
    const conditions: string[] = ["c.tenant_id = $1"];
    if (status === "approved_group") {
      conditions.push("c.status in ('approved', 'signed', 'shipping', 'completed')");
    } else if (status) {
      values.push(status);
      conditions.push(`c.status = $${values.length}`);
    }
    if (execution) {
      values.push(execution);
      conditions.push(`c.execution_status = $${values.length}`);
    }
    if (filters.q) {
      values.push(`%${filters.q.replace(/[\\%_]/g, (match) => `\\${match}`)}%`);
      const key = `$${values.length}`;
      conditions.push(
        `(c.code ilike ${key} or coalesce(a.name, '') ilike ${key} or coalesce(c.quote_code, '') ilike ${key})`,
      );
    }
    if (filters.account) {
      values.push(likePattern(filters.account));
      conditions.push(`coalesce(a.name, '') ilike $${values.length}`);
    }
    if (filters.contractCode) {
      values.push(likePattern(filters.contractCode));
      conditions.push(`c.code ilike $${values.length}`);
    }
    if (filters.exporter) {
      values.push(likePattern(filters.exporter));
      conditions.push(`coalesce(c.exporter, '') ilike $${values.length}`);
    }
    if (filters.product || filters.hsCode) {
      const sub: string[] = ["ci.contract_id = c.id", "ci.tenant_id = c.tenant_id"];
      if (filters.product) {
        values.push(likePattern(filters.product));
        const key = `$${values.length}`;
        sub.push(`(coalesce(ci.product_code, '') ilike ${key} or coalesce(ci.name_cn, '') ilike ${key})`);
      }
      if (filters.hsCode) {
        values.push(likePattern(filters.hsCode));
        sub.push(`coalesce(ci.hs_code, '') ilike $${values.length}`);
      }
      conditions.push(`exists (select 1 from contract_items ci where ${sub.join(" and ")})`);
    }
    if (filters.dateFrom) {
      values.push(filters.dateFrom);
      conditions.push(`c.contract_date >= $${values.length}::date`);
    }
    if (filters.dateTo) {
      values.push(filters.dateTo);
      conditions.push(`c.contract_date <= $${values.length}::date`);
    }
    const where = conditions.join(" and ");
    const rows = await client.query<ContractRowQuery>(
      `select c.id, c.code, c.contract_date::text as contract_date, a.name as account_name,
              c.quote_code, c.status, c.execution_status, u.name as sales_name,
              c.total_amount::text as total_amount, c.currency,
              c.latest_ship_date::text as latest_ship_date, c.exporter,
              c.shipping_deadline, c.port_destination,
              coalesce((select count(*)::int from contract_documents d
                         where d.contract_id = c.id and d.tenant_id = c.tenant_id), 0) as attachment_count,
              to_char(c.approved_at, 'YYYY-MM-DD HH24:MI') as approved_at,
              u2.name as approved_by_name, c.rejected_reason
         from contracts c
         left join crm_accounts a on a.id = c.account_id
         left join users u on u.id = c.sales_user_id
         left join users u2 on u2.id = c.approved_by
        where ${where}
        order by c.contract_date desc, c.code desc
        limit $${values.length + 1} offset $${values.length + 2}`,
      [...values, PAGE_SIZE, (page - 1) * PAGE_SIZE],
    );
    const total = await client.query<{ total: number }>(
      `select count(*)::int as total
         from contracts c
         left join crm_accounts a on a.id = c.account_id
        where ${where}`,
      values,
    );

    return {
      counts: counts.rows,
      executionCounts: executionCounts.rows,
      rows: rows.rows,
      total: total.rows[0]?.total ?? 0,
      canRead: permissions.grants.has("trade:contract_read"),
      canWrite: permissions.grants.has("trade:contract_write"),
      canApprove: permissions.grants.has("trade:contract_approve"),
      canExport: permissions.grants.has("trade:export"),
    };
  });

  if (!data.canRead) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有「查看合同」权限，无法查看合同。</div>
      </section>
    );
  }

  const contracts: ContractListRow[] = data.rows.map((row) => ({
    id: row.id,
    code: row.code,
    contractDate: row.contract_date,
    accountName: row.account_name ?? "",
    quoteCode: row.quote_code ?? "",
    status: row.status,
    executionStatus: row.execution_status,
    salesName: row.sales_name ?? "",
    totalAmount: row.total_amount,
    currency: row.currency,
    latestShipDate: row.latest_ship_date ?? "",
    approvedAt: row.approved_at ?? "",
    exporter: row.exporter ?? "",
    shippingDeadline: row.shipping_deadline ?? "",
    portDestination: row.port_destination ?? "",
    attachmentCount: row.attachment_count ?? 0,
    approvalInfo:
      row.status === "pending_approval"
        ? "待审批"
        : row.status === "rejected"
          ? `退回 · ${row.rejected_reason ?? "未填写原因"}`
          : ["approved", "shipping", "completed"].includes(row.status)
            ? `${row.approved_by_name ?? "已审批"}${row.approved_at ? ` · ${row.approved_at}` : ""}`
            : "—",
  }));

  const countMap: Record<string, number> = {};
  for (const row of data.counts) {
    countMap[row.status] = row.total;
  }
  countMap.approved_group =
    (countMap.approved ?? 0) + (countMap.signed ?? 0) + (countMap.shipping ?? 0) + (countMap.completed ?? 0);

  const executionCountMap: Record<string, number> = {};
  for (const row of data.executionCounts) {
    executionCountMap[row.execution_status] = row.total;
  }

  return (
    <ContractsClient
      contracts={contracts}
      filters={filters}
      counts={countMap}
      executionCounts={executionCountMap}
      total={data.total}
      page={page}
      pageSize={PAGE_SIZE}
      canWrite={data.canWrite}
      canApprove={data.canApprove}
      canExport={data.canExport}
      isL1={context.accessLevel === "L1"}
    />
  );
}
