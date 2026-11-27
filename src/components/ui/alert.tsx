import type { ReactNode } from "react";

import { CloseIcon } from "./icons";

/**
 * 声明式持久提示：与 Toast（命令式、瞬时）职责分离。
 *
 * - `banner`：页面级提示条，可带关闭按钮，对应原 `.alert-*` 与 `NoticeBar` 的视觉；
 * - `inline`：表单/字段级说明，对应原 `InlineMessage` 的视觉。
 *
 * 两种形态只是同一条提示在页面中的排布差异，仍然是同一个 Alert 实现。
 */
export type AlertTone = "info" | "success" | "warning" | "error";

const BANNER_TONE: Record<AlertTone, string> = {
  info: "bg-[rgba(0,113,227,0.1)] text-[var(--alert-info-fg)]",
  success: "bg-[rgba(52,199,89,0.12)] text-[var(--alert-success-fg)]",
  warning: "bg-[rgba(255,149,0,0.12)] text-[var(--alert-warning-fg)]",
  error: "bg-[rgba(255,59,48,0.1)] text-[var(--error)]",
};

const INLINE_TONE: Record<AlertTone, string> = {
  info: "border-apple-blue/10 bg-apple-blue-soft text-[var(--alert-info-fg)]",
  success: "border-emerald-100 bg-emerald-50 text-emerald-700",
  warning: "border-amber-100 bg-amber-50 text-amber-700",
  error: "border-rose-100 bg-rose-50 text-rose-600",
};

const bannerBase =
  "flex items-start justify-between gap-3 rounded-[var(--radius-md)] px-4 py-3 text-[13px] leading-relaxed";
const inlineBase = "mb-4 rounded-2xl border px-4 py-3 text-[13px] leading-relaxed";

const closeButton =
  "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-current opacity-65 transition-colors hover:bg-[rgba(120,120,128,0.12)] hover:opacity-100";

export interface AlertProps {
  tone?: AlertTone;
  /** banner = 页面级提示条；inline = 字段/表单内说明。默认 banner */
  variant?: "banner" | "inline";
  onDismiss?: () => void;
  className?: string;
  children: ReactNode;
}

export function Alert({
  tone = "info",
  variant = "banner",
  onDismiss,
  className,
  children,
}: AlertProps) {
  if (variant === "inline") {
    return (
      <div
        role={tone === "error" ? "alert" : "status"}
        className={[inlineBase, INLINE_TONE[tone], className].filter(Boolean).join(" ")}
      >
        {children}
      </div>
    );
  }

  return (
    <div
      className={[
        bannerBase,
        BANNER_TONE[tone],
        tone === "error" ? "mb-[1.125rem]" : "mb-4",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {onDismiss ? <span className="min-w-0 flex-1">{children}</span> : children}
      {onDismiss ? (
        <button type="button" className={closeButton} aria-label="关闭提示" onClick={onDismiss}>
          <CloseIcon size={14} />
        </button>
      ) : null}
    </div>
  );
}
