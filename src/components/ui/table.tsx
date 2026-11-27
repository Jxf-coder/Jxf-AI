import type { ReactNode } from "react";

import tablePreset from "./table-preset.module.css";

/**
 * 旧全局 `.table` 的模块化等价样式：保留原生 <table> 语义与既有视觉，
 * 不再作为全局类影响其他表格。待相关页面迁移到共用表格结构后移除。
 */
export const TABLE_PRESET_CLASS = tablePreset.table;

/**
 * 表格基础层：只统一横向溢出边界、表头与表体的基础样式，
 * 不接收数据、列定义或业务动作；行结构、列宽、固定操作列仍由页面自己决定。
 *
 * 当前客户列表使用 CSS grid 布局（列宽可拖动），因此 TableHeader 支持传入
 * gridTemplateColumns；原生 <table> 场景可只复用 TableBody 之外的样式约定。
 */
export function Table({
  minWidth,
  className = "",
  children,
}: {
  /** 列宽总和；窄视口下横向滚动，不挤压页面其他区域 */
  minWidth?: number;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`min-w-0 overflow-x-auto ${className}`}>
      <div style={minWidth !== undefined ? { minWidth } : undefined}>{children}</div>
    </div>
  );
}

/** 表头行：统一字号、颜色与发丝分隔线；列模板由调用方传入 */
export function TableHeader({
  columns,
  className = "",
  children,
}: {
  columns?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={`grid items-center border-b border-black/[0.06] pb-2 text-[11px] font-medium text-zinc-400 ${className}`}
      style={columns ? { gridTemplateColumns: columns } : undefined}
    >
      {children}
    </div>
  );
}

/** 表体：行间只用发丝线分隔，悬停/选中态由各行的业务样式决定 */
export function TableBody({ className = "", children }: { className?: string; children: ReactNode }) {
  return <ul className={`divide-y divide-black/[0.04] ${className}`}>{children}</ul>;
}
