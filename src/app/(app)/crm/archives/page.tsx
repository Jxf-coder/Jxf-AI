import { headers } from "next/headers";

import { emptyState, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { buildCrmDictionaryOptions } from "@/lib/crm/dictionary";
import {
  loadHistoricalProductInterests,
  loadProductCategoryNames,
  mergeProductInterestOptions,
  productInterestMatchSql,
} from "@/lib/crm/product-interest";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import {
  ArchivesClient,
  type ArchiveFilters,
  type ArchiveRow,
  type ContinentGroup,
  type CountryNode,
} from "./ArchivesClient";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

/** 大洲归类：按客户区域字典的 ISO alpha-2 后缀划分，顺序即左侧展示顺序 */
const CONTINENTS: { key: string; label: string; codes: string }[] = [
  {
    key: "asia",
    label: "亚洲",
    codes:
      "af am az bh bd bt bn kh cn cy ge hk in id ir iq il jp jo kz kp kr kw kg la lb mo my mv mn mm np om pk ps ph qa sa sg lk sy tw tj th tl tr tm ae uz vn ye",
  },
  {
    key: "europe",
    label: "欧洲",
    codes:
      "al ad at by be ba bg hr cz dk ee fi fr de gr hu is ie it lv li lt lu mt md mc me nl mk no pl pt ro ru sm rs sk si es se ch ua gb va xk",
  },
  {
    key: "north-america",
    label: "北美洲",
    codes: "ag bs bb bz ca cr cu dm do sv gd gt ht hn jm mx ni pa kn lc vc tt us",
  },
  {
    key: "south-america",
    label: "南美洲",
    codes: "ar bo br cl co ec gy py pe sr uy ve",
  },
  {
    key: "africa",
    label: "非洲",
    codes:
      "ao bj bw bf bi cv cm cf td km cg cd ci dj eg gq er sz et ga gm gh gn gw ke ls lr ly mg mw ml mr mu ma mz na ne ng rw st sn sc sl so za ss sd tz tg tn ug zm zw",
  },
  {
    key: "oceania",
    label: "大洋洲",
    codes: "au fj ki mh fm nr nz pw pg ws sb to tv vu",
  },
];

const CONTINENT_BY_ISO = new Map<string, { key: string; label: string }>();
for (const continent of CONTINENTS) {
  for (const code of continent.codes.split(/\s+/)) {
    CONTINENT_BY_ISO.set(code.toUpperCase(), { key: continent.key, label: continent.label });
  }
}

interface DictionaryQueryRow {
  dict_type: string;
  code: string;
  label: string;
}

interface CountryEntry {
  code: string;
  label: string;
  continentKey: string;
  continentLabel: string;
}

interface ArchiveQueryRow {
  id: string;
  code: string;
  name: string;
  company_name: string | null;
  region: string | null;
  country: string | null;
  grade: string | null;
  source: string | null;
  contact_status: string;
  owner_name: string | null;
  created_at: Date;
}

/** 搜索参数可能是数组，统一取第一个并去掉首尾空白 */
function single(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

/** 关键字走 ILIKE，转义通配符，避免用户输入 % 把整表捞出来 */
function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

/**
 * 把「客户区域」字典行整理成可反查的国家索引。
 * 该字典实际维护的是国家清单（code 形如 rg_<ISO2>），区域列存的就是它。
 */
function buildCountryIndex(rows: DictionaryQueryRow[]) {
  const byCode = new Map<string, CountryEntry>();
  const byLabel = new Map<string, CountryEntry>();
  for (const row of rows) {
    if (row.dict_type !== "customer_region") {
      continue;
    }
    const iso = row.code.toLowerCase().startsWith("rg_") ? row.code.slice(3).toUpperCase() : "";
    const continent = CONTINENT_BY_ISO.get(iso);
    const entry: CountryEntry = {
      code: row.code,
      label: row.label,
      continentKey: continent?.key ?? "other",
      continentLabel: continent?.label ?? "其他",
    };
    byCode.set(entry.code, entry);
    byLabel.set(entry.label, entry);
  }
  return { byCode, byLabel };
}

/** 未收录进字典、也不像国家名的脏值（邮箱、随手备注等）不进入左侧树 */
function resolveCountry(
  value: string,
  index: { byCode: Map<string, CountryEntry>; byLabel: Map<string, CountryEntry> },
): CountryEntry | null {
  const key = value.trim();
  if (!key) {
    return null;
  }
  return index.byCode.get(key) ?? index.byLabel.get(key) ?? null;
}

/**
 * 客户档案管理列表：建档与维护视角，覆盖全部非归档客户。
 * 检索、高级查询与列显示设置仍由「客户查询」承担。
 */
export default async function CrmArchivesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const filters: ArchiveFilters = {
    q: single(raw.q),
    country: single(raw.country),
    continent: single(raw.continent),
    customerType: single(raw.customerType),
    grade: single(raw.grade),
    source: single(raw.source),
    product: single(raw.product),
    industry: single(raw.industry),
    owner: single(raw.owner),
  };
  const page = Math.max(1, Number.parseInt(single(raw.page), 10) || 1);
  const offset = (page - 1) * PAGE_SIZE;
  // 工作台「新增客户」入口带 ?new=1 进入时自动打开新增客户弹窗
  const autoCreate = single(raw.new) === "1";

  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法查看客户。</div>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    if (!permissions.grants.has("crm:read")) {
      return { canRead: false as const };
    }

    const dictionaryRows = await client.query<DictionaryQueryRow>(
      `select dict_type, code, label
         from trade_dictionaries
        where tenant_id = $1 and enabled
        order by dict_type, sort, code`,
      [context.tenantId],
    );
    const labelByKey = new Map(
      dictionaryRows.rows.map((row) => [`${row.dict_type}:${row.code}`, row.label]),
    );
    const countryIndex = buildCountryIndex(dictionaryRows.rows);

    const conditions: string[] = ["a.archived_at is null"];
    const values: unknown[] = [];

    /** 字典筛选：编码和显示名称都比对，兼容历史直接存中文的客户档案 */
    const eqDict = (column: string, dictType: string, value: string | null) => {
      if (!value) {
        return;
      }
      const label = labelByKey.get(`${dictType}:${value}`) ?? "";
      values.push(value);
      const codeParam = `$${values.length}`;
      if (label && label !== value) {
        values.push(label);
        conditions.push(`(a.${column} = ${codeParam} or lower(a.${column}) = lower($${values.length}))`);
        return;
      }
      conditions.push(`a.${column} = ${codeParam}`);
    };

    if (filters.q) {
      values.push(likePattern(filters.q));
      const key = `$${values.length}`;
      conditions.push(
        `(a.name ilike ${key}
          or coalesce(a.company_name, '') ilike ${key}
          or a.code ilike ${key}
          or coalesce(a.email, '') ilike ${key})`,
      );
    }

    // 国家维度直接落在区域的库列上：字典里只维护国家清单
    const selectedCountry = filters.country ? resolveCountry(filters.country, countryIndex) : null;
    if (selectedCountry) {
      values.push(selectedCountry.code);
      const codeParam = `$${values.length}`;
      values.push(selectedCountry.label);
      conditions.push(`(a.region = ${codeParam} or lower(a.region) = lower($${values.length}))`);
    }

    const selectedContinent = CONTINENTS.find((item) => item.key === filters.continent);
    if (selectedContinent) {
      const groupCountries = Array.from(countryIndex.byCode.values()).filter(
        (entry) => entry.continentKey === selectedContinent.key,
      );
      if (groupCountries.length > 0) {
        values.push(groupCountries.map((entry) => entry.code));
        const codeParam = `$${values.length}`;
        values.push(groupCountries.map((entry) => entry.label));
        const labelParam = `$${values.length}`;
        conditions.push(`(a.region = any(${codeParam}::text[]) or a.region = any(${labelParam}::text[]))`);
      }
    }

    eqDict("customer_type", "customer_type", filters.customerType);
    eqDict("grade", "customer_grade", filters.grade);
    eqDict("source", "customer_source", filters.source);
    if (filters.product) {
      values.push(filters.product);
      // 与客户列表保持一致：多值文本拆分后精确匹配
      conditions.push(productInterestMatchSql("a.interested_products", `$${values.length}`));
    }
    // 行业暂存于 extra->>'industry'，当前无数据源，取值存在后下拉自动出现
    if (filters.industry) {
      values.push(filters.industry);
      conditions.push(`coalesce(a.extra->>'industry', '') = $${values.length}`);
    }
    if (filters.owner) {
      values.push(filters.owner);
      conditions.push(`a.owner_user_id = $${values.length}`);
    }

    const whereSql = `where ${conditions.join(" and ")}`;

    // 同一个事务连接上不能并发执行查询（pg@9 会直接报错），这里按顺序串行读取
    const rows = await client.query<ArchiveQueryRow>(
      `select a.id, a.code, a.name, a.company_name, a.region, a.country,
              a.grade, a.source, a.contact_status,
              u.name as owner_name, a.created_at
         from crm_accounts a
         left join users u on u.id = a.owner_user_id
         ${whereSql}
        order by a.updated_at desc
        limit $${values.length + 1} offset $${values.length + 2}`,
      [...values, PAGE_SIZE, offset],
    );
    const total = await client.query<{ total: number }>(
      `select count(*)::int as total
         from crm_accounts a
         ${whereSql}`,
      values,
    );
    // 国家分布统计不受筛选影响，保持左侧树稳定
    const regionRows = await client.query<{ region_value: string; total: number }>(
      `select coalesce(btrim(a.region), '') as region_value, count(*)::int as total
         from crm_accounts a
        where a.archived_at is null
        group by 1`,
    );
    const owners = await client.query<{ id: string; name: string | null }>(
      `select distinct u.id, u.name
         from crm_accounts a
         join users u on u.id = a.owner_user_id
        where a.tenant_id = $1
          and a.owner_user_id is not null
        order by u.name
        limit 500`,
      [context.tenantId],
    );
    // 感兴趣产品候选：产品类别设置里的类别名 + 存量历史值
    const productCategoryNames = await loadProductCategoryNames(client, context.tenantId);
    const historicalProductInterests = await loadHistoricalProductInterests(client);
    const productOptions = mergeProductInterestOptions(
      productCategoryNames,
      historicalProductInterests,
    );
    const industryOptions = await client.query<{ name: string }>(
      `select distinct btrim(coalesce(extra->>'industry', '')) as name
         from crm_accounts
        where coalesce(btrim(extra->>'industry'), '') <> ''
        order by name
        limit 200`,
    );

    return {
      canRead: true as const,
      canWrite: permissions.grants.has("crm:write"),
      rows: rows.rows,
      total: total.rows[0]?.total ?? 0,
      regionRows: regionRows.rows,
      owners: owners.rows.map((row) => ({ id: row.id, name: row.name ?? "未命名成员" })),
      productOptions,
      industryOptions: industryOptions.rows.map((row) => row.name),
      dictionaryRows: dictionaryRows.rows,
      countryIndex,
    };
  });

  if (!data.canRead) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有「查看客户」权限。</div>
      </section>
    );
  }

  const accounts: ArchiveRow[] = data.rows.map((row) => ({
    id: row.id,
    code: row.code,
    name: row.name,
    companyName: row.company_name ?? "",
    region: row.region ?? "",
    country: row.country ?? "",
    grade: row.grade ?? "",
    source: row.source ?? "",
    contactStatus: row.contact_status,
    ownerName: row.owner_name ?? "未分配",
    createdAt: row.created_at.toISOString(),
  }));

  // 按大洲归组：空值与非国家脏数据（如邮箱）直接跳过，不进入左侧树
  const groupMap = new Map<string, { key: string; label: string; countryMap: Map<string, CountryNode> }>();
  for (const row of data.regionRows) {
    const entry = resolveCountry(row.region_value, data.countryIndex);
    if (!entry) {
      continue;
    }
    const group =
      groupMap.get(entry.continentKey) ??
      { key: entry.continentKey, label: entry.continentLabel, countryMap: new Map<string, CountryNode>() };
    const country = group.countryMap.get(entry.code) ?? {
      code: entry.code,
      label: entry.label,
      count: 0,
    };
    country.count += row.total;
    group.countryMap.set(entry.code, country);
    groupMap.set(entry.continentKey, group);
  }

  const continentOrder = new Map(CONTINENTS.map((item, index) => [item.key, index]));
  const continents: ContinentGroup[] = Array.from(groupMap.values())
    .map((group) => {
      const countries = Array.from(group.countryMap.values()).sort(
        (a, b) => b.count - a.count || a.label.localeCompare(b.label, "zh-CN"),
      );
      return {
        key: group.key,
        label: group.label,
        count: countries.reduce((sum, item) => sum + item.count, 0),
        countries,
      };
    })
    .sort((a, b) => {
      const ai = continentOrder.get(a.key) ?? Number.MAX_SAFE_INTEGER;
      const bi = continentOrder.get(b.key) ?? Number.MAX_SAFE_INTEGER;
      return ai - bi || a.label.localeCompare(b.label, "zh-CN");
    });

  return (
    <ArchivesClient
      accounts={accounts}
      continents={continents}
      owners={data.owners}
      productOptions={data.productOptions}
      industryOptions={data.industryOptions}
      filters={filters}
      total={data.total}
      page={page}
      pageSize={PAGE_SIZE}
      canWrite={data.canWrite}
      autoCreate={autoCreate}
      dictOptions={buildCrmDictionaryOptions(data.dictionaryRows)}
    />
  );
}
