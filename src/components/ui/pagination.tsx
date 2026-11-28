"use client";

import { useState } from "react";

import Link from "next/link";

import { ChevronLeft, ChevronRight } from "lucide-react";

/**
 * 通用分页条：统一「上一页 / 下一页」的样式、禁用态与布局节奏，
 * 不绑定数据来源、筛选参数或页码计算方式。
 *
 * 两种变体对应仓库里既有的两类排布：
 * - `summary`（默认）：左侧「共 N 条 · 第 x / y 页」，右侧按钮，
 *   与 TokenManager、合同、报价列表的结构一致；
 * - `compact`：右对齐小字，页码夹在两个链接之间，与产品列表一致。
 *
 * 导航模式由 props 决定，服务端组件只能传 `prevHref/nextHref`
 * （回调无法跨 RSC 边界传递）；`compact` 的链接使用 next/link 软导航，
 * `summary` 的链接保留原生 `<a>`，维持合同/统计页的整页刷新行为。
 *
 * 类名与 `components/knowledge/tokens` 的 `btnGhost` / `meta` 保持一致，
 * 但在此内联，避免 UI 基础层反向依赖业务模块令牌。
 */
const navItem =
  "inline-flex h-9 items-center gap-1.5 rounded-xl bg-apple-canvas px-4 text-[13px] font-medium text-zinc-800 transition-all duration-200 hover:bg-apple-hover-strong active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100";
const summaryText = "text-[11px] text-zinc-500";
const pageBtn =
  "inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1.5 text-[10px] tabular-nums transition-colors disabled:opacity-40";
const iconBtn =
  "inline-flex h-6 w-6 items-center justify-center rounded-full text-zinc-500 transition-colors hover:bg-apple-canvas hover:text-zinc-900 disabled:pointer-events-none disabled:opacity-30";

/** 页码窗口：首尾常驻，当前页左右各 1 页，其余折叠为省略号 */
export function pageWindow(page: number, pageCount: number): (number | "gap")[] {
  if (pageCount <= 7) {
    return Array.from({ length: pageCount }, (_, index) => index + 1);
  }
  const items: (number | "gap")[] = [1];
  const start = Math.max(2, page - 1);
  const end = Math.min(pageCount - 1, page + 1);
  if (start > 2) {
    items.push("gap");
  }
  for (let value = start; value <= end; value += 1) {
    items.push(value);
  }
  if (end < pageCount - 1) {
    items.push("gap");
  }
  items.push(pageCount);
  return items;
}

export interface PaginationProps {
  page: number;
  pageCount: number;
  /** 上一页 / 下一页目标地址；与 onPrev / onNext 二选一 */
  prevHref?: string;
  nextHref?: string;
  onPrev?: () => void;
  onNext?: () => void;
  /** numbered 变体：点击页码或跳转时回调（与 onPrev/onNext 二选一） */
  onPageChange?: (page: number) => void;
  /** numbered 变体是否显示页码跳转输入框 */
  jump?: boolean;
  /** summary 变体的总量文案，如「共 128 条」 */
  summary?: string;
  /** 追加在页码后的业务备注，如「已选 3 条」 */
  extra?: string;
  variant?: "summary" | "compact" | "numbered";
  /** summary 变体是否带上分隔线 */
  bordered?: boolean;
  pending?: boolean;
  className?: string;
}

