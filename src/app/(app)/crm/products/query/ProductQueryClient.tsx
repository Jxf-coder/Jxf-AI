"use client";

import Link from "next/link";

import { ImageIcon, Search } from "lucide-react";

import { Select } from "@/components/ui/select";
import {
  btnBlue,
  btnGhost,
  cardTitle,
  emptyState,
  fieldLabel,
  input,
  pageSubtitle,
  pageTitle,
  pageWrap,
} from "@/components/knowledge/tokens";

export interface ProductQueryRow {
  id: string;
  code: string;
  name: string;
  nameCn: string;
  specCn: string;
  categoryName: string;
  packaging: string;
  packUnit: string;
  refPrice: string;
  currency: string;
  hsCode: string;
  description: string;
  hasImage: boolean;
  imageVersion: string;
}

export interface ProductQueryFilters {
  name: string;
  code: string;
  spec: string;
  packaging: string;
  priceMin: string;
  priceMax: string;
  category: string;
  q: string;
}

export interface ProductQueryCategory {
  id: string;
  parentId: string | null;
  code: string;
  name: string;
}

const panel = "rounded-2xl border border-slate-200/60 bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)]";
const TH = "whitespace-nowrap px-3 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wide text-zinc-500";
const TD = "whitespace-nowrap px-3 py-2.5 text-[12px] text-zinc-700 tabular-nums";

function flattenCategories(categories: ProductQueryCategory[]): { value: string; label: string }[] {
  const byParent = new Map<string | null, ProductQueryCategory[]>();
  for (const category of categories) {
    const key = category.parentId ?? null;
    const list = byParent.get(key) ?? [];
    list.push(category);
    byParent.set(key, list);
  }
  const options: { value: string; label: string }[] = [{ value: "", label: "全部类别" }];
  const walk = (parentId: string | null, depth: number) => {
    for (const category of (byParent.get(parentId) ?? []).sort((a, b) => a.code.localeCompare(b.code))) {
      options.push({
        value: category.id,
        label: `${"　".repeat(depth)}${category.code} ${category.name}`,
      });
      walk(category.id, depth + 1);
    }
  };
  walk(null, 0);
  return options;
}

