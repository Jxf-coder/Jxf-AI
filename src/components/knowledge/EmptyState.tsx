import type { ReactNode } from "react";

import { emptyState } from "./tokens";

interface EmptyStateProps {
  /** 追加布局类（如 m-4、mt-3），基础空态样式仍来自 emptyState 预设 */
  className?: string;
  children: ReactNode;
}

/** 空态：统一的居中灰底提示；列表、卡片、抽屉内共用同一视觉 */
export function EmptyState({ className, children }: EmptyStateProps) {
  return <p className={className ? `${emptyState} ${className}` : emptyState}>{children}</p>;
}
