"use client";

import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";

/**
 * 表头基础样式：与报价查询等列表的现有排版保持一致。
 * 页面需要差异化时通过 headClassName 覆盖。
 */
export const COLUMN_RESIZE_HEAD_CLASS =
  "whitespace-nowrap px-3 py-2.5 text-left text-[10.5px] font-semibold uppercase tracking-[0.08em] text-zinc-400";

/** 单元格基础样式：单行截断 + 等宽数字 */
export const COLUMN_RESIZE_CELL_CLASS = "truncate px-3 py-2.5 text-[12px] text-zinc-700 tabular-nums";

export interface ColumnResizeColumn<K extends string> {
  key: K;
  label: string;
  width: number;
}

export interface ColumnResizeActionColumn<R> {
  /** 右侧操作列宽度（固定，不参与拖拽） */
  width: number;
  label?: ReactNode;
  /** 追加在表头基础样式之后，用于接入固定列等页面级样式 */
  headClassName?: string;
  /** 完整替换操作单元格样式；传入函数可按行叠加选中态等样式 */
  cellClassName?: string | ((row: R) => string);
  render: (row: R) => ReactNode;
}

/**
 * 左侧前置列（如批量勾选）：默认不渲染 col 宽度，
 * 以兼容“表头/单元格存在但未参与列宽定义”的既有布局。
 */
export interface ColumnResizeLeadingColumn<R> {
  /** 提供时渲染对应 <col>；省略则只渲染表头/单元格 */
  width?: number;
  /** 追加在表头基础样式之后 */
  headClassName?: string;
  /** 完整替换单元格样式 */
  cellClassName?: string;
  head?: ReactNode;
  render?: (row: R) => ReactNode;
}

export interface ColumnResizeTableProps<K extends string, R> {
  /** 可见列及当前宽度；顺序即渲染顺序 */
  columns: ColumnResizeColumn<K>[];
  rows: R[];
  rowKey: (row: R) => string;
  /** 业务单元格内容由页面渲染，组件不感知字段含义；index 供序号列等场景使用 */
  renderCell: (row: R, column: ColumnResizeColumn<K>, index: number) => ReactNode;
  /** useColumnResize 返回的拖拽入口 */
  onResize: (key: K, event: ReactMouseEvent<HTMLElement>) => void;
  /** useColumnViewport 返回的回调 ref，用于测量容器宽度 */
  viewportRef?: (node: HTMLDivElement | null) => void;
  /** 表格最小宽度；默认按列宽合计 */
  minWidth?: number;
  /** 无数据时的整行内容（空态文案等） */
  empty?: ReactNode;
  emptyCellClassName?: string;
  leading?: ColumnResizeLeadingColumn<R>;
  action?: ColumnResizeActionColumn<R>;
  headClassName?: string;
  cellClassName?: string;
  /** 行样式；传入函数可按行叠加选中态等样式 */
  rowClassName?: string | ((row: R) => string);
  className?: string;
}

/**
 * 统一表格结构与列宽拖拽交互：负责滚动容器、colgroup、表头拖拽手柄与行骨架，
 * 不接管数据请求、业务单元格内容、列显隐、排序筛选或列配置持久化。
 */
export function ColumnResizeTable<K extends string, R>({
  columns,
  rows,
  rowKey,
  renderCell,
  onResize,
  viewportRef,
  minWidth,
  empty,
  emptyCellClassName = "px-3 py-10",
  leading,
  action,
  headClassName = COLUMN_RESIZE_HEAD_CLASS,
  cellClassName = COLUMN_RESIZE_CELL_CLASS,
  rowClassName = "group border-b border-black/[0.04] last:border-0 transition-colors hover:bg-apple-hover-tint",
  className = "min-w-0 overflow-x-auto",
}: ColumnResizeTableProps<K, R>) {
  const columnWidth = columns.reduce((sum, column) => sum + column.width, 0);
  const tableMinWidth = minWidth ?? columnWidth + (action?.width ?? 0);

  return (
    <div ref={viewportRef} className={className}>
      <table className="w-full table-fixed border-collapse" style={{ minWidth: tableMinWidth }}>
        <colgroup>
          {leading?.width !== undefined ? <col style={{ width: leading.width }} /> : null}
          {columns.map((column) => (
            <col key={column.key} style={{ width: column.width }} />
          ))}
          {action ? <col style={{ width: action.width }} /> : null}
        </colgroup>
        <thead>
          <tr className="border-b border-black/[0.06]">
            {leading ? (
              <th className={`${headClassName} ${leading.headClassName ?? ""}`}>{leading.head}</th>
            ) : null}
            {columns.map((column) => (
              <th key={column.key} className={`${headClassName} relative`}>
                <span className="block truncate">{column.label}</span>
                <span
                  role="separator"
                  aria-label={`调整${column.label}列宽`}
                  onMouseDown={(event) => onResize(column.key, event)}
                  className="group absolute right-0 top-1/2 z-10 flex h-5 w-2 -translate-y-1/2 translate-x-1/2 cursor-col-resize items-center justify-center"
                >
                  <span className="h-2.5 w-px bg-black/10 transition-colors group-hover:bg-apple-blue" />
                </span>
              </th>
            ))}
            {action ? (
              <th className={`${headClassName} ${action.headClassName ?? ""}`}>{action.label ?? "操作"}</th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && empty !== undefined ? (
            <tr>
              <td colSpan={columns.length + (leading ? 1 : 0) + (action ? 1 : 0)} className={emptyCellClassName}>
                {empty}
              </td>
            </tr>
          ) : null}
          {rows.map((row, rowIndex) => (
            <tr
              key={rowKey(row)}
              className={typeof rowClassName === "function" ? rowClassName(row) : rowClassName}
            >
              {leading ? (
                <td className={leading.cellClassName ?? cellClassName}>{leading.render?.(row)}</td>
              ) : null}
              {columns.map((column) => (
                <td key={column.key} className={cellClassName}>
                  {renderCell(row, column, rowIndex)}
                </td>
              ))}
              {action ? (
                <td
                  className={
                    typeof action.cellClassName === "function"
                      ? action.cellClassName(row)
                      : action.cellClassName ?? cellClassName
                  }
                >
                  {action.render(row)}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
