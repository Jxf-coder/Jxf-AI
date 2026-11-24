"use client";

import { useEffect, useRef, type ReactNode } from "react";

/** 打开中的弹层栈：Escape 只关闭最上层，避免嵌套时连同下层面板一起关掉 */
const escapeStack: symbol[] = [];
/** body 滚动锁计数：多个弹层叠加时，最后一个关闭才恢复滚动 */
let scrollLockCount = 0;
let previousBodyOverflow = "";

/** 弹层打开时登记：入栈并锁定 body 滚动 */
export function acquireOverlay(token: symbol): void {
  escapeStack.push(token);
  if (scrollLockCount === 0) {
    previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  scrollLockCount += 1;
}

/** 弹层关闭时注销：出栈，最后一个关闭时恢复 body 滚动 */
export function releaseOverlay(token: symbol): void {
  const index = escapeStack.indexOf(token);
  if (index >= 0) {
    escapeStack.splice(index, 1);
  }
  scrollLockCount = Math.max(0, scrollLockCount - 1);
  if (scrollLockCount === 0) {
    document.body.style.overflow = previousBodyOverflow;
  }
}

/** 当前弹层是否为最上层：只有最上层响应 Escape */
export function isTopOverlay(token: symbol): boolean {
  return escapeStack[escapeStack.length - 1] === token;
}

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
  // 用 ref 保存最新回调，避免 effect 随父组件重渲染反复入栈出栈
  const onCloseRef = useRef(onClose);
  const pendingRef = useRef(pending);
  onCloseRef.current = onClose;
  pendingRef.current = pending;

  useEffect(() => {
    if (!open) {
      return;
    }
    const token = Symbol("modal");
    acquireOverlay(token);

    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") {
        return;
      }
      // 只有最上层弹层响应 Escape
      if (!isTopOverlay(token)) {
        return;
      }
      if (!pendingRef.current) {
        onCloseRef.current();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      releaseOverlay(token);
    };
  }, [open]);

  if (!open) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <button
        type="button"
        aria-label="关闭"
        className="absolute inset-0 animate-[fade-in_0.18s_ease] bg-zinc-900/25 backdrop-blur-[2px]"
        onClick={() => {
          if (!pending) {
            onClose();
          }
        }}
      />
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
    </div>
  );
}