export function ProductQueryClient({
  products,
  categories,
  filters,
  total,
  page,
  pageSize,
}: {
  products: ProductQueryRow[];
  categories: ProductQueryCategory[];
  filters: ProductQueryFilters;
  total: number;
  page: number;
  pageSize: number;
}) {
  const categoryOptions = flattenCategories(categories);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const buildHref = (target: number) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) {
      if (value) params.set(key, value);
    }
    if (target > 1) params.set("page", String(target));
    const query = params.toString();
    return query ? `/crm/products/query?${query}` : "/crm/products/query";
  };

  return (
    <section className={pageWrap}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className={pageTitle}>产品查询</h1>
          <p className={pageSubtitle}>按名称、代码、规格、包装方式与参考价区间检索产品，结果只含非敏感字段。</p>
        </div>
        <Link href="/crm/products" className={btnGhost}>
          返回产品档案
        </Link>
      </div>

      <form method="get" action="/crm/products/query" className={`${panel} mt-5`}>
        <div className="grid gap-3.5 md:grid-cols-2 xl:grid-cols-4">
          <label className="block">
            <span className={fieldLabel}>产品名称 / 中文简称</span>
            <input name="name" defaultValue={filters.name} className={input} />
          </label>
          <label className="block">
            <span className={fieldLabel}>产品代码</span>
            <input name="code" defaultValue={filters.code} className={input} />
          </label>
          <label className="block">
            <span className={fieldLabel}>中文规格</span>
            <input name="spec" defaultValue={filters.spec} className={input} />
          </label>
          <label className="block">
            <span className={fieldLabel}>包装方式</span>
            <input name="packaging" defaultValue={filters.packaging} className={input} />
          </label>
          <label className="block">
            <span className={fieldLabel}>参考价下限</span>
            <input
              name="priceMin"
              type="number"
              min="0"
              step="any"
              defaultValue={filters.priceMin}
              className={input}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>参考价上限</span>
            <input
              name="priceMax"
              type="number"
              min="0"
              step="any"
              defaultValue={filters.priceMax}
              className={input}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>产品类别</span>
            <Select name="category" field defaultValue={filters.category} options={categoryOptions} />
          </label>
          <label className="block">
            <span className={fieldLabel}>模糊搜索</span>
            <input name="q" defaultValue={filters.q} className={input} placeholder="代码 / 名称 / 规格 / 货描" />
          </label>
        </div>
        <div className="mt-3.5 flex flex-wrap items-center gap-2">
          <button type="submit" className={btnBlue}>
            <Search className="h-4 w-4" />
            查询
          </button>
          <Link href="/crm/products/query" className={btnGhost}>
            重置
          </Link>
          <span className="ml-auto text-[11px] text-zinc-500">共 {total} 条</span>
        </div>
      </form>

      <div className={`${panel} mt-4`}>
        <h2 className={`${cardTitle} mb-3 text-[13px]`}>查询结果</h2>
        {products.length === 0 ? (
          <div className={emptyState}>没有匹配的产品，调整条件后再试。</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1020px] border-collapse">
              <thead>
                <tr className="border-b border-black/[0.06]">
                  <th className={TH}>产品图片</th>
                  <th className={TH}>产品代码</th>
                  <th className={TH}>产品名称</th>
                  <th className={TH}>中文规格</th>
                  <th className={TH}>类别</th>
                  <th className={TH}>包装方式</th>
                  <th className={TH}>包装单位</th>
                  <th className={TH}>参考售价</th>
                  <th className={TH}>海关代码</th>
                  <th className={TH}>货物描述</th>
                </tr>
              </thead>
              <tbody>
                {products.map((row) => (
                  <tr key={row.id} className="border-b border-black/[0.04] last:border-0 hover:bg-slate-50/60">
                    <td className="px-3 py-2">
                      {row.hasImage ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={`/api/crm/products/image/${row.id}?v=${encodeURIComponent(row.imageVersion)}`}
                          alt={row.name}
                          className="h-9 w-9 rounded-lg object-cover ring-1 ring-black/[0.06]"
                        />
                      ) : (
                        <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-zinc-400">
                          <ImageIcon className="h-4 w-4" />
                        </span>
                      )}
                    </td>
                    <td className={TD}>{row.code}</td>
                    <td className={`${TD} max-w-[200px] truncate font-medium text-zinc-900`} title={row.name}>
                      {row.name}
                      {row.nameCn ? <span className="ml-1 text-[11px] font-normal text-zinc-500">{row.nameCn}</span> : null}
                    </td>
                    <td className={`${TD} max-w-[180px] truncate`} title={row.specCn}>
                      {row.specCn || "—"}
                    </td>
                    <td className={TD}>{row.categoryName || "—"}</td>
                    <td className={TD}>{row.packaging || "—"}</td>
                    <td className={TD}>{row.packUnit || "—"}</td>
                    <td className={TD}>{row.refPrice ? `${row.refPrice} ${row.currency}` : "—"}</td>
                    <td className={TD}>{row.hsCode || "—"}</td>
                    <td className={`${TD} max-w-[240px] truncate`} title={row.description}>
                      {row.description || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {totalPages > 1 ? (
          <div className="mt-3 flex items-center justify-end gap-2 text-[12px] text-zinc-500">
            <Link
              href={buildHref(Math.max(1, page - 1))}
              className={`${btnGhost} ${page <= 1 ? "pointer-events-none opacity-40" : ""}`}
            >
              上一页
            </Link>
            <span className="tabular-nums">
              {page} / {totalPages}
            </span>
            <Link
              href={buildHref(Math.min(totalPages, page + 1))}
              className={`${btnGhost} ${page >= totalPages ? "pointer-events-none opacity-40" : ""}`}
            >
              下一页
            </Link>
          </div>
        ) : null}
      </div>
    </section>
  );
}
