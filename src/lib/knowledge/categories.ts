/**
 * 知识库目录第二层：产品类别索引。
 *
 * 产品类别来自 CRM「产品类别设置」（product_categories），RLS 为「租户内可读」，
 * 因此这里只做一次按 sort/code 的串行读取，不额外拼租户条件。
 * 路径用于目录树与详情展示：父在前、同级按 sort/code，子级用「父 / 子」表达。
 */

import type { PoolClient } from "pg";

export interface CategoryEntry {
  id: string;
  name: string;
  /** 完整路径，例如「涂料 / 汽车漆」 */
  path: string;
  parentId: string | null;
  /** 所属一级类别 id（自身是一级类别时为自身） */
  rootId: string;
}

export interface CategoryIndex {
  /** 按树顺序排列（父在前，同级按 sort、code） */
  ordered: CategoryEntry[];
  byId: Map<string, CategoryEntry>;
  /** 一级（顶级）类别，按树顺序 */
  roots: CategoryEntry[];
}

interface CategoryRow {
  id: string;
  parent_id: string | null;
  code: string;
  name: string;
  sort: number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isCategoryId(value: string | undefined | null): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export async function loadCategoryIndex(client: PoolClient): Promise<CategoryIndex> {
  const { rows } = await client.query<CategoryRow>(
    `select id, parent_id, code, name, sort
       from product_categories
      order by sort, code`,
  );
  if (rows.length === 0) {
    return { ordered: [], byId: new Map(), roots: [] };
  }

  const childrenOf = new Map<string | null, CategoryRow[]>();
  const byIdRaw = new Map<string, CategoryRow>();
  for (const row of rows) {
    byIdRaw.set(row.id, row);
  }
  for (const row of rows) {
    // 父级不存在时按根节点处理，避免孤儿节点在树里丢失
    const parent = row.parent_id && byIdRaw.has(row.parent_id) ? row.parent_id : null;
    const list = childrenOf.get(parent) ?? [];
    list.push(row);
    childrenOf.set(parent, list);
  }

  const ordered: CategoryEntry[] = [];
  const byId = new Map<string, CategoryEntry>();
  const roots: CategoryEntry[] = [];

  function walk(parentId: string | null, prefix: string[], rootId: string | null) {
    for (const row of childrenOf.get(parentId) ?? []) {
      const pathParts = [...prefix, row.name];
      const currentRoot = rootId ?? row.id;
      const entry: CategoryEntry = {
        id: row.id,
        name: row.name,
        path: pathParts.join(" / "),
        parentId,
        rootId: currentRoot,
      };
      ordered.push(entry);
      byId.set(row.id, entry);
      if (rootId === null) {
        roots.push(entry);
      }
      walk(row.id, pathParts, currentRoot);
    }
  }

  walk(null, [], null);
  return { ordered, byId, roots };
}
