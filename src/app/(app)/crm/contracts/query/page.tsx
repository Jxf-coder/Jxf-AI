import { headers } from "next/headers";

import { badge, btnBlue, btnGhost, card, emptyState, meta, pageSubtitle, pageTitle, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";
import { dateParam } from "@/lib/crm/params";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 200;

const STATUS_VALUES = [
  "draft",
  "revising",
  "pending_approval",
  "approved",
  "approved_group",
  "rejected",
  "shipping",
  "completed",
  "cancelled",
  "archived",
];

interface QueryRow {
  id: string;
  code: string;
  contract_date: string;
  account_name: string | null;
  sales_name: string | null;
  exporter: string | null;
  shipping_deadline: string | null;
  payment_term: string | null;
  price_term: string | null;
  total_amount: string;
  amount_cny: string | null;
  currency: string;
  status: string;
  execution_status: string;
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

const STATUS_LABELS: Record<string, string> = {
  draft: "草稿",
  revising: "修改中",
  pending_approval: "待审批",
  approved: "已审批",
  rejected: "审批退回",
  shipping: "出货中",
  completed: "已完成",
  cancelled: "作废",
  archived: "已归档",
};

const TH =
  "whitespace-nowrap px-3 py-2.5 text-left text-[10.5px] font-semibold uppercase tracking-[0.08em] text-zinc-400";
const TD = "truncate px-3 py-2.5 text-[12px] text-zinc-700 tabular-nums";
const field =
  "w-full rounded-2xl border-0 bg-apple-canvas px-3.5 py-2.5 text-[13px] text-zinc-900 outline-none transition-all duration-200 placeholder:text-zinc-400 focus:bg-white focus:ring-2 focus:ring-apple-blue/20";

export default async function ContractQueryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const filters = {
    account: single(raw.account),
    contractCode: single(raw.contractCode),
    sales: single(raw.sales),
    currency: single(raw.currency).toUpperCase(),
    exporter: single(raw.exporter),
    dateFrom: dateParam(single(raw.dateFrom)),
    dateTo: dateParam(single(raw.dateTo)),
    status: STATUS_VALUES.includes(single(raw.status)) ? single(raw.status) : "",
  };
  const pageParam = Number(single(raw.page));
  const page = Number.isFinite(pageParam) && pageParam >= 1 ? Math.floor(pageParam) : 1;

  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法查询合同。</div>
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
        totals: { amount: 0, cny: 0 },
        total: 0,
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
    if (filters.contractCode) {
      values.push(likePattern(filters.contractCode));
      conditions.push(`c.code ilike $${values.length}`);
    }
    if (filters.sales) {
      values.push(likePattern(filters.sales));
      conditions.push(`coalesce(u.name, '') ilike $${values.length}`);
    }
    if (filters.currency) {
      values.push(filters.currency);
      conditions.push(`c.currency = $${values.length}`);
    }
    if (filters.exporter) {
      values.push(likePattern(filters.exporter));
      conditions.push(`coalesce(c.exporter, '') ilike $${values.length}`);
    }
    if (filters.dateFrom) {
      values.push(filters.dateFrom);
      conditions.push(`c.contract_date >= $${values.length}::date`);
    }
    if (filters.dateTo) {
      values.push(filters.dateTo);
      conditions.push(`c.contract_date <= $${values.length}::date`);
    }
    if (filters.status === "approved_group") {
      conditions.push("c.status in ('approved', 'shipping', 'completed')");
    } else if (filters.status) {
      values.push(filters.status);
      conditions.push(`c.status = $${values.length}`);
    }
    const where = conditions.join(" and ");
    // 合计按全部筛选结果统计，翻页不会改变合计口径
    const totalsRow = await client.query<{ total: number; amount: string; cny: string }>(
      `select count(*)::int as total,
              coalesce(sum(c.total_amount), 0)::text as amount,
              coalesce(sum(c.amount_cny), 0)::text as cny
         from contracts c
         left join crm_accounts a on a.id = c.account_id
         left join users u on u.id = c.sales_user_id
        where ${where}`,
      values,
    );
    const total = Number(totalsRow.rows[0]?.total ?? 0);
    const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const currentPage = Math.min(page, pageCount);
    const pagedValues = [...values, PAGE_SIZE, (currentPage - 1) * PAGE_SIZE];
    const rows = await client.query<QueryRow>(
      `select c.id, c.code, c.contract_date::text as contract_date, a.name as account_name,
              u.name as sales_name, c.exporter, c.shipping_deadline, c.payment_term, c.price_term,
              c.total_amount::text as total_amount, c.amount_cny::text as amount_cny,
              c.currency, c.status, c.execution_status
         from contracts c
         left join crm_accounts a on a.id = c.account_id
         left join users u on u.id = c.sales_user_id
        where ${where}
        order by c.contract_date desc, c.code desc
        limit $${pagedValues.length - 1} offset $${pagedValues.length}`,
      pagedValues,
    );
    return {
      canRead: true,
      canExport: permissions.grants.has("trade:export"),
      rows: rows.rows,
      totals: {
        amount: Number(totalsRow.rows[0]?.amount ?? 0),
        cny: Number(totalsRow.rows[0]?.cny ?? 0),
      },
      total,
      page: currentPage,
      pageCount,
    };
  });

  if (!data.canRead) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有「查看合同」权限。</div>
      </section>
    );
  }

  const exportParams = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value) exportParams.set(key, value);
  }

  /** 保留筛选条件的分页链接 */
  function pageHref(nextPage: number): string {
    const params = new URLSearchParams(exportParams);
    if (nextPage > 1) params.set("page", String(nextPage));
    const query = params.toString();
    return query ? `/crm/contracts/query?${query}` : "/crm/contracts/query";
  }

  return (
    <section className={pageWrap}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className={pageTitle}>合同查询</h1>
          <p className={pageSubtitle}>按客户、业务员、币种与签约日期汇总合同金额；导出受交易导出权限控制。</p>
        </div>
        <div className="flex items-center gap-2">
          <span className={`${badge("muted")} tabular-nums`}>共 {data.total} 份</span>
          {data.canExport ? (
            <a
              className={btnBlue}
              href={`/api/crm/contracts/export?mode=contracts&${exportParams.toString()}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              导出 CSV
            </a>
          ) : null}
        </div>
      </div>

      <form method="get" className={`${card} mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4`}>
        <label className="text-[11px] text-zinc-500">
          客户名称
          <input name="account" defaultValue={filters.account} className={`${field} mt-1`} maxLength={120} />
        </label>
        <label className="text-[11px] text-zinc-500">
          合同号
          <input name="contractCode" defaultValue={filters.contractCode} className={`${field} mt-1`} maxLength={60} />
        </label>
        <label className="text-[11px] text-zinc-500">
          业务员
          <input name="sales" defaultValue={filters.sales} className={`${field} mt-1`} maxLength={60} />
        </label>
        <label className="text-[11px] text-zinc-500">
          币种
          <input name="currency" defaultValue={filters.currency} className={`${field} mt-1`} maxLength={3} placeholder="USD" />
        </label>
        <label className="text-[11px] text-zinc-500">
          出口公司
          <input name="exporter" defaultValue={filters.exporter} className={`${field} mt-1`} maxLength={120} />
        </label>
        <label className="text-[11px] text-zinc-500">
          签约日期从
          <input type="date" name="dateFrom" defaultValue={filters.dateFrom} className={`${field} mt-1`} />
        </label>
        <label className="text-[11px] text-zinc-500">
          签约日期至
          <input type="date" name="dateTo" defaultValue={filters.dateTo} className={`${field} mt-1`} />
        </label>
        <label className="text-[11px] text-zinc-500">
          合同状态
          <select name="status" defaultValue={filters.status} className={`${field} mt-1`}>
            <option value="">全部</option>
            <option value="draft">草稿</option>
            <option value="revising">修改中</option>
            <option value="pending_approval">待审批</option>
            <option value="approved_group">已审批或无需审核</option>
            <option value="rejected">审批退回</option>
            <option value="cancelled">作废</option>
          </select>
        </label>
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-4">
          <button type="submit" className={btnBlue}>
            查询
          </button>
          <a href="/crm/contracts/query" className={btnGhost}>
            重置
          </a>
        </div>
      </form>

      <section className={`${card} mt-3`}>
        <div className="min-w-0 overflow-x-auto">
            <table className="w-full min-w-[1440px] table-fixed border-collapse">
            <thead>
              <tr className="border-b border-black/[0.06]">
                <th className={`${TH} w-[130px]`}>出口公司</th>
                <th className={`${TH} w-[150px]`}>合同号</th>
                <th className={`${TH} w-[240px]`}>客户名称</th>
                <th className={`${TH} w-[110px]`}>业务员</th>
                <th className={`${TH} w-[105px]`}>签约日期</th>
                <th className={`${TH} w-[110px]`}>装运期限</th>
                <th className={`${TH} w-[110px]`}>付款方式</th>
                <th className={`${TH} w-[90px]`}>价格条款</th>
                <th className={`${TH} w-[110px]`}>合同金额</th>
                <th className={`${TH} w-[120px]`}>人民币金额</th>
                <th className={`${TH} w-[60px]`}>币种</th>
                <th className={`${TH} w-[90px]`}>状态</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.length === 0 ? (
                <tr>
                  <td colSpan={12} className="px-3 py-10">
                    <div className={emptyState}>没有符合条件的合同。</div>
                  </td>
                </tr>
              ) : null}
              {data.rows.map((row) => (
                <tr key={row.id} className="border-b border-black/[0.04] last:border-0 transition-colors hover:bg-apple-hover-tint">
                  <td className={TD} title={row.exporter ?? ""}>{row.exporter || "—"}</td>
                  <td className={`${TD} font-medium text-zinc-900`}>{row.code}</td>
                  <td className={TD} title={row.account_name ?? ""}>{row.account_name || "—"}</td>
                  <td className={TD}>{row.sales_name || "—"}</td>
                  <td className={TD}>{row.contract_date}</td>
                  <td className={TD}>{row.shipping_deadline || "—"}</td>
                  <td className={TD}>{row.payment_term || "—"}</td>
                  <td className={TD}>{row.price_term || "—"}</td>
                  <td className={`${TD} font-medium text-zinc-900`}>{money(row.total_amount)}</td>
                  <td className={TD}>{money(row.amount_cny)}</td>
                  <td className={TD}>{row.currency}</td>
                  <td className={TD}>
                    <span className={badge("muted")}>{STATUS_LABELS[row.status] ?? row.status}</span>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-black/[0.06] bg-apple-canvas/60">
                <td className={`${TD} font-semibold text-zinc-900`} colSpan={8}>合计</td>
                <td className={`${TD} font-semibold text-zinc-900`}>{money(String(data.totals.amount))}</td>
                <td className={`${TD} font-semibold text-zinc-900`}>{money(String(data.totals.cny))}</td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          </table>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-black/[0.04] pt-3">
          <span className={`${meta} tabular-nums`}>
            共 {data.total} 份 · 第 {data.page} / {data.pageCount} 页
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
