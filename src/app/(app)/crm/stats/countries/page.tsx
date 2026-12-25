import { headers } from "next/headers";

import { emptyState, headerRow, pageSubtitle, pageTitle, pageWrap } from "@/components/knowledge/tokens";
import { EmptyState } from "@/components/knowledge/EmptyState";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { DONE_CONTRACT_STATUSES, money, pct, single } from "../shared";
import {
  ShareBar,
  StatsSummary,
  statsFootRow,
  statsRow,
  statsTd,
  statsTdStrong,
  statsTh,
  statsThRight,
} from "../ui";
import { CountriesFilters } from "./CountriesFilters";

export const dynamic = "force-dynamic";

interface CountryRow {
  country: string;
  cnt_month: number;
  cnt_year: number;
  cnt_all: number;
  amount_month: string;
  amount_year: string;
  amount_all: string;
}

export default async function CountryStatsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const now = new Date();
  const year = /^\d{4}$/.test(single(raw.year)) ? single(raw.year) : String(now.getFullYear());
  const monthNumber = Number.parseInt(single(raw.month), 10);
  const month =
    monthNumber >= 1 && monthNumber <= 12 ? String(monthNumber).padStart(2, "0") : String(now.getMonth() + 1).padStart(2, "0");

  const monthStart = `${year}-${month}-01`;
  const yearStart = `${year}-01-01`;

  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法查看出口国家统计。</div>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    if (!permissions.grants.has("trade:contract_read")) {
      return { canRead: false } as const;
    }
    const countries = await client.query<CountryRow>(
      `select coalesce(nullif(btrim(d.label), ''), nullif(btrim(a.country), ''), '未填写') as country,
              count(*) filter (
                where c.contract_date >= $2::date and c.contract_date < ($2::date + interval '1 month')
              )::int as cnt_month,
              count(*) filter (
                where c.contract_date >= $3::date and c.contract_date < ($3::date + interval '1 year')
              )::int as cnt_year,
              count(*)::int as cnt_all,
              coalesce(sum(c.amount_cny) filter (
                where c.contract_date >= $2::date and c.contract_date < ($2::date + interval '1 month')
              ), 0)::numeric(18,2)::text as amount_month,
              coalesce(sum(c.amount_cny) filter (
                where c.contract_date >= $3::date and c.contract_date < ($3::date + interval '1 year')
              ), 0)::numeric(18,2)::text as amount_year,
              coalesce(sum(c.amount_cny), 0)::numeric(18,2)::text as amount_all
         from contracts c
         left join crm_accounts a on a.id = c.account_id
         left join trade_dictionaries d
           on d.tenant_id = c.tenant_id
          and d.dict_type = 'customer_region'
          and d.code = btrim(coalesce(a.country, ''))
        where c.tenant_id = $1
          and c.status in ${DONE_CONTRACT_STATUSES}
          and c.contract_date < ($3::date + interval '1 year')
        group by 1
        order by sum(c.amount_cny) desc nulls last, 1
        limit 300`,
      [context.tenantId, monthStart, yearStart],
    );
    return { canRead: true, rows: countries.rows } as const;
  });

  if (!data.canRead) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有「查看合同」权限，无法查看出口国家统计。</div>
      </section>
    );
  }

  const totalAmount = data.rows.reduce((sum, row) => sum + Number(row.amount_all || 0), 0);
  const totalMonthAmount = data.rows.reduce((sum, row) => sum + Number(row.amount_month || 0), 0);
  const totalCountAll = data.rows.reduce((sum, row) => sum + row.cnt_all, 0);
  const maxAmount = data.rows.reduce((max, row) => Math.max(max, Number(row.amount_all || 0)), 0);

  return (
    <section className={pageWrap}>
      <div className={headerRow}>
        <div>
          <h1 className={pageTitle}>出口国家情况</h1>
          <p className={pageSubtitle}>
            以客户档案的国家字段归集已成交合同；数量为合同数，金额为合同人民币快照，不是 FOB 美元口径。
          </p>
        </div>
        <span className="shrink-0 rounded-full bg-apple-canvas px-3 py-1 text-[11px] font-medium tabular-nums text-zinc-500">
          {year} 年 {month} 月 · {data.rows.length} 个国家 / 地区
        </span>
      </div>

      <div className="mt-3 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
        <CountriesFilters key={`${year}-${month}`} year={year} month={month} />

        <StatsSummary
          items={[
            { label: "覆盖国家 / 地区", value: String(data.rows.length), hint: "有成交记录" },
            { label: "累计合同数", value: String(totalCountAll), hint: "审批通过及之后" },
            { label: "当月金额（RMB）", value: money(totalMonthAmount), hint: `${year}-${month}` },
            { label: "累计金额（RMB）", value: money(totalAmount), hint: "截至所选年度末" },
          ]}
        />

        <div className="mt-4 overflow-x-auto">
          {data.rows.length === 0 ? (
            <EmptyState>当前年度没有已成交合同。</EmptyState>
          ) : (
            <table className="w-full min-w-[1040px] border-collapse">
              <thead>
                <tr className="border-b border-black/[0.06] bg-apple-canvas/60">
                  <th className={statsTh}>国家 / 地区</th>
                  <th className={statsThRight}>当月数量</th>
                  <th className={statsThRight}>当年数量</th>
                  <th className={statsThRight}>累计数量</th>
                  <th className={statsThRight}>当月金额</th>
                  <th className={statsThRight}>当年金额</th>
                  <th className={statsThRight}>累计金额</th>
                  <th className={statsThRight}>金额占比</th>
                  <th className={statsTh}>分布</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => (
                  <tr key={row.country} className={statsRow}>
                    <td className={statsTdStrong}>{row.country}</td>
                    <td className={`${statsTd} text-right`}>{row.cnt_month}</td>
                    <td className={`${statsTd} text-right`}>{row.cnt_year}</td>
                    <td className={`${statsTd} text-right`}>{row.cnt_all}</td>
                    <td className={`${statsTd} text-right`}>{money(row.amount_month)}</td>
                    <td className={`${statsTd} text-right`}>{money(row.amount_year)}</td>
                    <td className={`${statsTd} text-right`}>{money(row.amount_all)}</td>
                    <td className={`${statsTd} text-right`}>
                      {pct(Number(row.amount_all || 0), totalAmount)}
                    </td>
                    <td className={statsTd}>
                      <ShareBar value={Number(row.amount_all || 0)} max={maxAmount} />
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className={statsFootRow}>
                  <td className="px-3 py-2.5">合计</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">
                    {data.rows.reduce((sum, row) => sum + row.cnt_month, 0)}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">
                    {data.rows.reduce((sum, row) => sum + row.cnt_year, 0)}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{totalCountAll}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{money(totalMonthAmount)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">
                    {money(data.rows.reduce((sum, row) => sum + Number(row.amount_year || 0), 0))}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{money(totalAmount)}</td>
                  <td className="px-3 py-2.5 text-right">100%</td>
                  <td className="px-3 py-2.5" />
                </tr>
              </tfoot>
            </table>
          )}
        </div>
      </div>
    </section>
  );
}
