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
  account_name: string | null;
  product_code: string | null;
  customer_sku: string | null;
  name_cn: string | null;
  spec_cn: string | null;
  unit: string | null;
  qty: string;
  currency: string;
  unit_price: string;
  amount: string | null;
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

export default async function ContractSalesDetailPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const pageParam = Number(single(raw.page));
  const page = Number.isInteger(pageParam) && pageParam > 0 ? pageParam : 1;
  const filters = {
    sales: single(raw.sales),
    department: single(raw.department),
    contractCode: single(raw.contractCode),
    invoiceNo: single(raw.invoiceNo),
    exporter: single(raw.exporter),
    account: single(raw.account),
    shipFrom: dateParam(single(raw.shipFrom)),
    shipTo: dateParam(single(raw.shipTo)),
  };

  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法查看销售明细。</div>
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
        page: 1,
        pageCount: 1,
      };
    }
    const values: unknown[] = [context.tenantId];
    const conditions: string[] = ["c.tenant_id = $1"];
    if (filters.sales) {
      values.push(likePattern(filters.sales));
      conditions.push(`coalesce(u.name, '') ilike $${values.length}`);
    }
    if (filters.department) {
      values.push(likePattern(filters.department));
      conditions.push(`coalesce(d.name, '') ilike $${values.length}`);
    }
    if (filters.contractCode) {
      values.push(likePattern(filters.contractCode));
      conditions.push(`c.code ilike $${values.length}`);
    }
    if (filters.invoiceNo) {
      values.push(likePattern(filters.invoiceNo));
      conditions.push(`coalesce(s.invoice_no, '') ilike $${values.length}`);
    }
    if (filters.exporter) {
      values.push(likePattern(filters.exporter));
      conditions.push(`coalesce(c.exporter, '') ilike $${values.length}`);
    }
    if (filters.account) {
      values.push(likePattern(filters.account));
      conditions.push(`coalesce(a.name, '') ilike $${values.length}`);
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
    // 先取总数与总金额：分页后页脚仍展示「全部筛选结果」的合计
    const totals = await client.query<{ total: string; amount: string }>(
      `select count(*)::text as total, coalesce(sum(si.amount), 0)::text as amount
         from contract_shipment_items si
         join contract_shipments s on s.id = si.shipment_id
         join contracts c on c.id = s.contract_id
         left join contract_items i on i.id = si.contract_item_id
         left join crm_accounts a on a.id = c.account_id
         left join users u on u.id = c.sales_user_id
         left join departments d on d.id = c.department_id
        where ${where}`,
      values,
    );
    const total = Number(totals.rows[0]?.total ?? 0);
    const totalAmount = Number(totals.rows[0]?.amount ?? 0);
    const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const currentPage = Math.min(page, pageCount);

    const pagedValues = [...values, PAGE_SIZE, (currentPage - 1) * PAGE_SIZE];
    const rows = await client.query<QueryRow>(
      `select si.id, s.invoice_no, s.ship_date::text as ship_date, c.code as contract_code,
              a.name as account_name, i.product_code, i.customer_sku, i.name_cn, i.spec_cn,
              i.unit, si.qty::text as qty, c.currency,
              i.unit_price::text as unit_price, si.amount::text as amount
         from contract_shipment_items si
         join contract_shipments s on s.id = si.shipment_id
         join contracts c on c.id = s.contract_id
         left join contract_items i on i.id = si.contract_item_id
         left join crm_accounts a on a.id = c.account_id
         left join users u on u.id = c.sales_user_id
         left join departments d on d.id = c.department_id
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

  const exportParams = new URLSearchParams({ mode: "sales" });
  for (const [key, value] of Object.entries(filters)) {
    if (value) exportParams.set(key, value);
  }

  /** 保留筛选条件的分页链接 */
  function pageHref(nextPage: number): string {
    const params = new URLSearchParams(exportParams);
    params.delete("mode");
    if (nextPage > 1) params.set("page", String(nextPage));
    const query = params.toString();
    return query ? `/crm/contracts/sales?${query}` : "/crm/contracts/sales";
  }

  return (
    <section className={pageWrap}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className={pageTitle}>销售明细查询</h1>
          <p className={pageSubtitle}>按出货日期列出已出货的产品销售明细，金额取自合同快照。</p>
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
          { name: "sales", label: "业务员", value: filters.sales },
          { name: "department", label: "部门", value: filters.department },
          { name: "contractCode", label: "合同号", value: filters.contractCode },
          { name: "invoiceNo", label: "发票号", value: filters.invoiceNo },
          { name: "exporter", label: "出口公司", value: filters.exporter },
          { name: "account", label: "客户名称", value: filters.account },
        ].map((item) => (
          <label key={item.name} className="text-[11px] text-zinc-500">
            {item.label}
            <input name={item.name} defaultValue={item.value} className={`${field} mt-1`} maxLength={80} />
          </label>
        ))}
        <label className="text-[11px] text-zinc-500">
          出货日期从
          <input type="date" name="shipFrom" defaultValue={filters.shipFrom} className={`${field} mt-1`} />
        </label>
        <label className="text-[11px] text-zinc-500">
          出货日期至
          <input type="date" name="shipTo" defaultValue={filters.shipTo} className={`${field} mt-1`} />
        </label>
        <div className="flex flex-wrap items-end justify-end gap-2 sm:col-span-2 lg:col-span-4">
          <button type="submit" className={btnBlue}>
            查询
          </button>
          <a href="/crm/contracts/sales" className={btnGhost}>
            重置
          </a>
        </div>
      </form>

      <section className={`${card} mt-3`}>
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full min-w-[1300px] table-fixed border-collapse">
            <thead>
              <tr className="border-b border-black/[0.06]">
                <th className={`${TH} w-[120px]`}>发票号</th>
                <th className={`${TH} w-[100px]`}>出货日期</th>
                <th className={`${TH} w-[150px]`}>合同号</th>
                <th className={TH}>客户名称</th>
                <th className={`${TH} w-[130px]`}>产品代码</th>
                <th className={`${TH} w-[120px]`}>客户方货号</th>
                <th className={TH}>中文品名</th>
                <th className={TH}>中文规格</th>
                <th className={`${TH} w-[70px]`}>单位</th>
                <th className={`${TH} w-[80px]`}>数量</th>
                <th className={`${TH} w-[60px]`}>币种</th>
                <th className={`${TH} w-[90px]`}>单价</th>
                <th className={`${TH} w-[110px]`}>金额</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.length === 0 ? (
                <tr>
                  <td colSpan={13} className="px-3 py-10">
                    <div className={emptyState}>没有符合条件的销售明细。</div>
                  </td>
                </tr>
              ) : null}
              {data.rows.map((row) => (
                <tr key={row.id} className="border-b border-black/[0.04] last:border-0 transition-colors hover:bg-apple-hover-tint">
                  <td className={TD}>{row.invoice_no || "—"}</td>
                  <td className={TD}>{row.ship_date}</td>
                  <td className={`${TD} font-medium text-zinc-900`}>{row.contract_code}</td>
                  <td className={TD} title={row.account_name ?? ""}>{row.account_name || "—"}</td>
                  <td className={TD}>{row.product_code || "—"}</td>
                  <td className={TD}>{row.customer_sku || "—"}</td>
                  <td className={TD} title={row.name_cn ?? ""}>{row.name_cn || "—"}</td>
                  <td className={TD} title={row.spec_cn ?? ""}>{row.spec_cn || "—"}</td>
                  <td className={TD}>{row.unit || "—"}</td>
                  <td className={TD}>{row.qty}</td>
                  <td className={TD}>{row.currency}</td>
                  <td className={TD}>{row.unit_price}</td>
                  <td className={`${TD} font-medium text-zinc-900`}>{money(row.amount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-black/[0.06] bg-apple-canvas/60">
                <td className={`${TD} font-semibold text-zinc-900`} colSpan={12}>
                  合计（全部筛选结果）
                </td>
                <td className={`${TD} font-semibold text-zinc-900`}>{money(String(data.totalAmount))}</td>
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
