"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Download, Eye, Search, SlidersHorizontal } from "lucide-react";

import { Select } from "@/components/ui/select";
import { fitColumnWidths, useColumnResize, useColumnViewport } from "@/components/ui/use-column-resize";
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

import { ColumnSettingsModal } from "../../accounts/ColumnSettingsModal";
import {
  QUOTE_QUERY_COLUMNS,
  QUOTE_QUERY_COLUMN_DEFINITIONS,
  useQuoteQueryColumnSettings,
  type QuoteQueryColumnKey,
} from "../columns";

export interface QuoteQueryFilters {
  q: string;
  status: string;
  account: string;
  product: string;
  dateFrom: string;
  dateTo: string;
}

export interface QuoteQueryRow {
  id: string;
  quoteId: string;
  quoteCode: string;
  quoteDate: string;
  accountName: string;
  productCode: string;
  customerSku: string;
  hsCode: string;
  nameCn: string;
  specCn: string;
  model: string;
  material: string;
  unit: string;
  unitPrice: string;
  qty: string;
  amount: string;
  currency: string;
  remark: string;
}

const STATUS_OPTIONS = [
  { value: "", label: "全部状态" },
  { value: "draft", label: "草稿" },
  { value: "sent", label: "已发送" },
  { value: "accepted", label: "客户已确认" },
  { value: "rejected", label: "客户拒绝" },
  { value: "expired", label: "已过期" },
  { value: "converted", label: "已转合同" },
  { value: "archived", label: "已作废" },
];

const panel = "min-w-0 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5";
const TH =
  "whitespace-nowrap px-3 py-2.5 text-left text-[10.5px] font-semibold uppercase tracking-[0.08em] text-zinc-400";
const TD = "truncate px-3 py-2.5 text-[12px] text-zinc-700 tabular-nums";
/** 右侧固定操作列：与行悬停同底色，发丝内阴影分隔 */
const STICKY_HEAD = `${TH} ${tableStickyTh} text-right`;
const STICKY_CELL =
  `${tableStickyTd} px-3 py-2`;
const ACTION_COL_WIDTH = 76;

/** 报价明细列最低宽度：列设置确认与首屏铺满时使用 */
const quoteQueryMinWidth = (key: string) =>
  QUOTE_QUERY_COLUMN_DEFINITIONS.find((item) => item.key === key)?.minWidth ?? 64;

