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
  AccountsClient,
  type AccountRow,
  type AssignCandidate,
  type ClaimRequestView,
  type LastOwnerOption,
} from "./AccountsClient";
import {
  ACCOUNT_VIEW_PAGE_KEY,
  advancedField,
  parseAccountViews,
  parseAdvancedParam,
  type AccountFilters,
  type AdvancedCondition,
  type AdvancedFieldKey,
} from "./query";

export type PoolView = "mine" | "pool" | "key";

const PAGE_SIZE = 50;

interface DictionaryQueryRow {
  dict_type: string;
  code: string;
  label: string;
}

interface AccountQueryRow {
  id: string;
  code: string;
  name: string;
  company_name: string | null;
  country: string | null;
  region: string | null;
  source: string | null;
  grade: string | null;
  email: string | null;
  interested_products: string | null;
  contact_status: string;
  pool_status: string;
  icp_score: number | null;
  owner_user_id: string | null;
  protection_until: Date | null;
  released_reason: string | null;
  owner_name: string | null;
  last_owner_id: string | null;
  last_owner_name: string | null;
  updated_at: Date;
  created_at: Date;
}

const VIEW_FILTER: Record<PoolView, string> = {
  mine: "a.pool_status = 'private'",
  pool: "a.pool_status = 'public'",
  key: "a.pool_status in ('key_pending', 'key')",
};

