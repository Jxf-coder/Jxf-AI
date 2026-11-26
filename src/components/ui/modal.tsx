"use client";

import type { ReactNode } from "react";

import { Overlay, useOverlaySession } from "./overlay";

/**
 * 表单类弹层：用于「新增客户」这类字段较多、不适合把内容区挤下去的编辑场景。
 * 危险确认仍走 ConfirmDialog，两者职责分开，避免把表单塞进确认框。
 */
export function Modal({
  open,
  title,
  description,
  children,
  footer,
  onClose,
  pending = false,
  wide = true,
}: {
  open: boolean;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  pending?: boolean;
  wide?: boolean;
}) {
  // 遮罩栈、body 滚动锁与 Escape 关闭统一由共享 overlay 处理；pending 时禁止关闭
  useOverlaySession(open, onClose, !pending);

  if (!open) {
    return null;
  }

  return (
    <Overlay onClose={onClose} pending={pending}>
      <div
        className={`relative flex max-h-[86vh] w-full animate-[menu-in_0.18s_ease] flex-col overflow-hidden rounded-2xl bg-white shadow-2xl ${
          wide ? "max-w-2xl" : "max-w-lg"
        }`}
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-black/[0.05] px-5 py-4">
          <h3 className="text-[15px] font-semibold tracking-tight text-zinc-900">{title}</h3>
          {description ? <span className="text-[11px] text-zinc-500">{description}</span> : null}
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer ? (
          <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-black/[0.05] px-5 py-3.5">
            {footer}
          </div>
        ) : null}
      </div>
    </Overlay>
  );
}
