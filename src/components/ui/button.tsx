import type { ButtonHTMLAttributes } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

/**
 * L1 按钮：与全站主流按钮（knowledge/tokens 的 btn 规格）同尺寸，
 * h-9 / px-4 / 13px / rounded-xl；变体只改配色，不再依赖 .button* 旧 CSS。
 */
const BASE =
  "inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-4 " +
  "text-[13px] font-medium no-underline transition-all duration-200 " +
  "active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100";

const HAIRLINE = "shadow-[inset_0_0_0_1px_rgba(0,0,0,0.04)]";

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: `${BASE} bg-apple-blue text-white hover:bg-apple-blue-hover`,
  secondary: `${BASE} bg-apple-canvas text-[color:var(--text)] ${HAIRLINE} hover:bg-apple-hover-strong`,
  ghost: `${BASE} bg-transparent text-[color:var(--text-secondary)] ${HAIRLINE} hover:bg-[rgba(120,120,128,0.08)] hover:text-[color:var(--text)]`,
  danger: `${BASE} bg-[var(--error)] text-white hover:bg-[var(--error-hover)] active:bg-[var(--error-active)]`,
};

/**
 * 供链接、label 等非 button 元素复用同一套按钮类，
 * 避免业务代码继续散写按钮字面量。
 */
export function buttonClassName(variant: ButtonVariant = "primary", className?: string): string {
  return className ? `${VARIANT_CLASS[variant]} ${className}` : VARIANT_CLASS[variant];
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
}

export function Button({ variant = "primary", className, ...rest }: ButtonProps) {
  return <button {...rest} className={buttonClassName(variant, className)} />;
}
