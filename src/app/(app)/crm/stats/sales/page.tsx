import Link from "next/link";
import { headers } from "next/headers";

import { EmptyState } from "@/components/knowledge/EmptyState";
import { Alert } from "@/components/ui/alert";
import { emptyState, headerRow, pageSubtitle, pageTitle, pageWrap, tabActive, tabBar, tabIdle } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { DONE_CONTRACT_STATUSES, dateOnly, money, pct, single, uuidOnly } from "../shared";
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
import { SalesFilters, type SalesStatsFilters } from "./SalesFilters";

export const dynamic = "force-dynamic";

const VIEWS = [
  { key: "volume", label: "业务量统计" },
  { key: "trend", label: "月度销售走势" },
  { key: "share", label: "销售占比分析" },
];

interface VolumeRow {
  code: string | null;
  name: string | null;
  owner_name: string | null;
  currency: string;
  orders: number;
  amount: string;
  amount_cny: string;
}

interface TrendRow {
  month: string;
  orders: number;
  amount_cny: string;
}

interface ShareRow {
  label: string;
  orders: number;
  amount_cny: string;
}

export default async function SalesStatsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const view = VIEWS.some((item) => item.key === single(raw.view)) ? single(raw.view) : "volume";
  const filters: SalesStatsFilters = {
    view,
    from: dateOnly(single(raw.from)),
    to: dateOnly(single(raw.to)),
    currency: single(raw.currency).toUpperCase().slice(0, 3),
    owner: uuidOnly(single(raw.owner)),
  };

  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法查看销售统计。</div>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    if (!permissions.grants.has("trade:contract_read")) {
      return { canRead: false } as const;
    }
    const owners = await client.query<{ id: string; name: string }>(
      `select distinct u.id, u.name
         from contracts c
         join users u on u.id = c.sales_user_id
        where c.tenant_id = $1 and c.status in ${DONE_CONTRACT_STATUSES}
        order by u.name`,
      [context.tenantId],
    );

    const values: unknown[] = [context.tenantId];
    const conditions: string[] = [
      "c.tenant_id = $1",
      `c.status in ${DONE_CONTRACT_STATUSES}`,
    ];
    if (filters.from) {
      values.push(filters.from);
      conditions.push(`c.contract_date >= $${values.length}::date`);
    }
    if (filters.to) {
      values.push(filters.to);
      conditions.push(`c.contract_date <= $${values.length}::date`);
    }
    if (filters.currency) {
      values.push(filters.currency);
      conditions.push(`c.currency = $${values.length}`);
    }
    if (filters.owner) {
      values.push(filters.owner);
      conditions.push(`c.sales_user_id = $${values.length}`);
    }
    const where = conditions.join(" and ");

    if (view === "volume") {
      const rows = await client.query<VolumeRow>(
        `select a.code, a.name, u.name as owner_name, c.currency,
                count(*)::int as orders,
                coalesce(sum(c.total_amount), 0)::numeric(18,2)::text as amount,
                coalesce(sum(c.amount_cny), 0)::numeric(18,2)::text as amount_cny
           from contracts c
           left join crm_accounts a on a.id = c.account_id
           left join users u on u.id = c.sales_user_id
          where ${where}
          group by a.code, a.name, u.name, c.currency
          order by sum(c.amount_cny) desc nulls last, a.name
          limit 500`,
        values,
      );
      return {
        canRead: true,
        owners: owners.rows,
        volume: rows.rows,
        trend: [] as TrendRow[],
        share: [] as ShareRow[],
      } as const;
    }

    if (view === "trend") {
      const rows = await client.query<TrendRow>(
        `select to_char(c.contract_date, 'YYYY-MM') as month,
                count(*)::int as orders,
                coalesce(sum(c.amount_cny), 0)::numeric(18,2)::text as amount_cny
           from contracts c
          where ${where}
          group by 1
          order by 1`,
        values,
      );
      return {
        canRead: true,
        owners: owners.rows,
        volume: [] as VolumeRow[],
        trend: rows.rows,
        share: [] as ShareRow[],
      } as const;
    }

    const rows = await client.query<ShareRow>(
      `select coalesce(u.name, '未分配') as label,
              count(*)::int as orders,
              coalesce(sum(c.amount_cny), 0)::numeric(18,2)::text as amount_cny
         from contracts c
         left join users u on u.id = c.sales_user_id
        where ${where}
        group by 1
        order by sum(c.amount_cny) desc nulls last, 1
        limit 200`,
      values,
    );
    return {
      canRead: true,
      owners: owners.rows,
      volume: [] as VolumeRow[],
      trend: [] as TrendRow[],
      share: rows.rows,
    } as const;
  });

  if (!data.canRead) {
    return (
      <section className={pageWrap}>
        <Alert tone="warning">当前账号没有「查看合同」权限，无法查看销售统计。</Alert>
      </section>
    );
  }

  function viewHref(key: string): string {
    const params = new URLSearchParams({ view: key });
    for (const field of ["from", "to", "currency", "owner"] as const) {
      if (filters[field]) {
        params.set(field, filters[field]);
      }
    }
    return `/crm/stats/sales?${params.toString()}`;
  }

  const volumeRows = data.volume;
  const trendRows = data.trend;
  const shareRows = data.share;

  const volumeTotalCny = volumeRows.reduce((sum, row) => sum + Number(row.amount_cny || 0), 0);
  const maxVolume = volumeRows.reduce((max, row) => Math.max(max, Number(row.amount_cny || 0)), 0);
  const volumeOrders = volumeRows.reduce((sum, row) => sum + row.orders, 0);
  const trendTotal = trendRows.reduce((sum, row) => sum + Number(row.amount_cny || 0), 0);
  const maxTrend = trendRows.reduce((max, row) => Math.max(max, Number(row.amount_cny || 0)), 0);
  const trendOrders = trendRows.reduce((sum, row) => sum + row.orders, 0);
  const shareTotal = shareRows.reduce((sum, row) => sum + Number(row.amount_cny || 0), 0);
  const maxShare = shareRows.reduce((max, row) => Math.max(max, Number(row.amount_cny || 0)), 0);
  const shareOrders = shareRows.reduce((sum, row) => sum + row.orders, 0);

  const summaryItems =
    view === "volume"
      ? [
          { label: "统计行", value: String(volumeRows.length), hint: "客户 × 币种" },
          { label: "合同数", value: String(volumeOrders), hint: "已成交合同" },
          { label: "RMB 金额", value: money(volumeTotalCny), hint: "人民币快照" },
          { label: "单行最高", value: money(maxVolume), hint: "金额分布基准" },
        ]
      : view === "trend"
        ? [
            { label: "统计月份", value: String(trendRows.length), hint: "有成交记录" },
            { label: "合同数", value: String(trendOrders), hint: "已成交合同" },
            { label: "RMB 金额", value: money(trendTotal), hint: "人民币快照" },
            {
              label: "月均金额",
              value: money(trendRows.length > 0 ? trendTotal / trendRows.length : 0),
              hint: "按有记录月份",
            },
          ]
        : [
            { label: "业务员", value: String(shareRows.length), hint: "含未分配" },
            { label: "合同数", value: String(shareOrders), hint: "已成交合同" },
            { label: "RMB 金额", value: money(shareTotal), hint: "人民币快照" },
            { label: "单行最高", value: money(maxShare), hint: "金额分布基准" },
          ];

  return (
    <section className={pageWrap}>
      <div className={headerRow}>
        <div>
          <h1 className={pageTitle}>销售统计</h1>
          <p className={pageSubtitle}>
            口径为审批通过、出货中与已完成的合同；金额同时给出合同币种原币与人民币快照，便于跨币种比较。
          </p>
        </div>
        <span className="shrink-0 rounded-full bg-apple-canvas px-3 py-1 text-[11px] font-medium tabular-nums text-zinc-500">
          {VIEWS.find((item) => item.key === view)?.label} · RMB {money(
            view === "volume" ? volumeTotalCny : view === "trend" ? trendTotal : shareTotal,
          )}
        </span>
      </div>

      <div className={`${tabBar} mt-4`}>
        {VIEWS.map((item) => (
          <Link
            key={item.key}
            href={viewHref(item.key)}
            className={item.key === view ? tabActive : tabIdle}
          >
            {item.label}
          </Link>
        ))}
      </div>

      <div className="mt-3 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
        <SalesFilters
          key={[filters.view, filters.from, filters.to, filters.currency, filters.owner].join("|")}
          filters={filters}
          owners={data.owners}
        />

        <StatsSummary items={summaryItems} />

        <div className="mt-4 overflow-x-auto">
          {view === "volume" ? (
            volumeRows.length === 0 ? (
              <EmptyState>当前条件下没有已成交合同。</EmptyState>
            ) : (
              <table className="w-full min-w-[900px] border-collapse">
                <thead>
                  <tr className="border-b border-black/[0.06] bg-apple-canvas/60">
                    <th className={statsTh}>客户编号</th>
                    <th className={statsTh}>客户名称</th>
                    <th className={statsTh}>业务员</th>
                    <th className={statsTh}>币种</th>
                    <th className={statsThRight}>合同数</th>
                    <th className={statsThRight}>订单总金额</th>
                    <th className={statsThRight}>RMB 金额</th>
                    <th className={statsTh}>金额分布</th>
                  </tr>
                </thead>
                <tbody>
                  {volumeRows.map((row) => (
                    <tr
                      key={`${row.code ?? ""}-${row.name ?? ""}-${row.currency}`}
                      className={statsRow}
                    >
                      <td className={statsTd}>{row.code || "—"}</td>
                      <td className={statsTdStrong}>{row.name || "未关联客户"}</td>
                      <td className={statsTd}>{row.owner_name || "未分配"}</td>
                      <td className={statsTd}>{row.currency}</td>
                      <td className={`${statsTd} text-right`}>{row.orders}</td>
                      <td className={`${statsTd} text-right`}>{money(row.amount)}</td>
                      <td className={`${statsTd} text-right`}>{money(row.amount_cny)}</td>
                      <td className={statsTd}>
                        <ShareBar value={Number(row.amount_cny || 0)} max={maxVolume} />
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className={statsFootRow}>
                    <td className="px-3 py-2.5" colSpan={6}>
                      合计（人民币）
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{money(volumeTotalCny)}</td>
                    <td className="px-3 py-2.5" />
                  </tr>
                </tfoot>
              </table>
            )
          ) : null}

          {view === "trend" ? (
            trendRows.length === 0 ? (
              <EmptyState>当前条件下没有已成交合同。</EmptyState>
            ) : (
              <table className="w-full min-w-[660px] border-collapse">
                <thead>
                  <tr className="border-b border-black/[0.06] bg-apple-canvas/60">
                    <th className={statsTh}>年月</th>
                    <th className={statsThRight}>合同数</th>
                    <th className={statsThRight}>RMB 金额</th>
                    <th className={statsThRight}>占比</th>
                    <th className={statsTh}>走势</th>
                  </tr>
                </thead>
                <tbody>
                  {trendRows.map((row) => (
                    <tr key={row.month} className={statsRow}>
                      <td className={statsTdStrong}>{row.month}</td>
                      <td className={`${statsTd} text-right`}>{row.orders}</td>
                      <td className={`${statsTd} text-right`}>{money(row.amount_cny)}</td>
                      <td className={`${statsTd} text-right`}>
                        {pct(Number(row.amount_cny || 0), trendTotal)}
                      </td>
                      <td className={statsTd}>
                        <ShareBar value={Number(row.amount_cny || 0)} max={maxTrend} />
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className={statsFootRow}>
                    <td className="px-3 py-2.5">合计</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{trendOrders}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{money(trendTotal)}</td>
                    <td className="px-3 py-2.5" />
                    <td className="px-3 py-2.5" />
                  </tr>
                </tfoot>
              </table>
            )
          ) : null}

          {view === "share" ? (
            shareRows.length === 0 ? (
              <EmptyState>当前条件下没有已成交合同。</EmptyState>
            ) : (
              <table className="w-full min-w-[660px] border-collapse">
                <thead>
                  <tr className="border-b border-black/[0.06] bg-apple-canvas/60">
                    <th className={statsTh}>业务员</th>
                    <th className={statsThRight}>合同数</th>
                    <th className={statsThRight}>RMB 金额</th>
                    <th className={statsThRight}>销售占比</th>
                    <th className={statsTh}>占比条</th>
                  </tr>
                </thead>
                <tbody>
                  {shareRows.map((row) => (
                    <tr key={row.label} className={statsRow}>
                      <td className={statsTdStrong}>{row.label}</td>
                      <td className={`${statsTd} text-right`}>{row.orders}</td>
                      <td className={`${statsTd} text-right`}>{money(row.amount_cny)}</td>
                      <td className={`${statsTd} text-right`}>
                        {pct(Number(row.amount_cny || 0), shareTotal)}
                      </td>
                      <td className={statsTd}>
                        <ShareBar value={Number(row.amount_cny || 0)} max={maxShare} />
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className={statsFootRow}>
                    <td className="px-3 py-2.5">合计</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{shareOrders}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{money(shareTotal)}</td>
                    <td className="px-3 py-2.5 text-right">100%</td>
                    <td className="px-3 py-2.5" />
                  </tr>
                </tfoot>
              </table>
            )
          ) : null}
        </div>
      </div>
    </section>
  );
}
