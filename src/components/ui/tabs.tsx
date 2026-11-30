import Link from "next/link";
import type { ReactNode } from "react";

import { subNavActive, subNavIdle, subNavScroll, subNavTrack } from "@/components/knowledge/tokens";

export type TabsVariant = "perm" | "subnav";

export interface TabItem<K extends string = string> {
  key: K;
  label: ReactNode;
  /** 传入时渲染为链接页签（路由驱动）；不传则渲染为按钮（本地状态驱动） */
  href?: string;
  /** 标签后的次要说明（如阶段标记） */
  hint?: ReactNode;
}

export interface TabsProps<K extends string = string> {
  items: readonly TabItem<K>[];
  /** 当前页签 key */
  value: K;
  /** 按钮模式下的切换回调；链接模式忽略 */
  onValueChange?: (key: K) => void;
  /** perm：后台页的胶囊分段；subnav：详情 / 设置页的下划线页签（默认） */
  variant?: TabsVariant;
  ariaLabel: string;
  className?: string;
}

/**
 * 页签导航：两种既有视觉模型共用一套语义与标记。
 *
 * - perm：`perm-tabs` 胶囊分段，后台页配合路由链接使用；
 * - subnav：下划线页签，详情 / 设置页可路由链接，也可本地按钮切换。
 *
 * 只统一标记与状态语义，颜色、字号与间距仍由既有 CSS / tokens 提供。
 */
export function Tabs<K extends string = string>({
  items,
  value,
  onValueChange,
  variant = "subnav",
  ariaLabel,
  className,
}: TabsProps<K>) {
  const itemClass = (active: boolean) => {
    if (variant === "perm") {
      return active ? "perm-tab is-active" : "perm-tab";
    }
    return active ? subNavActive : subNavIdle;
  };

  const body = items.map((item) => {
    const active = item.key === value;
    const content = (
      <>
        {item.label}
        {item.hint ? <span className="ml-1 text-[10px] text-zinc-400">{item.hint}</span> : null}
      </>
    );
    if (item.href) {
      return (
        <Link
          key={item.key}
          href={item.href}
          role="tab"
          aria-selected={active}
          className={itemClass(active)}
        >
          {content}
        </Link>
      );
    }
    return (
      <button
        key={item.key}
        type="button"
        role="tab"
        aria-selected={active}
        className={itemClass(active)}
        onClick={() => onValueChange?.(item.key)}
      >
        {content}
      </button>
    );
  });

  if (variant === "perm") {
    return (
      <nav
        className={className ? `perm-tabs ${className}` : "perm-tabs"}
        role="tablist"
        aria-label={ariaLabel}
      >
        {body}
      </nav>
    );
  }

  return (
    <div className={className ? `${subNavScroll} ${className}` : subNavScroll}>
      <div className={subNavTrack} role="tablist" aria-label={ariaLabel}>
        {body}
      </div>
    </div>
  );
}
