import Link from "next/link";
import { headers } from "next/headers";

import { EmptyState } from "@/components/knowledge/EmptyState";
import { emptyState, headerRow, pageSubtitle, pageTitle, pageWrap, tabActive, tabBar, tabIdle } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { buildCrmDictionaryOptions } from "@/lib/crm/dictionary";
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
import { CustomersFilters, type CustomerStatsFilters } from "./CustomersFilters";

export const dynamic = "force-dynamic";

interface Dimension {
  key: string;
  label: string;
  /** 分组表达式；product 维度单独处理 */
  expr?: string;
  dictType?: string;
}

const DIMENSIONS: Dimension[] = [
  { key: "owner", label: "按业务员", expr: "coalesce(f.owner_name, '未分配')" },
  { key: "region", label: "按地区", expr: "coalesce(nullif(btrim(f.region), ''), '未填写')", dictType: "customer_region" },
  { key: "grade", label: "按客户等级", expr: "coalesce(nullif(btrim(f.grade), ''), '未分级')", dictType: "customer_grade" },
  { key: "customerType", label: "按客户类型", expr: "coalesce(nullif(btrim(f.customer_type), ''), '未填写')", dictType: "customer_type" },
  { key: "enterpriseType", label: "按企业类型", expr: "coalesce(nullif(btrim(f.enterprise_type), ''), '未填写')" },
  { key: "product", label: "按关注产品", expr: undefined },
  { key: "source", label: "按客户来源", expr: "coalesce(nullif(btrim(f.source), ''), '未填写')", dictType: "customer_source" },
];

interface AggRow {
  label: string;
  accounts: number;
  won: number;
  amount_cny: string;
  avg_days: string | null;
}

