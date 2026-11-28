/**
 * 客户档案「感兴趣产品」口径。
 *
 * 候选来自「产品类别设置」的类别名（不是产品档案里的 SKU），
 * 存量客户里保存的文本值继续兼容展示与筛选；筛选按分隔符拆分后精确匹配，
 * 避免 "玩具" 命中 "玩具配件" 这类子串误伤。
 */
import type { PoolClient } from "pg";

interface CategoryRow {
  id: string;
  parent_id: string | null;
  code: string;
  name: string;
  sort: number;
}

/** 与筛选 SQL 共用的分隔符：中英文逗号、顿号、分号、斜杠 */
export const PRODUCT_INTEREST_SEPARATOR = /[,，、;；/]+/;

/** 把存量的 "涂料,油墨" 文本拆成单个产品名（去空、去重、保序） */
export function splitProductInterests(value: string | null | undefined): string[] {
  if (!value) {
    return [];
  }
  const seen = new Set<string>();
  const list: string[] = [];
  for (const token of value.split(PRODUCT_INTEREST_SEPARATOR)) {
    const name = token.trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      list.push(name);
    }
  }
  return list;
}

/** 类别树按「父在前、子在后」拍平为名称列表；同名类别只保留一次 */
export function flattenCategoryNames(rows: CategoryRow[]): string[] {
  const byParent = new Map<string, CategoryRow[]>();
  for (const row of rows) {
    const key = row.parent_id ?? "";
    const bucket = byParent.get(key);
    if (bucket) {
      bucket.push(row);
    } else {
      byParent.set(key, [row]);
    }
  }
  const compare = (a: CategoryRow, b: CategoryRow) => a.sort - b.sort || a.code.localeCompare(b.code);
  for (const bucket of byParent.values()) {
    bucket.sort(compare);
  }

  const names: string[] = [];
  const seen = new Set<string>();
  const visited = new Set<string>();
  const walk = (parentId: string) => {
    for (const row of byParent.get(parentId) ?? []) {
      visited.add(row.id);
      const name = row.name.trim();
      if (name && !seen.has(name)) {
        seen.add(name);
        names.push(name);
      }
      walk(row.id);
    }
  };
  walk("");

  // 父级缺失的孤立节点也展示，避免数据异常时下拉少项
  for (const row of rows) {
    if (visited.has(row.id)) {
      continue;
    }
    const name = row.name.trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

/** 当前账号可见的产品类别名称（按类别树顺序） */
export async function loadProductCategoryNames(
  client: PoolClient,
  tenantId: string,
): Promise<string[]> {
  const { rows } = await client.query<CategoryRow>(
    `select id, parent_id, code, name, sort
       from product_categories
      where tenant_id = $1
      order by sort, code`,
    [tenantId],
  );
  return flattenCategoryNames(rows);
}

/** 存量客户里出现过的产品名（按分隔符拆成单值），用于兼容历史文本 */
export async function loadHistoricalProductInterests(client: PoolClient): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>(
    `select distinct btrim(token) as name
       from crm_accounts a,
            unnest(string_to_array(regexp_replace(coalesce(a.interested_products, ''),
                                                  '[,，、;；/]+', ',', 'g'), ',')) as token
      where btrim(token) <> ''
      order by name
      limit 200`,
  );
  return rows.map((row) => row.name);
}

/** 类别优先、历史值补尾；类别顺序即类别树顺序 */
export function mergeProductInterestOptions(
  categoryNames: string[],
  historical: string[],
): string[] {
  const known = new Set(categoryNames);
  const legacy = historical
    .filter((name) => name && !known.has(name))
    .sort((a, b) => a.localeCompare(b, "zh-CN"));
  return [...categoryNames, ...legacy];
}

/**
 * 生成「感兴趣产品精确命中」的 SQL 片段：
 * 把文本列按分隔符拆成 token，任意一个 token 与占位符完全相等即命中。
 */
export function productInterestMatchSql(columnSql: string, placeholder: string): string {
  return `exists (
    select 1
      from unnest(string_to_array(regexp_replace(coalesce(${columnSql}, ''), '[,，、;；/]+', ',', 'g'), ',')) as token
     where btrim(token) = ${placeholder}
  )`;
}
