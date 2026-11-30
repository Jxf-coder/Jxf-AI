import type { ButtonHTMLAttributes } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

/**
 * L1 按钮：只负责把 variant 映射到既有 `.button*` 类，
 * 保证与改造前像素级一致；尺寸、间距仍由调用方通过 className 追加。
 * 不新增 CSS、不改变既有按钮的视觉与交互。
 */
const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: "button",
  secondary: "button button-secondary",
  ghost: "button button-ghost",
  danger: "button button-danger",
};

/**
 * 供链接、label 等非 button 元素复用同一套按钮类，
 * 避免业务代码继续散写 `.button*` 字面量（UI-08 删除旧 CSS 的前置）。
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
