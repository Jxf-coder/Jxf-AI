"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";

import { Eye, Filter, ImageIcon, Search, SlidersHorizontal, X } from "lucide-react";

import { ColumnSettingsModal } from "../../accounts/ColumnSettingsModal";
import { Select } from "@/components/ui/select";
import { fitColumnWidths, useColumnResize, useColumnViewport } from "@/components/ui/use-column-resize";
import {
  PRODUCT_QUERY_COLUMNS,
  PRODUCT_QUERY_COLUMN_DEFINITIONS,
  useProductQueryColumnSettings,
  type ProductQueryColumnKey,
} from "../columns";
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
import { tableStickyTd, tableStickyTh } from "@/components/knowledge/tokens";

export interface ProductQueryRow {
  id: string;
  code: string;
  name: string;
  nameCn: string;
  specCn: string;
  categoryName: string;
  unit: string;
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
  hsCode: string;
  packUnit: string;
  unit: string;
  status: string;
}

export interface ProductQueryCategory {
  id: string;
  parentId: string | null;
  code: string;
  name: string;
}

const panel = "min-w-0 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5";
const TH =
  "whitespace-nowrap px-3 py-2.5 text-left text-[10.5px] font-semibold uppercase tracking-[0.08em] text-zinc-400";
const TD = "whitespace-nowrap px-3 py-2.5 text-[12px] text-zinc-700 tabular-nums";
/** 右侧固定操作列：与行悬停同底色，发丝内阴影分隔 */
const STICKY_HEAD = `${TH} ${tableStickyTh}`;
const STICKY_CELL =
  `${tableStickyTd} px-3 py-2`;
/** 右侧操作列固定宽度，不参与列设置 */
const ACTION_COL_WIDTH = 104;

