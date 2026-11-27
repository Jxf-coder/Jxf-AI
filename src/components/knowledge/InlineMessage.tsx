import type { ReactNode } from "react";

import { Alert } from "@/components/ui/alert";

interface InlineMessageProps {
  tone?: "info" | "error";
  /** 追加定位类（如 mt-4 mb-0） */
  className?: string;
  children: ReactNode;
}

/**
 * 兼容别名：视觉保持不变，内部统一渲染 `Alert` 的 inline 形态。
 * 新代码请直接使用 `Alert`。
 */
export function InlineMessage({ tone = "info", className, children }: InlineMessageProps) {
  return (
    <Alert tone={tone} variant="inline" className={className}>
      {children}
    </Alert>
  );
}