/** 搜索参数可能是数组，统一取第一个并去掉首尾空白 */
function single(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

/** 关键字走 ILIKE，转义通配符，避免用户输入 % 把整表捞出来 */
function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

/**
 * 客户列表服务端装配：客户查询（私海）与公共客户领用（公共池/重点池）共用。
 * 视图由路由决定，筛选、搜索与分页由 URL 参数决定。
 */
export default async function AccountsPage({
  view,
  searchParams,
}: {
  view: PoolView;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;

  const filters: AccountFilters = {
    q: single(raw.q),
    code: single(raw.code),
    name: single(raw.name),
    region: single(raw.region),
    customerType: single(raw.customerType),
    grade: single(raw.grade),
    source: single(raw.source),
    product: single(raw.product),
    owner: single(raw.owner),
    createdFrom: single(raw.createdFrom),
    createdTo: single(raw.createdTo),
    lastOwner: single(raw.lastOwner),
    releaseReason: single(raw.releaseReason),
    adv: single(raw.adv),
  };
  const page = Math.max(1, Number.parseInt(single(raw.page), 10) || 1);
  const offset = (page - 1) * PAGE_SIZE;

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
    const canAssign =
      (context.accessLevel === "L1" || context.accessLevel === "L2") &&
      permissions.grants.has("crm:assign");

    // 选项编码与客户档案里可能存的旧中文值都要能命中，先把字典读出来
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
    const codeByLabel = new Map(
      dictionaryRows.rows.map((row) => [`${row.dict_type}:${row.label}`, row.code]),
    );

    // 筛选条件与视图条件统一拼进 WHERE，值全部走参数，避免注入
    const conditions: string[] = ["a.archived_at is null", VIEW_FILTER[view]];
    const values: unknown[] = [];
    const where = (condition: (values: unknown[]) => string) => conditions.push(condition(values));

    /** 字典筛选：编码和显示名称都比对，兼容历史直接存中文的客户档案 */
    const eqDict = (column: string, dictType: string, value: string) => {
      if (!value) {
        return;
      }
      const label = labelByKey.get(`${dictType}:${value}`) ?? "";
      where((bucket) => {
        bucket.push(value);
        const codeParam = `$${bucket.length}`;
        if (label && label !== value) {
          bucket.push(label);
          return `(a.${column} = ${codeParam} or lower(a.${column}) = lower($${bucket.length}))`;
        }
        return `a.${column} = ${codeParam}`;
      });
    };

    eqDict("region", "customer_region", filters.region);
    eqDict("customer_type", "customer_type", filters.customerType);
    eqDict("grade", "customer_grade", filters.grade);
    eqDict("source", "customer_source", filters.source);
    eqDict("released_reason", "pool_release_reason", filters.releaseReason);
    // 客户查询页的基础检索：代码、名称、业务员与建档时间段
    if (filters.code) {
      where((bucket) => {
        bucket.push(likePattern(filters.code));
        return `a.code ilike $${bucket.length}`;
      });
    }
    if (filters.name) {
      where((bucket) => {
        bucket.push(likePattern(filters.name));
        return `(a.name ilike $${bucket.length} or coalesce(a.company_name, '') ilike $${bucket.length})`;
      });
    }
    if (filters.owner) {
      where((bucket) => {
        bucket.push(filters.owner);
        return `a.owner_user_id = $${bucket.length}`;
      });
    }
    if (filters.createdFrom) {
      where((bucket) => {
        bucket.push(filters.createdFrom);
        return `a.created_at >= $${bucket.length}::date`;
      });
    }
    if (filters.createdTo) {
      where((bucket) => {
        bucket.push(filters.createdTo);
        return `a.created_at < ($${bucket.length}::date + interval '1 day')`;
      });
    }
    if (filters.product) {
      where((bucket) => {
        bucket.push(filters.product);
        // 多值文本按分隔符拆分后精确匹配，避免 "玩具" 命中 "玩具配件"
        return productInterestMatchSql("a.interested_products", `$${bucket.length}`);
      });
    }
    if (filters.lastOwner) {
      where((bucket) => {
        bucket.push(filters.lastOwner);
        return `last_release.from_user_id = $${bucket.length}`;
      });
    }
    if (filters.q) {
      where((bucket) => {
        bucket.push(likePattern(filters.q));
        const key = `$${bucket.length}`;
        return `(a.name ilike ${key}
                 or coalesce(a.company_name, '') ilike ${key}
                 or a.code ilike ${key}
                 or coalesce(a.email, '') ilike ${key}
                 or coalesce(a.country, '') ilike ${key}
                 or coalesce(a.region, '') ilike ${key}
                 or coalesce(a.grade, '') ilike ${key}
                 or coalesce(a.customer_type, '') ilike ${key}
                 or coalesce(a.source, '') ilike ${key}
                 or coalesce(a.released_reason, '') ilike ${key}
                 or exists (
                   select 1
                     from trade_dictionaries td
                    where td.tenant_id = a.tenant_id
                      and td.label ilike ${key}
                      and td.code in (
                        a.region, a.country, a.grade, a.source, a.customer_type, a.released_reason
                      )
                 ))`;
      });
    }

    // 高级组合查询：字段白名单 + 全参数化，条件按先后顺序做左结合
    const advancedColumns: Record<AdvancedFieldKey, string> = {
      name: "a.name",
      code: "a.code",
      email: "coalesce(a.email, '')",
      country: "coalesce(a.country, '')",
      region: "coalesce(a.region, '')",
      source: "coalesce(a.source, '')",
      customerType: "coalesce(a.customer_type, '')",
      grade: "coalesce(a.grade, '')",
      status: "coalesce(a.contact_status, '')",
      product: "coalesce(a.interested_products, '')",
      owner: "coalesce(u.name, '')",
      createdAt: "a.created_at",
    };
    const advancedDictTypes: Partial<Record<AdvancedFieldKey, string>> = {
      region: "customer_region",
      source: "customer_source",
      customerType: "customer_type",
      grade: "customer_grade",
    };
    const prefixPattern = (value: string) => `${value.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;

    const advancedConditionSql = (condition: AdvancedCondition, bucket: unknown[]): string => {
      const info = advancedField(condition.field);
      const column = advancedColumns[condition.field];
      if (info.kind === "date") {
        if (condition.operator === "empty") {
          return `${column} is null`;
        }
        if (condition.operator === "notEmpty") {
          return `${column} is not null`;
        }
        if (condition.operator === "onOrAfter") {
          bucket.push(condition.value);
          return `${column} >= $${bucket.length}::date`;
        }
        if (condition.operator === "onOrBefore") {
          bucket.push(condition.value);
          return `${column} < ($${bucket.length}::date + interval '1 day')`;
        }
        bucket.push(condition.value);
        return `${column}::date = $${bucket.length}::date`;
      }

      if (condition.operator === "empty") {
        return `coalesce(btrim(${column}), '') = ''`;
      }
      if (condition.operator === "notEmpty") {
        return `coalesce(btrim(${column}), '') <> ''`;
      }

      const dictType = advancedDictTypes[condition.field];
      const mappedCode = dictType ? codeByLabel.get(`${dictType}:${condition.value}`) : undefined;

      if (condition.operator === "contains") {
        bucket.push(likePattern(condition.value));
        const valueParam = `$${bucket.length}`;
        if (mappedCode && mappedCode !== condition.value) {
          bucket.push(likePattern(mappedCode));
          return `(${column} ilike ${valueParam} or ${column} ilike $${bucket.length})`;
        }
        return `${column} ilike ${valueParam}`;
      }
      if (condition.operator === "startsWith") {
        bucket.push(prefixPattern(condition.value));
        const valueParam = `$${bucket.length}`;
        if (mappedCode && mappedCode !== condition.value) {
          bucket.push(prefixPattern(mappedCode));
          return `(${column} ilike ${valueParam} or ${column} ilike $${bucket.length})`;
        }
        return `${column} ilike ${valueParam}`;
      }
      if (condition.operator === "notEquals") {
        bucket.push(condition.value);
        return `coalesce(lower(${column}::text), '') <> lower($${bucket.length})`;
      }

      bucket.push(condition.value);
      const valueParam = `$${bucket.length}`;
      if (mappedCode && mappedCode !== condition.value) {
        bucket.push(mappedCode);
        return `(${column} = $${bucket.length} or lower(${column}::text) = lower(${valueParam}))`;
      }
      return `lower(${column}::text) = lower(${valueParam})`;
    };

    if (filters.adv) {
      const advancedConditions = parseAdvancedParam(filters.adv);
      if (advancedConditions.length > 0) {
        where((bucket) => {
          let sql = "";
          advancedConditions.forEach((condition, index) => {
            const piece = advancedConditionSql(condition, bucket);
            sql =
              index === 0
                ? `(${piece})`
                : `(${sql} ${condition.logic === "or" ? "or" : "and"} (${piece}))`;
          });
          return sql;
        });
      }
    }

    const from = `from crm_accounts a
      left join users u on u.id = a.owner_user_id
      left join lateral (
        select ca.from_user_id
          from crm_assignments ca
         where ca.tenant_id = a.tenant_id
           and ca.account_id = a.id
           and ca.action = 'release'
         order by ca.created_at desc
         limit 1
      ) last_release on true
      left join users lu on lu.id = last_release.from_user_id`;
    const whereSql = `where ${conditions.join(" and ")}`;

    // 同一个事务连接上不能并发执行查询（pg@9 会直接报错），这里按顺序串行读取
    const rows = await client.query<AccountQueryRow>(
      `select a.id, a.code, a.name, a.company_name, a.country, a.region,
              a.source, a.grade, a.email, a.interested_products,
              a.contact_status, a.pool_status, a.icp_score,
              a.owner_user_id, a.protection_until, a.released_reason,
              u.name as owner_name,
              last_release.from_user_id as last_owner_id,
              lu.name as last_owner_name,
              a.updated_at, a.created_at
         ${from}
         ${whereSql}
        order by a.updated_at desc
        limit $${values.length + 1} offset $${values.length + 2}`,
      [...values, PAGE_SIZE, offset],
    );
    const total = await client.query<{ total: number }>(
      `select count(*)::int as total ${from} ${whereSql}`,
      values,
    );
    const quota = await client.query<{ held: number; cap: number | null }>(
      "select app.crm_held_count($1) as held, app.crm_effective_holder_cap($1) as cap",
      [context.userId],
    );
    const members = canAssign
      ? await client.query<{ id: string; name: string; department_name: string }>(
          `select distinct u.id, u.name, d.name as department_name
             from users u
             join memberships m
               on m.user_id = u.id
              and m.status = 'active'
              and m.tenant_id = $1
             join departments d on d.id = m.department_id
            where u.status = 'active'
            order by u.name`,
          [context.tenantId],
        )
      : { rows: [] as { id: string; name: string; department_name: string }[] };
    const claimRequests = await client.query<{
      id: string;
      account_id: string;
      requester_user_id: string;
      requester_name: string | null;
      requester_level: string | null;
      created_at: Date;
    }>(
      `select r.id, r.account_id, r.requester_user_id,
              u.name as requester_name,
              app.effective_access_level(r.requester_user_id) as requester_level,
              r.created_at
         from crm_claim_requests r
         join crm_accounts a on a.id = r.account_id
         left join users u on u.id = r.requester_user_id
        where r.tenant_id = $1
          and r.status = 'pending'
          and a.pool_status = 'public'
          and a.archived_at is null
        order by r.created_at`,
      [context.tenantId],
    );
    // 感兴趣产品候选：产品类别设置里的类别名（类别树顺序）+ 存量客户的历史文本值
    const productCategoryNames = await loadProductCategoryNames(client, context.tenantId);
    const historicalProductInterests = await loadHistoricalProductInterests(client);
    const productOptions = mergeProductInterestOptions(
      productCategoryNames,
      historicalProductInterests,
    );
    const lastOwners = await client.query<{ id: string; name: string | null }>(
      `select distinct u.id, u.name
         from crm_assignments ca
         join users u on u.id = ca.from_user_id
        where ca.action = 'release'
        order by u.name
        limit 200`,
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
    const viewPrefs = await client.query<{ prefs: unknown }>(
      `select prefs from user_ui_prefs
        where tenant_id = $1 and user_id = $2 and page_key = $3`,
      [context.tenantId, context.userId, ACCOUNT_VIEW_PAGE_KEY],
    );

    return {
      canRead: true as const,
      canWrite: permissions.grants.has("crm:write"),
      canClaim: permissions.grants.has("crm:claim"),
      canAssign,
      rows: rows.rows,
      total: total.rows[0]?.total ?? 0,
      held: quota.rows[0]?.held ?? 0,
      cap: quota.rows[0]?.cap ?? null,
      members: members.rows,
      claimRequests: claimRequests.rows,
      dictionaryRows: dictionaryRows.rows,
      productOptions,
      lastOwners: lastOwners.rows.map((row) => ({ id: row.id, name: row.name ?? "未命名成员" })),
      owners: owners.rows.map((row) => ({ id: row.id, name: row.name ?? "未命名成员" })),
      savedViews: parseAccountViews(viewPrefs.rows[0]?.prefs ?? null),
    };
  });

  if (!data.canRead) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有「查看客户」权限。</div>
      </section>
    );
  }

  const accounts: AccountRow[] = data.rows.map((row) => ({
    id: row.id,
    code: row.code,
    name: row.name,
    companyName: row.company_name ?? "",
    country: row.country ?? "",
    region: row.region ?? "",
    source: row.source ?? "",
    grade: row.grade ?? "",
    email: row.email ?? "",
    interestedProducts: row.interested_products ?? "",
    contactStatus: row.contact_status,
    poolStatus: row.pool_status,
    icpScore: row.icp_score,
    ownerId: row.owner_user_id,
    ownerName: row.owner_name ?? "未分配",
    lastOwnerId: row.last_owner_id,
    lastOwnerName: row.last_owner_name ?? "",
    releasedReason: row.released_reason ?? "",
    protectionUntil: row.protection_until ? row.protection_until.toISOString() : null,
    updatedAt: row.updated_at.toISOString(),
    createdAt: row.created_at.toISOString(),
  }));

  const members: AssignCandidate[] = data.members.map((member) => ({
    id: member.id,
    name: member.name,
    departmentName: member.department_name,
  }));

  const lastOwners: LastOwnerOption[] = data.lastOwners;

  const claimRequests: ClaimRequestView[] = data.claimRequests.map((request) => ({
    id: request.id,
    accountId: request.account_id,
    requesterUserId: request.requester_user_id,
    requesterName: request.requester_name?.trim() || "未命名成员",
    requesterLevel: request.requester_level ?? "L3",
    createdAt: request.created_at.toISOString(),
  }));

  return (
    <AccountsClient
      accounts={accounts}
      view={view}
      filters={filters}
      total={data.total}
      page={page}
      pageSize={PAGE_SIZE}
      productOptions={data.productOptions}
      lastOwners={lastOwners}
      owners={data.owners}
      canWrite={data.canWrite}
      canClaim={data.canClaim}
      canAssign={data.canAssign}
      myUserId={context.userId}
      myLevel={context.accessLevel}
      isManager={context.accessLevel === "L1" || context.accessLevel === "L2"}
      held={data.held}
      cap={data.cap}
      members={members}
      claimRequests={claimRequests}
      dictOptions={buildCrmDictionaryOptions(data.dictionaryRows)}
      savedViews={data.savedViews}
    />
  );
}
