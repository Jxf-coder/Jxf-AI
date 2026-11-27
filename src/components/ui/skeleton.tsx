import type { HTMLAttributes } from "react";

/**
 * L1 骨架原子：只渲染一块占位，不含任何业务行列结构。
 * 尺寸、圆角、底色由调用方通过 className 指定；呼吸动画由使用它的组合组件统一开启，
 * 避免原子内部再叠加一层动画。装饰性内容对读屏隐藏，状态语义由外层 role="status" 承担。
 */
export function Skeleton({ className = "", ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return <span aria-hidden="true" className={`block ${className}`} {...rest} />;
}

export interface SkeletonGroupProps extends HTMLAttributes<HTMLDivElement> {
  /** 读屏状态文案；同时作为 role="status" 区域的可访问名称 */
  label: string;
}

/**
 * L1 骨架容器：统一“呼吸动画 + role=status + 读屏文案”这三件事。
 * 内部结构（页头/筛选/表格/卡片）仍由各业务骨架自行编排，
 * 共享的是加载语义与动效，不是布局；弱动效由全局 prefers-reduced-motion 规则降级。
 */
export function SkeletonGroup({ label, className = "", children, ...rest }: SkeletonGroupProps) {
  return (
    <div role="status" aria-label={label} className={`animate-pulse ${className}`} {...rest}>
      {children}
    </div>
  );
}