export default async function CustomerStatsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const dimKey = DIMENSIONS.some((item) => item.key === single(raw.dim))
    ? single(raw.dim)
    : "owner";
  const dimension = DIMENSIONS.find((item) => item.key === dimKey) ?? DIMENSIONS[0];
  const filters: CustomerStatsFilters = {
    dim: dimKey,
    from: dateOnly(single(raw.from)),
    to: dateOnly(single(raw.to)),
    owner: uuidOnly(single(raw.owner)),
    customerType: single(raw.customerType),
    region: single(raw.region),
    source: single(raw.source),
  };

  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法查看客户统计。</div>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    if (!permissions.grants.has("crm:read")) {
      return { canRead: false } as const;
    }

    const dictionaries = await client.query<{ dict_type: string; code: string; label: string }>(
      `select dict_type, code, label
         from trade_dictionaries
        where tenant_id = $1 and enabled
        order by dict_type, sort, code`,
      [context.tenantId],
    );
    const owners = await client.query<{ id: string; name: string }>(
      `select distinct u.id, u.name
         from crm_accounts a
         join users u on u.id = a.owner_user_id
        where a.tenant_id = $1 and a.archived_at is null
        order by u.name`,
      [context.tenantId],
    );

    const values: unknown[] = [context.tenantId];
    const conditions: string[] = ["a.tenant_id = $1", "a.archived_at is null"];
    if (filters.from) {
      values.push(filters.from);
      conditions.push(`a.created_at >= $${values.length}::date`);
    }
    if (filters.to) {
      values.push(filters.to);
      conditions.push(`a.created_at < ($${values.length}::date + interval '1 day')`);
    }
    if (filters.owner) {
      values.push(filters.owner);
      conditions.push(`a.owner_user_id = $${values.length}`);
    }
    if (filters.customerType) {
      values.push(filters.customerType);
      conditions.push(`coalesce(a.customer_type, '') = $${values.length}`);
    }
    if (filters.region) {
      values.push(filters.region);
      conditions.push(`coalesce(a.region, '') = $${values.length}`);
    }
    if (filters.source) {
      values.push(filters.source);
      conditions.push(`coalesce(a.source, '') = $${values.length}`);
    }
    const where = conditions.join(" and ");

    const baseCte = `
      with deals as (
        select c.account_id, sum(c.amount_cny) as amount_cny, min(c.contract_date) as first_contract_date
          from contracts c
         where c.tenant_id = $1 and c.status in ${DONE_CONTRACT_STATUSES}
         group by c.account_id
      ), filtered as (
        select a.id, a.created_at, a.source, a.region, a.grade, a.customer_type,
               a.enterprise_type, a.interested_products,
               u.name as owner_name, d.amount_cny, d.first_contract_date
          from crm_accounts a
          left join users u on u.id = a.owner_user_id
          left join deals d on d.account_id = a.id
         where ${where}
      )`;

    const rows =
      dimension.key === "product"
        ? await client.query<AggRow>(
            `${baseCte}, labels as (
               select nullif(btrim(p), '') as label, f.id, f.created_at,
                      f.amount_cny, f.first_contract_date
                 from filtered f
                 cross join lateral unnest(
                   string_to_array(regexp_replace(coalesce(f.interested_products, ''), '[,，、;；/]+', ',', 'g'), ',')
                 ) as p
             )
             select label,
                    count(*)::int as accounts,
                    count(first_contract_date)::int as won,
                    coalesce(sum(amount_cny), 0)::numeric(18,2)::text as amount_cny,
                    avg(
                      case when first_contract_date is not null
                           then greatest(0, first_contract_date - created_at::date) end
                    )::numeric(10,1)::text as avg_days
               from labels
              where label is not null
              group by 1
              order by 3 desc, 4 desc nulls last, 1
              limit 100`,
            values,
          )
        : await client.query<AggRow>(
            `${baseCte}
             select ${dimension.expr} as label,
                    count(*)::int as accounts,
                    count(f.first_contract_date)::int as won,
                    coalesce(sum(f.amount_cny), 0)::numeric(18,2)::text as amount_cny,
                    avg(
                      case when f.first_contract_date is not null
                           then greatest(0, f.first_contract_date - f.created_at::date) end
                    )::numeric(10,1)::text as avg_days
               from filtered f
              group by 1
              order by 3 desc, 4 desc nulls last, 1
              limit 100`,
            values,
          );

    return {
      canRead: true,
      rows: rows.rows,
      owners: owners.rows,
      dictRows: dictionaries.rows,
    } as const;
  });

  if (!data.canRead) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有「查看客户与联系人」权限。</div>
      </section>
    );
  }

  const dictOptions = buildCrmDictionaryOptions(data.dictRows);
  const labelByCode = new Map(
    data.dictRows.map((row) => [`${row.dict_type}:${row.code}`, row.label]),
  );

  // 客户档案里可能同时存在字典编码（如 ct_jxs）和旧的中文名称（如 经销商），
  // 映射成显示名后会重复，这里按显示名合并，避免重复 key 与重复统计。
  const merged = new Map<
    string,
    { label: string; accounts: number; won: number; amount: number; avgSum: number; avgWeight: number }
  >();
  for (const row of data.rows) {
    const label =
      (dimension.dictType && labelByCode.get(`${dimension.dictType}:${row.label}`)) || row.label;
    const item =
      merged.get(label) ??
      { label, accounts: 0, won: 0, amount: 0, avgSum: 0, avgWeight: 0 };
    item.accounts += row.accounts;
    item.won += row.won;
    item.amount += Number(row.amount_cny || 0);
    const avg = row.avg_days === null ? null : Number(row.avg_days);
    if (avg !== null && Number.isFinite(avg) && row.won > 0) {
      item.avgSum += avg * row.won;
      item.avgWeight += row.won;
    }
    merged.set(label, item);
  }

  const rows = [...merged.values()]
    .sort((a, b) => b.won - a.won || b.amount - a.amount || a.label.localeCompare(b.label, "zh-CN"))
    .map((item) => ({
      label: item.label,
      accounts: item.accounts,
      won: item.won,
      amountCny: item.amount,
      avgDays: item.avgWeight > 0 ? (item.avgSum / item.avgWeight).toFixed(1) : "—",
    }));

  const totalAccounts = rows.reduce((sum, row) => sum + row.accounts, 0);
  const totalWon = rows.reduce((sum, row) => sum + row.won, 0);
  const totalAmount = rows.reduce((sum, row) => sum + Number(row.amountCny || 0), 0);
  const maxAmount = rows.reduce((max, row) => Math.max(max, Number(row.amountCny || 0)), 0);

  function tabHref(key: string): string {
    const params = new URLSearchParams({ dim: key });
    for (const field of ["from", "to", "owner", "customerType", "region", "source"] as const) {
      if (filters[field]) {
        params.set(field, filters[field]);
      }
    }
    return `/crm/stats/customers?${params.toString()}`;
  }

  return (
    <section className={pageWrap}>
      <div className={headerRow}>
        <div>
          <h1 className={pageTitle}>客户统计</h1>
          <p className={pageSubtitle}>
            按客户维度统计客户数、成交客户数与成交金额（合同人民币快照）。行业与询盘关键词暂未单独采集，分别用企业类型与客户来源替代。
          </p>
        </div>
        <span className="shrink-0 rounded-full bg-apple-canvas px-3 py-1 text-[11px] font-medium tabular-nums text-zinc-500">
          {rows.length} 个分组 · {totalAccounts} 个客户
        </span>
      </div>

      <div className={`${tabBar} mt-4`}>
        {DIMENSIONS.map((item) => (
          <Link
            key={item.key}
            href={tabHref(item.key)}
            className={item.key === dimension.key ? tabActive : tabIdle}
          >
            {item.label}
          </Link>
        ))}
      </div>

      <div className="mt-3 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
        <CustomersFilters
          key={[
            filters.dim,
            filters.from,
            filters.to,
            filters.owner,
            filters.customerType,
            filters.region,
            filters.source,
          ].join("|")}
          filters={filters}
          owners={data.owners}
          options={{
            customerType: dictOptions.customerType,
            region: dictOptions.region,
            source: dictOptions.source,
          }}
        />

        <StatsSummary
          items={[
            { label: "分组", value: String(rows.length), hint: dimension.label },
            { label: "客户数", value: String(totalAccounts), hint: "当前筛选范围" },
            {
              label: "成交客户数",
              value: String(totalWon),
              hint: `转化率 ${pct(totalWon, totalAccounts)}`,
            },
            { label: "成交金额（RMB）", value: money(totalAmount), hint: "合同人民币快照" },
          ]}
        />

        <div className="mt-4 overflow-x-auto">
          {rows.length === 0 ? (
            <EmptyState>当前条件下没有客户数据。</EmptyState>
          ) : (
            <table className="w-full min-w-[860px] border-collapse">
              <thead>
                <tr className="border-b border-black/[0.06] bg-apple-canvas/60">
                  <th className={statsTh}>{dimension.label.replace("按", "")}</th>
                  <th className={statsThRight}>客户数</th>
                  <th className={statsThRight}>成交客户数</th>
                  <th className={statsThRight}>成交金额（RMB）</th>
                  <th className={statsThRight}>转化率</th>
                  <th className={statsThRight}>平均成交天数</th>
                  <th className={statsTh}>金额分布</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.label} className={statsRow}>
                    <td className={statsTdStrong}>{row.label}</td>
                    <td className={`${statsTd} text-right`}>{row.accounts}</td>
                    <td className={`${statsTd} text-right`}>{row.won}</td>
                    <td className={`${statsTd} text-right`}>{money(row.amountCny)}</td>
                    <td className={`${statsTd} text-right`}>{pct(row.won, row.accounts)}</td>
                    <td className={`${statsTd} text-right`}>{row.avgDays}</td>
                    <td className={statsTd}>
                      <ShareBar value={Number(row.amountCny || 0)} max={maxAmount} />
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className={statsFootRow}>
                  <td className="px-3 py-2.5">合计</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{totalAccounts}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{totalWon}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{money(totalAmount)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">
                    {pct(totalWon, totalAccounts)}
                  </td>
                  <td className="px-3 py-2.5" />
                  <td className="px-3 py-2.5" />
                </tr>
              </tfoot>
            </table>
          )}
        </div>
        {dimension.key === "product" ? (
          <p className="mt-2 text-[11px] text-zinc-500">
            按关注产品统计时，一个客户会出现在多个产品下，合计行不是去重客户数。
          </p>
        ) : null}
      </div>
    </section>
  );
}