export function QuoteQueryClient({
  rows,
  filters,
  total,
  page,
  pageSize,
  canExport,
}: {
  rows: QuoteQueryRow[];
  filters: QuoteQueryFilters;
  total: number;
  page: number;
  pageSize: number;
  canExport: boolean;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState<QuoteQueryFilters>(filters);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const columnState = useQuoteQueryColumnSettings();
  const tableViewport = useColumnViewport<HTMLDivElement>();
  const availableWidth = Math.max(0, tableViewport.width - ACTION_COL_WIDTH);

  // 首屏与容器变化时按容器宽度铺满可见列，放不下才出现横向滚动条
  useEffect(() => {
    if (!columnState.ready || availableWidth <= 0) {
      return;
    }
    columnState.setSettings((current) =>
      fitColumnWidths(current, availableWidth, quoteQueryMinWidth),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columnState.ready, availableWidth]);
  const shownColumns = columnState.settings
    .filter((item) => item.visible)
    .map((item) => ({
      ...item,
      label: QUOTE_QUERY_COLUMNS.find((column) => column.key === item.key)?.label ?? item.key,
    }));
  const tableMinWidth =
    shownColumns.reduce((sum, column) => sum + column.width, 0) + ACTION_COL_WIDTH;
  const startResize = useColumnResize(
    columnState.settings,
    columnState.setSettings,
    columnState.clampWidth,
  );

  useEffect(() => {
    setDraft(filters);
  }, [filters]);

  function buildHref(source: QuoteQueryFilters, nextPage: number): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(source)) {
      const next = value.trim();
      if (next) {
        params.set(key, next);
      }
    }
    if (nextPage > 1) {
      params.set("page", String(nextPage));
    }
    const query = params.toString();
    return query ? `/crm/quotes/query?${query}` : "/crm/quotes/query";
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  function exportHref(): string {
    const params = new URLSearchParams({ mode: "items" });
    for (const [key, value] of Object.entries(filters)) {
      const next = value.trim();
      if (next) {
        params.set(key, next);
      }
    }
    return `/api/crm/quotes/export?${params.toString()}`;
  }

  function renderCell(row: QuoteQueryRow, key: QuoteQueryColumnKey) {
    switch (key) {
      case "quoteCode":
        return (
          <Link
            href={`/crm/quotes/${row.quoteId}/print`}
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold text-zinc-900 transition-colors hover:text-apple-blue"
          >
            {row.quoteCode}
          </Link>
        );
      case "quoteDate":
        return row.quoteDate || "—";
      case "accountName":
        return <span title={row.accountName}>{row.accountName || "—"}</span>;
      case "productCode":
        return row.productCode || "—";
      case "customerSku":
        return row.customerSku || "—";
      case "hsCode":
        return row.hsCode || "—";
      case "nameCn":
        return <span title={row.nameCn}>{row.nameCn || "—"}</span>;
      case "specCn":
        return <span title={row.specCn}>{row.specCn || "—"}</span>;
      case "model":
        return <span title={row.model}>{row.model || "—"}</span>;
      case "material":
        return <span title={row.material}>{row.material || "—"}</span>;
      case "unit":
        return row.unit || "—";
      case "unitPrice":
        return row.unitPrice;
      case "qty":
        return row.qty;
      case "amount":
        return row.amount;
      case "currency":
        return row.currency || "—";
      case "remark":
        return <span title={row.remark}>{row.remark || "—"}</span>;
      default:
        return null;
    }
  }

  return (
    <section className={pageWrap}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className={pageTitle}>报价查询</h1>
          <p className={pageSubtitle}>
            按报价单、客户与产品维度检索历史报价明细；金额与单价为报价时快照，不回写产品档案。
          </p>
        </div>
        <Link href="/crm/quotes" className={btnGhost}>
          返回报价单
        </Link>
      </div>

      <form
        className={`${panel} mt-4`}
        onSubmit={(event) => {
          event.preventDefault();
          router.push(buildHref(draft, 1));
        }}
      >
        <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 xl:grid-cols-6">
          <label>
            <span className={fieldLabel}>关键字</span>
            <input
              className={input}
              maxLength={60}
              placeholder="报价单号 / 客户 / 产品代码"
              value={draft.q}
              onChange={(event) => setDraft((current) => ({ ...current, q: event.target.value }))}
            />
          </label>
          <label>
            <span className={fieldLabel}>客户名称</span>
            <input
              className={input}
              maxLength={120}
              value={draft.account}
              onChange={(event) =>
                setDraft((current) => ({ ...current, account: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>产品代码 / 品名</span>
            <input
              className={input}
              maxLength={80}
              value={draft.product}
              onChange={(event) =>
                setDraft((current) => ({ ...current, product: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>报价状态</span>
            <Select
              field
              className="w-full"
              value={draft.status}
              onValueChange={(value) => setDraft((current) => ({ ...current, status: value }))}
              options={STATUS_OPTIONS}
            />
          </label>
          <label>
            <span className={fieldLabel}>报价日期从</span>
            <input
              type="date"
              className={input}
              value={draft.dateFrom}
              onChange={(event) =>
                setDraft((current) => ({ ...current, dateFrom: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>报价日期至</span>
            <input
              type="date"
              className={input}
              value={draft.dateTo}
              onChange={(event) =>
                setDraft((current) => ({ ...current, dateTo: event.target.value }))
              }
            />
          </label>
        </div>

        <div className="mt-3.5 flex flex-wrap items-center gap-2">
          <button type="submit" className={btnBlue}>
            <Search className="h-4 w-4" />
            查询
          </button>
          <button type="button" className={btnGhost} onClick={() => setColumnsOpen(true)}>
            <SlidersHorizontal className="h-4 w-4" />
            列显示设置
          </button>
          <Link href="/crm/quotes/query" className={btnGhost}>
            重置
          </Link>
          {canExport ? (
            <a href={exportHref()} className={btnGhost}>
              <Download className="h-4 w-4" />
              导出查询结果
            </a>
          ) : null}
        </div>
      </form>

      <div className={`${panel} mt-4`}>
        <h2 className={`${cardTitle} mb-3 flex items-baseline gap-2 text-[13px]`}>
          查询结果
          <span className="text-[11px] font-normal tabular-nums text-zinc-400">{total} 条明细</span>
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
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={shownColumns.length + 1} className="px-3 py-10">
                      <div className={emptyState}>没有匹配的报价明细，调整条件后再试。</div>
                    </td>
                  </tr>
                ) : null}
                {rows.map((row) => (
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
                      <Link
                        href={`/crm/quotes/${row.quoteId}/print`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-7 items-center gap-1 rounded-lg bg-apple-canvas px-2 text-[11px] text-zinc-700 transition-colors hover:bg-apple-hover-tint"
                      >
                        <Eye className="h-3 w-3" />
                        查看
                      </Link>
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
              href={buildHref(filters, Math.max(1, page - 1))}
              className={`${btnGhost} ${page <= 1 ? "pointer-events-none opacity-40" : ""}`}
            >
              上一页
            </Link>
            <span className="tabular-nums">
              {page} / {totalPages}
            </span>
            <Link
              href={buildHref(filters, Math.min(totalPages, page + 1))}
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
        definitions={QUOTE_QUERY_COLUMN_DEFINITIONS}
        onClose={() => setColumnsOpen(false)}
        onConfirm={(next) => {
          columnState.setSettings(fitColumnWidths(next, availableWidth, quoteQueryMinWidth));
          setColumnsOpen(false);
        }}
      />
    </section>
  );
}
