import Link from "next/link";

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

export interface PaginationProps {
  page: number;
  pageCount: number;
  /** 上一页 / 下一页目标地址；与 onPrev / onNext 二选一 */
  prevHref?: string;
  nextHref?: string;
  onPrev?: () => void;
  onNext?: () => void;
  /** summary 变体的总量文案，如「共 128 条」 */
  summary?: string;
  /** 追加在页码后的业务备注，如「已选 3 条」 */
  extra?: string;
  variant?: "summary" | "compact";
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
  summary,
  extra,
  variant = "summary",
  bordered = false,
  pending = false,
  className = "",
}: PaginationProps) {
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
