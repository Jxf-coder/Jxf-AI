import type { HTMLAttributes } from "react";

export type BadgeTone = "neutral" | "ok" | "error" | "accent";

/**
 * L1 徽章：纯 Tailwind 实现，尺寸与配色与旧 `.badge*` 完全一致；
 * 业务特有类（如 level-l1）仍由调用方通过 className 追加。
 */
const BASE =
  "inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-[0.5625rem] py-[0.125rem] " +
  "text-[0.6875rem] font-medium tracking-[0.01em]";

const TONE_CLASS: Record<BadgeTone, string> = {
  neutral: `${BASE} border-hairline bg-apple-canvas text-[color:var(--text-secondary)]`,
  ok: `${BASE} border-emerald-500/[0.16] bg-emerald-500/[0.09] text-emerald-600`,
  error: `${BASE} border-rose-600/[0.16] bg-rose-500/[0.09] text-rose-700`,
  accent: `${BASE} border-apple-blue/[0.14] bg-apple-blue-soft text-apple-blue`,
};

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
}

export function Badge({ tone = "neutral", className, ...rest }: BadgeProps) {
  return (
    <span
      {...rest}
      className={className ? `${TONE_CLASS[tone]} ${className}` : TONE_CLASS[tone]}
    />
  );
}