/** 明细列最低宽度：列设置确认与首屏铺满时使用 */
const productQueryMinWidth = (key: string) =>
  PRODUCT_QUERY_COLUMN_DEFINITIONS.find((item) => item.key === key)?.minWidth ?? 64;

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
  const [advanced, setAdvanced] = useState(
    Boolean(filters.hsCode || filters.packUnit || filters.unit || filters.status),
  );
  const [preview, setPreview] = useState<ProductQueryRow | null>(null);

  const columnState = useProductQueryColumnSettings();
  const tableViewport = useColumnViewport<HTMLDivElement>();
  const availableWidth = Math.max(0, tableViewport.width - ACTION_COL_WIDTH);

  // 首屏与容器变化时按容器宽度铺满可见列，放不下才出现横向滚动条
  useEffect(() => {
    if (!columnState.ready || availableWidth <= 0) {
      return;
    }
    columnState.setSettings((current) =>
      fitColumnWidths(current, availableWidth, productQueryMinWidth),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columnState.ready, availableWidth]);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const shownColumns = columnState.settings
    .filter((item) => item.visible)
    .map((item) => ({
      ...item,
      label: PRODUCT_QUERY_COLUMNS.find((column) => column.key === item.key)?.label ?? item.key,
    }));
  const tableMinWidth =
    shownColumns.reduce((total, item) => total + item.width, 0) + ACTION_COL_WIDTH;
  const startResize = useColumnResize(
    columnState.settings,
    columnState.setSettings,
    columnState.clampWidth,
  );

  /** 预览抽屉打开期间锁定页面滚动，Esc 关闭 */
  useEffect(() => {
    if (!preview) {
      return;
    }
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setPreview(null);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [preview]);

  const buildHref = (target: number) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) {
      if (value) params.set(key, value);
    }
    if (target > 1) params.set("page", String(target));
    const query = params.toString();
    return query ? `/crm/products/query?${query}` : "/crm/products/query";
  };

  function renderCell(row: ProductQueryRow, key: ProductQueryColumnKey): ReactNode {
    switch (key) {
      case "image":
        return row.hasImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={`/api/crm/products/image/${row.id}?v=${encodeURIComponent(row.imageVersion)}`}
            alt={row.name}
            className="h-9 w-9 rounded-lg object-cover ring-1 ring-black/[0.06]"
          />
        ) : (
          <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-apple-canvas text-zinc-400">
            <ImageIcon className="h-4 w-4" />
          </span>
        );
      case "code":
        return <span className="block truncate tabular-nums">{row.code}</span>;
      case "name":
        return (
          <span className="block truncate font-medium text-zinc-900" title={row.name}>
            {row.name}
            {row.nameCn ? (
              <span className="ml-1 text-[11px] font-normal text-zinc-500">{row.nameCn}</span>
            ) : null}
          </span>
        );
      case "specCn":
        return (
          <span className="block truncate" title={row.specCn}>
            {row.specCn || "—"}
          </span>
        );
      case "categoryName":
        return <span className="block truncate">{row.categoryName || "—"}</span>;
      case "packaging":
        return <span className="block truncate">{row.packaging || "—"}</span>;
      case "packUnit":
        return <span className="block truncate">{row.packUnit || "—"}</span>;
      case "refPrice":
        return (
          <span className="block truncate tabular-nums">
            {row.refPrice ? `${row.refPrice} ${row.currency}` : "—"}
          </span>
        );
      case "hsCode":
        return <span className="block truncate">{row.hsCode || "—"}</span>;
      case "description":
        return (
          <span className="block truncate" title={row.description}>
            {row.description || "—"}
          </span>
        );
      default:
        return null;
    }
  }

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
        {/* 第一排：常用检索条件，宽屏 6 列 */}
        <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 xl:grid-cols-6">
          <label className="block min-w-0">
            <span className={fieldLabel}>产品名称 / 中文简称</span>
            <input name="name" defaultValue={filters.name} className={input} />
          </label>
          <label className="block min-w-0">
            <span className={fieldLabel}>产品代码</span>
            <input name="code" defaultValue={filters.code} className={input} />
          </label>
          <label className="block min-w-0">
            <span className={fieldLabel}>中文规格</span>
            <input name="spec" defaultValue={filters.spec} className={input} />
          </label>
          <label className="block min-w-0">
            <span className={fieldLabel}>包装方式</span>
            <input name="packaging" defaultValue={filters.packaging} className={input} />
          </label>
          <label className="block min-w-0">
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
          <label className="block min-w-0">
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
        </div>

        {/* 第二排：模糊搜索与产品类别保持与上方同宽，操作按钮靠右 */}
        <div className="mt-3.5 grid grid-cols-2 items-end gap-3.5 sm:grid-cols-3 xl:grid-cols-6">
          <label className="block min-w-0">
            <span className={fieldLabel}>模糊搜索</span>
            <input name="q" defaultValue={filters.q} className={input} placeholder="代码 / 名称 / 规格 / 货描" />
          </label>
          <label className="block min-w-0">
            <span className={fieldLabel}>产品类别</span>
            <Select name="category" field defaultValue={filters.category} options={categoryOptions} />
          </label>
          <div className="col-span-2 flex flex-wrap items-center justify-end gap-2 sm:col-span-3 xl:col-span-4">
            <button type="submit" className={btnBlue}>
              <Search className="h-4 w-4" />
              查询
            </button>
            <button
              type="button"
              className={btnGhost}
              aria-expanded={advanced}
              onClick={() => setAdvanced((value) => !value)}
            >
              <Filter className="h-4 w-4" />
              {advanced ? "收起高级" : "高级查询"}
            </button>
            <Link href="/crm/products/query" className={btnGhost}>
              重置
            </Link>
            <button type="button" className={btnGhost} onClick={() => setColumnsOpen(true)}>
              <SlidersHorizontal className="h-4 w-4" />
              列显示设置
            </button>
          </div>
        </div>

        {/* 高级查询展开：同样按 6 列栅格排布，保持与基础筛选列宽一致 */}
        {advanced ? (
          <div className="mt-3.5 grid grid-cols-2 gap-3.5 border-t border-black/[0.05] pt-3.5 sm:grid-cols-3 xl:grid-cols-6">
            <label className="block min-w-0">
              <span className={fieldLabel}>海关代码</span>
              <input name="hsCode" defaultValue={filters.hsCode} className={input} />
            </label>
            <label className="block min-w-0">
              <span className={fieldLabel}>包装单位</span>
              <input name="packUnit" defaultValue={filters.packUnit} className={input} />
            </label>
            <label className="block min-w-0">
              <span className={fieldLabel}>计价单位</span>
              <input name="unit" defaultValue={filters.unit} className={input} />
            </label>
            <label className="block min-w-0">
              <span className={fieldLabel}>产品状态</span>
              <Select
                name="status"
                field
                defaultValue={filters.status}
                options={[
                  { value: "", label: "全部状态" },
                  { value: "active", label: "启用" },
                  { value: "inactive", label: "停用" },
                ]}
              />
            </label>
          </div>
        ) : null}
      </form>

      <div className={`${panel} mt-4`}>
        <h2 className={`${cardTitle} mb-3 flex items-baseline gap-2 text-[13px]`}>
          查询结果
          <span className="text-[11px] font-normal tabular-nums text-zinc-400">{total} 条</span>
        </h2>
        {!columnState.ready ? (
          <div className="animate-pulse" role="status" aria-label="正在读取列配置">
            <div className="grid grid-cols-6 items-center gap-4 border-b border-black/[0.05] pb-3 pt-1">
              {Array.from({ length: 6 }).map((_, index) => (
                <span key={index} className="h-2.5 rounded-full bg-black/[0.06]" />
              ))}
            </div>
            <div className="divide-y divide-black/[0.04]">
              {Array.from({ length: 8 }).map((_, row) => (
                <div key={row} className="grid grid-cols-6 items-center gap-4 py-3.5">
                  {Array.from({ length: 6 }).map((_, col) => (
                    <span key={col} className="h-3 rounded-full bg-black/[0.05]" />
                  ))}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div ref={tableViewport.ref} className="min-w-0 overflow-x-auto">
            <table className="w-full table-fixed border-collapse" style={{ minWidth: tableMinWidth }}>
              <colgroup>
                {shownColumns.map((column) => (
                  <col key={column.key} style={{ width: column.width }} />
                ))}
                <col style={{ width: ACTION_COL_WIDTH }} />
              </colgroup>
              <thead>
                <tr className="border-b border-black/[0.06]">
                  {shownColumns.map((column) => (
                    <th key={column.key} className={`${TH} relative`}>
                      <span className="block truncate">{column.label}</span>
                      <span
                        role="separator"
                        aria-label={`调整${column.label}列宽`}
                        onMouseDown={(event) => startResize(column.key, event)}
                        className="group absolute right-0 top-1/2 z-10 flex h-5 w-2 -translate-y-1/2 translate-x-1/2 cursor-col-resize items-center justify-center"
                      >
                        <span className="h-2.5 w-px bg-black/10 transition-colors group-hover:bg-apple-blue" />
                      </span>
                    </th>
                  ))}
                  <th className={STICKY_HEAD}>操作</th>
                </tr>
              </thead>
              <tbody>
                {products.length === 0 ? (
                  <tr>
                    <td colSpan={shownColumns.length + 1} className="px-3 py-10">
                      <div className={emptyState}>没有匹配的产品，调整条件后再试。</div>
                    </td>
                  </tr>
                ) : null}
                {products.map((row) => (
                  <tr
                    key={row.id}
                    className="group border-b border-black/[0.04] last:border-0 transition-colors hover:bg-apple-hover-tint"
                  >
                    {shownColumns.map((column) => (
                      <td key={column.key} className={TD}>
                        {renderCell(row, column.key)}
                      </td>
                    ))}
                    <td className={STICKY_CELL}>
                      <button
                        type="button"
                        onClick={() => setPreview(row)}
                        className="inline-flex h-7 items-center gap-1 rounded-lg bg-apple-canvas px-2 text-[11px] text-zinc-700 transition-colors hover:bg-apple-hover-tint"
                      >
                        <Eye className="h-3 w-3" />
                        预览
                      </button>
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

      <ColumnSettingsModal
        open={columnsOpen}
        columns={columnState.settings}
        definitions={PRODUCT_QUERY_COLUMN_DEFINITIONS}
        onClose={() => setColumnsOpen(false)}
        onConfirm={(next) => {
          columnState.setSettings(fitColumnWidths(next, availableWidth, productQueryMinWidth));
          setColumnsOpen(false);
        }}
      />

      {preview ? (
        <div className="fixed inset-0 z-[80]">
          <button
            type="button"
            aria-label="关闭预览"
            onClick={() => setPreview(null)}
            className="absolute inset-0 animate-[fade-in_0.18s_ease] bg-zinc-900/25 backdrop-blur-[2px] motion-reduce:animate-none"
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label={`产品预览：${preview.name}`}
            className="absolute right-0 top-0 flex h-full w-full max-w-[480px] animate-sheet-in flex-col bg-white shadow-2xl motion-reduce:animate-none sm:rounded-l-2xl"
          >
            <div className="flex items-start justify-between gap-3 border-b border-black/[0.05] px-5 py-4">
              <div>
                <h3 className="text-[15px] font-semibold tracking-tight text-zinc-900">{preview.name}</h3>
                <p className="mt-1 text-[11px] text-zinc-500">
                  {preview.code} · {preview.categoryName || "未分类"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreview(null)}
                className="rounded-lg p-1 text-zinc-400 transition-colors hover:bg-apple-canvas"
                aria-label="关闭"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-4">
              {preview.hasImage ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={`/api/crm/products/image/${preview.id}?v=${encodeURIComponent(preview.imageVersion)}`}
                  alt={preview.name}
                  className="h-56 w-full rounded-2xl object-cover ring-1 ring-black/[0.06]"
                />
              ) : (
                <div className="flex h-40 w-full items-center justify-center rounded-2xl bg-apple-canvas text-zinc-300">
                  <ImageIcon className="h-8 w-8" />
                </div>
              )}
              <div className="mt-4 grid grid-cols-2 gap-3">
                {[
                  { label: "产品名称", value: preview.name },
                  { label: "中文简称", value: preview.nameCn },
                  { label: "中文规格", value: preview.specCn },
                  { label: "计价单位", value: preview.unit },
                  { label: "包装方式", value: preview.packaging },
                  { label: "包装单位", value: preview.packUnit },
                  { label: "参考售价", value: preview.refPrice ? `${preview.refPrice} ${preview.currency}` : "" },
                  { label: "海关代码", value: preview.hsCode },
                ].map((field) => (
                  <div key={field.label} className="min-w-0">
                    <p className="text-[11px] text-zinc-500">{field.label}</p>
                    <p className="mt-0.5 truncate text-[13px] text-zinc-900" title={field.value}>
                      {field.value || "—"}
                    </p>
                  </div>
                ))}
              </div>
              <div className="mt-4">
                <p className={fieldLabel}>货物描述</p>
                <p className="whitespace-pre-wrap break-words rounded-xl bg-apple-canvas px-3.5 py-3 text-[12px] leading-relaxed text-zinc-700">
                  {preview.description || "—"}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-black/[0.05] px-5 py-3.5">
              <button type="button" className={btnGhost} onClick={() => setPreview(null)}>
                关闭
              </button>
            </div>
          </aside>
        </div>
      ) : null}
    </section>
  );
}
