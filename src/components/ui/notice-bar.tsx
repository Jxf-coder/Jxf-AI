"use client";

import type { ReactNode } from "react";

import { Alert } from "./alert";

export interface NoticeBarProps {
  kind?: "info" | "error";
  children: ReactNode;
  onClose: () => void;
}

/**
 * 兼容别名：视觉与行为保持不变，内部统一渲染 `Alert` 的 banner 形态。
 * 新代码请直接使用 `Alert`。
 */
export function NoticeBar({ kind = "info", children, onClose }: NoticeBarProps) {
  return (
    <Alert tone={kind} onDismiss={onClose}>
      {children}
    </Alert>
  );
}
