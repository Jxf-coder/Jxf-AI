import type { HTMLAttributes } from "react";

/**
 * L1 骨架原子：只渲染一块占位，不含任何业务行列结构。
 * 尺寸、圆角、底色由调用方通过 className 指定；呼吸动画由使用它的组合组件统一开启，
 * 避免原子内部再叠加一层动画。装饰性内容对读屏隐藏，状态语义由外层 role="status" 承担。
 */
export function Skeleton({ className = "", ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return <span aria-hidden="true" className={`block ${className}`} {...rest} />;
}
