import type { HTMLAttributes } from "react";

export type BadgeTone = "neutral" | "ok" | "error" | "accent";

/**
 * L1 徽章：只负责把 tone 映射到既有 `.badge*` 类，
 * 保证与改造前像素级一致；业务特有类（如 level-l1）仍由调用方通过 className 追加。
 */
const TONE_CLASS: Record<BadgeTone, string> = {
  neutral: "badge",
  ok: "badge badge-ok",
  error: "badge badge-error",
  accent: "badge badge-accent",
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