export function Pagination({
  page,
  pageCount,
  prevHref,
  nextHref,
  onPrev,
  onNext,
  onPageChange,
  jump = false,
  summary,
  extra,
  variant = "summary",
  bordered = false,
  pending = false,
  className = "",
}: PaginationProps) {
  const [jumpValue, setJumpValue] = useState("");
  const prevDisabled = page <= 1 || pending;
  const nextDisabled = page >= pageCount || pending;

  function navItemFor(direction: "prev" | "next") {
    const label = direction === "prev" ? "上一页" : "下一页";
    const disabled = direction === "prev" ? prevDisabled : nextDisabled;
    if (variant === "compact") {
      const href = direction === "prev" ? prevHref : nextHref;
      // 禁用态不只做视觉降级：渲染不可聚焦、不可激活的非交互元素，且不保留 href
      if (!href || disabled) {
        return (
          <span className={`${navItem} pointer-events-none opacity-40`} aria-disabled="true">
            {label}
          </span>
        );
      }
      return (
        <Link href={href} className={navItem}>
          {label}
        </Link>
      );
    }

    const href = direction === "prev" ? prevHref : nextHref;
    if (href !== undefined) {
      // 服务端分页：禁用时渲染为不可点击文本，保留原生 a 的整页跳转
      if (disabled) {
        return (
          <span className={`${navItem} cursor-not-allowed opacity-40`} aria-disabled>
            {label}
          </span>
        );
      }
      return (
        <a href={href} className={navItem}>
          {label}
        </a>
      );
    }

    return (
      <button
        type="button"
        className={navItem}
        disabled={disabled}
        onClick={direction === "prev" ? onPrev : onNext}
      >
        {label}
      </button>
    );
  }

  if (variant === "compact") {
    return (
      <div className={`flex items-center justify-end gap-2 text-[12px] text-zinc-500 ${className}`}>
        {navItemFor("prev")}
        <span className="tabular-nums">
          {page} / {pageCount}
        </span>
        {navItemFor("next")}
      </div>
    );
  }

  if (variant === "numbered") {
    const label = [summary, extra].filter(Boolean).join(" · ");

    function go(next: number) {
      if (next < 1 || next > pageCount || next === page) {
        return;
      }
      if (onPageChange) {
        onPageChange(next);
        return;
      }
      if (next < page) {
        onPrev?.();
      } else {
        onNext?.();
      }
    }

    function submitJump() {
      const target = Number(jumpValue);
      if (!Number.isInteger(target) || target < 1) {
        return;
      }
      setJumpValue("");
      go(Math.min(pageCount, target));
    }

    return (
      <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 ${className}`}>
        {label ? <span className={`shrink-0 ${summaryText}`}>{label}</span> : null}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-0.5">
          <button
            type="button"
            className={iconBtn}
            onClick={() => go(page - 1)}
            disabled={prevDisabled}
            aria-label="上一页"
            title="上一页"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          {pageWindow(page, pageCount).map((item, index) =>
            item === "gap" ? (
              <span key={`gap-${index}`} className="px-0.5 text-[10px] text-zinc-300">
                …
              </span>
            ) : (
              <button
                key={item}
                type="button"
                onClick={() => go(item)}
                disabled={pending}
                aria-current={item === page ? "page" : undefined}
                className={`${pageBtn} ${
                  item === page
                    ? "bg-apple-blue-soft font-semibold text-apple-blue"
                    : "text-zinc-500 hover:bg-apple-canvas hover:text-zinc-900"
                }`}
              >
                {item}
              </button>
            ),
          )}
          {jump ? (
            <form
              className="ml-1 flex items-center gap-1"
              onSubmit={(event) => {
                event.preventDefault();
                submitJump();
              }}
            >
              <input
                type="number"
                min={1}
                max={pageCount}
                value={jumpValue}
                onChange={(event) => setJumpValue(event.target.value)}
                className="ui-control h-6 w-10 px-1 text-center text-[10px] tabular-nums"
                aria-label="跳转到页码"
                placeholder="页"
              />
              <button
                type="submit"
                disabled={pending}
                className="h-6 rounded-full px-1.5 text-[10px] font-medium text-apple-blue transition-colors hover:bg-apple-blue-soft disabled:opacity-40"
              >
                跳转
              </button>
            </form>
          ) : null}
          <button
            type="button"
            className={iconBtn}
            onClick={() => go(page + 1)}
            disabled={nextDisabled}
            aria-label="下一页"
            title="下一页"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  }

  const text = [summary, `第 ${page} / ${pageCount} 页`, extra].filter(Boolean).join(" · ");

  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 ${
        bordered ? "border-t border-black/[0.04] pt-3" : ""
      } ${className}`}
    >
      <span className={`${summaryText} tabular-nums`}>{text}</span>
      <div className="flex items-center gap-2">
        {navItemFor("prev")}
        {navItemFor("next")}
      </div>
    </div>
  );
}
