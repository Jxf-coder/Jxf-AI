import { headers } from "next/headers";

import { badge, btnBlue, btnGhost, card, emptyState, meta, pageSubtitle, pageTitle, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";
import { dateParam } from "@/lib/crm/params";

export const dynamic = "force-dynamic";

interface QueryRow {
  id: string;
  invoice_no: string | null;
  ship_date: string;
  contract_code: string;
  contract_date: string;
  account_name: string | null;
  sales_name: string | null;
  port_loading: string | null;
  port_destination: string | null;
  price_term: string | null;
  product_code: string | null;
  name_cn: string | null;
  customer_sku: string | null;
  contract_qty: string | null;
  qty: string;
  amount: string | null;
  carton_20ft_single: number;
  carton_20ft_double: number;
  carton_20ft_bulk: number;
  carton_net_weight: string | null;
  carton_gross_weight: string | null;
  currency: string;
}

function single(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

function money(value: string | null): string {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed)
    ? parsed.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : "0.00";
}

const TH =
  "whitespace-nowrap px-3 py-2.5 text-left text-[10.5px] font-semibold uppercase tracking-[0.08em] text-zinc-400";
const TD = "truncate px-3 py-2.5 text-[12px] text-zinc-700 tabular-nums";
const field =
  "w-full rounded-2xl border-0 bg-apple-canvas px-3.5 py-2.5 text-[13px] text-zinc-900 outline-none transition-all duration-200 placeholder:text-zinc-400 focus:bg-white focus:ring-2 focus:ring-apple-blue/20";

const PAGE_SIZE = 200;

export default async function ContractShipmentsReportPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const pageParam = Number(single(raw.page));
  const page = Number.isInteger(pageParam) && pageParam > 0 ? pageParam : 1;
  const filters = {
    account: single(raw.account),
    sales: single(raw.sales),
    contractCode: single(raw.contractCode),
    product: single(raw.product),
    invoiceNo: single(raw.invoiceNo),
    customerSku: single(raw.customerSku),
    dateFrom: dateParam(single(raw.dateFrom)),
    dateTo: dateParam(single(raw.dateTo)),
    shipFrom: dateParam(single(raw.shipFrom)),
    shipTo: dateParam(single(raw.shipTo)),
  };

  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法查看出货明细。</div>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    if (!permissions.grants.has("trade:contract_read")) {
      return {
        canRead: false,
        canExport: false,
        rows: [] as QueryRow[],
        total: 0,
        totalAmount: 0,
        totalCartons: { single: 0, double: 0, bulk: 0 },
        page: 1,
        pageCount: 1,
      };
    }
    const values: unknown[] = [context.tenantId];
    const conditions: string[] = ["c.tenant_id = $1"];
    if (filters.account) {
      values.push(likePattern(filters.account));
      conditions.push(`coalesce(a.name, '') ilike $${values.length}`);
    }
    if (filters.sales) {
      values.push(likePattern(filters.sales));
      conditions.push(`coalesce(u.name, '') ilike $${values.length}`);
    }
    if (filters.contractCode) {
      values.push(likePattern(filters.contractCode));
      conditions.push(`c.code ilike $${values.length}`);
    }
    if (filters.product) {
      values.push(likePattern(filters.product));
      const key = `$${values.length}`;
      conditions.push(`(coalesce(i.product_code, '') ilike ${key} or coalesce(i.name_cn, '') ilike ${key})`);
    }
    if (filters.invoiceNo) {
      values.push(likePattern(filters.invoiceNo));
      conditions.push(`coalesce(s.invoice_no, '') ilike $${values.length}`);
    }
    if (filters.customerSku) {
      values.push(likePattern(filters.customerSku));
      conditions.push(`coalesce(i.customer_sku, '') ilike $${values.length}`);
    }
    if (filters.dateFrom) {
      values.push(filters.dateFrom);
      conditions.push(`c.contract_date >= $${values.length}::date`);
    }
    if (filters.dateTo) {
      values.push(filters.dateTo);
      conditions.push(`c.contract_date <= $${values.length}::date`);
    }
    if (filters.shipFrom) {
      values.push(filters.shipFrom);
      conditions.push(`s.ship_date >= $${values.length}::date`);
    }
    if (filters.shipTo) {
      values.push(filters.shipTo);
      conditions.push(`s.ship_date <= $${values.length}::date`);
    }
    const where = conditions.join(" and ");
    // 先取总数与合计：分页后页脚仍展示「全部筛选结果」的金额与箱数
    const totals = await client.query<{
      total: string;
      amount: string;
      single: string;
      double: string;
      bulk: string;
    }>(
      `select count(*)::text as total,
              coalesce(sum(si.amount), 0)::text as amount,
              coalesce(sum(si.carton_20ft_single), 0)::text as single,
              coalesce(sum(si.carton_20ft_double), 0)::text as double,
              coalesce(sum(si.carton_20ft_bulk), 0)::text as bulk
         from contract_shipment_items si
         join contract_shipments s on s.id = si.shipment_id
         join contracts c on c.id = s.contract_id
         left join contract_items i on i.id = si.contract_item_id
         left join crm_accounts a on a.id = c.account_id
         left join users u on u.id = c.sales_user_id
        where ${where}`,
      values,
    );
    const total = Number(totals.rows[0]?.total ?? 0);
    const totalAmount = Number(totals.rows[0]?.amount ?? 0);
    const totalCartons = {
      single: Number(totals.rows[0]?.single ?? 0),
      double: Number(totals.rows[0]?.double ?? 0),
      bulk: Number(totals.rows[0]?.bulk ?? 0),
    };
    const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const currentPage = Math.min(page, pageCount);

    const pagedValues = [...values, PAGE_SIZE, (currentPage - 1) * PAGE_SIZE];
    const rows = await client.query<QueryRow>(
      `select si.id, s.invoice_no, s.ship_date::text as ship_date,
              c.code as contract_code, c.contract_date::text as contract_date,
              a.name as account_name, u.name as sales_name,
              s.port_loading, s.port_destination, c.price_term,
              i.product_code, i.name_cn, i.customer_sku,
              i.qty::text as contract_qty, si.qty::text as qty,
              si.amount::text as amount,
              si.carton_20ft_single, si.carton_20ft_double, si.carton_20ft_bulk,
              si.carton_net_weight::text as carton_net_weight,
              si.carton_gross_weight::text as carton_gross_weight,
              c.currency
         from contract_shipment_items si
         join contract_shipments s on s.id = si.shipment_id
         join contracts c on c.id = s.contract_id
         left join contract_items i on i.id = si.contract_item_id
         left join crm_accounts a on a.id = c.account_id
         left join users u on u.id = c.sales_user_id
        where ${where}
        order by s.ship_date desc, c.code desc, i.line_no
        limit $${pagedValues.length - 1} offset $${pagedValues.length}`,
      pagedValues,
    );
    return {
      canRead: true,
      canExport: permissions.grants.has("trade:export"),
      rows: rows.rows,
      total,
      totalAmount,
      totalCartons,
      page: currentPage,
      pageCount,
    };
  });

  if (!data.canRead) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有「查看合同与出货」权限。</div>
      </section>
    );
  }

  const exportParams = new URLSearchParams({ mode: "shipments" });
  for (const [key, value] of Object.entries(filters)) {
    if (value) exportParams.set(key, value);
  }

  /** 保留筛选条件的分页链接 */
  function pageHref(nextPage: number): string {
    const params = new URLSearchParams(exportParams);
    params.delete("mode");
    if (nextPage > 1) params.set("page", String(nextPage));
    const query = params.toString();
    return query ? `/crm/contracts/shipments?${query}` : "/crm/contracts/shipments";
  }

  return (
    <section className={pageWrap}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className={pageTitle}>合同出货情况明细表</h1>
          <p className={pageSubtitle}>按出货日期与合同维度列出每一笔出货明细，含 20'FT 箱型统计与单箱毛净重。</p>
        </div>
        <div className="flex items-center gap-2">
          <span className={`${badge("muted")} tabular-nums`}>共 {data.total} 行</span>
          {data.canExport ? (
            <a
              className={btnBlue}
              href={`/api/crm/contracts/export?${exportParams.toString()}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              导出 CSV
            </a>
          ) : null}
        </div>
      </div>

      <form method="get" className={`${card} mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-6`}>
        {[
          { name: "contractCode", label: "合同号", value: filters.contractCode },
          { name: "account", label: "客户名称", value: filters.account },
          { name: "sales", label: "业务员", value: filters.sales },
          { name: "product", label: "产品名称 / 代码", value: filters.product },
          { name: "invoiceNo", label: "发票号", value: filters.invoiceNo },
          { name: "customerSku", label: "客户方货号", value: filters.customerSku },
        ].map((item) => (
          <label key={item.name} className="text-[11px] text-zinc-500">
            {item.label}
            <input name={item.name} defaultValue={item.value} className={`${field} mt-1`} maxLength={80} />
          </label>
        ))}
        <label className="text-[11px] text-zinc-500">
          合同签约从
          <input type="date" name="dateFrom" defaultValue={filters.dateFrom} className={`${field} mt-1`} />
        </label>
        <label className="text-[11px] text-zinc-500">
          合同签约至
          <input type="date" name="dateTo" defaultValue={filters.dateTo} className={`${field} mt-1`} />
        </label>
        <label className="text-[11px] text-zinc-500">
          出货日期从
          <input type="date" name="shipFrom" defaultValue={filters.shipFrom} className={`${field} mt-1`} />
        </label>
        <label className="text-[11px] text-zinc-500">
          出货日期至
          <input type="date" name="shipTo" defaultValue={filters.shipTo} className={`${field} mt-1`} />
        </label>
        <div className="flex flex-wrap items-end justify-end gap-2 sm:col-span-2 lg:col-span-2">
          <button type="submit" className={btnBlue}>
            查询
          </button>
          <a href="/crm/contracts/shipments" className={btnGhost}>
            重置
          </a>
        </div>
      </form>

      <section className={`${card} mt-3`}>
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full min-w-[1400px] table-fixed border-collapse">
            <thead>
              <tr className="border-b border-black/[0.06]">
                <th className={`${TH} w-[120px]`}>发票号</th>
                <th className={`${TH} w-[100px]`}>出货日期</th>
                <th className={`${TH} w-[150px]`}>合同号</th>
                <th className={`${TH} w-[105px]`}>签约日期</th>
                <th className={TH}>客户名称</th>
                <th className={`${TH} w-[90px]`}>业务员</th>
                <th className={`${TH} w-[100px]`}>装运港</th>
                <th className={`${TH} w-[100px]`}>目的港</th>
                <th className={`${TH} w-[90px]`}>价格条款</th>
                <th className={TH}>中文品名</th>
                <th className={`${TH} w-[110px]`}>客户方货号</th>
                <th className={`${TH} w-[90px]`}>订单数量</th>
                <th className={`${TH} w-[90px]`}>出货数量</th>
                <th className={`${TH} w-[110px]`}>出货金额</th>
                <th className={`${TH} w-[60px]`}>币种</th>
                <th className={`${TH} w-[80px]`}>20'FT*1</th>
                <th className={`${TH} w-[80px]`}>20'FT*2</th>
                <th className={`${TH} w-[90px]`}>20'不打托</th>
                <th className={`${TH} w-[110px]`}>单箱净重/毛重</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.length === 0 ? (
                <tr>
                  <td colSpan={19} className="px-3 py-10">
                    <div className={emptyState}>没有符合条件的出货明细。</div>
                  </td>
                </tr>
              ) : null}
              {data.rows.map((row) => (
                <tr key={row.id} className="border-b border-black/[0.04] last:border-0 transition-colors hover:bg-apple-hover-tint">
                  <td className={TD}>{row.invoice_no || "—"}</td>
                  <td className={TD}>{row.ship_date}</td>
                  <td className={`${TD} font-medium text-zinc-900`}>{row.contract_code}</td>
                  <td className={TD}>{row.contract_date}</td>
                  <td className={TD} title={row.account_name ?? ""}>{row.account_name || "—"}</td>
                  <td className={TD}>{row.sales_name || "—"}</td>
                  <td className={TD}>{row.port_loading || "—"}</td>
                  <td className={TD}>{row.port_destination || "—"}</td>
                  <td className={TD}>{row.price_term || "—"}</td>
                  <td className={TD} title={row.name_cn ?? ""}>{row.name_cn || "—"}</td>
                  <td className={TD}>{row.customer_sku || "—"}</td>
                  <td className={TD}>{row.contract_qty ?? "—"}</td>
                  <td className={TD}>{row.qty}</td>
                  <td className={`${TD} font-medium text-zinc-900`}>{money(row.amount)}</td>
                  <td className={TD}>{row.currency}</td>
                  <td className={TD}>{row.carton_20ft_single || "—"}</td>
                  <td className={TD}>{row.carton_20ft_double || "—"}</td>
                  <td className={TD}>{row.carton_20ft_bulk || "—"}</td>
                  <td className={TD}>
                    {row.carton_net_weight || row.carton_gross_weight
                      ? `${row.carton_net_weight || "—"} / ${row.carton_gross_weight || "—"}`
                      : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-black/[0.06] bg-apple-canvas/60">
                <td className={`${TD} font-semibold text-zinc-900`} colSpan={13}>
                  合计（全部筛选结果）
                </td>
                <td className={`${TD} font-semibold text-zinc-900`}>{money(String(data.totalAmount))}</td>
                <td />
                <td className={`${TD} font-semibold text-zinc-900`}>{data.totalCartons.single}</td>
                <td className={`${TD} font-semibold text-zinc-900`}>{data.totalCartons.double}</td>
                <td className={`${TD} font-semibold text-zinc-900`}>{data.totalCartons.bulk}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-black/[0.04] pt-3">
          <span className={`${meta} tabular-nums`}>
            共 {data.total} 行 · 第 {data.page} / {data.pageCount} 页
          </span>
          <div className="flex items-center gap-2">
            {data.page > 1 ? (
              <a className={btnGhost} href={pageHref(data.page - 1)}>
                上一页
              </a>
            ) : (
              <span className={`${btnGhost} cursor-not-allowed opacity-40`} aria-disabled>
                上一页
              </span>
            )}
            {data.page < data.pageCount ? (
              <a className={btnGhost} href={pageHref(data.page + 1)}>
                下一页
              </a>
            ) : (
              <span className={`${btnGhost} cursor-not-allowed opacity-40`} aria-disabled>
                下一页
              </span>
            )}
          </div>
        </div>
      </section>
    </section>
  );
}
