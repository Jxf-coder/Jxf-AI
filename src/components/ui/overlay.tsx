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
 * 弹层会话：登记栈、锁定 body 滚动，并在 Escape 时回调（仅最上层响应）。
 * 回调与开关用 ref 保存最新值，避免 effect 随父组件重渲染反复入栈出栈。
 */
export function useOverlaySession(open: boolean, onEscape: () => void, escapeEnabled = true): void {
  const onEscapeRef = useRef(onEscape);
  const escapeEnabledRef = useRef(escapeEnabled);
  onEscapeRef.current = onEscape;
  escapeEnabledRef.current = escapeEnabled;

  useEffect(() => {
    if (!open) {
      return;
    }
    const token = Symbol("overlay");
    acquireOverlay(token);

    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") {
        return;
      }
      // 只有最上层弹层响应 Escape
      if (!isTopOverlay(token)) {
        return;
      }
      if (escapeEnabledRef.current) {
        onEscapeRef.current();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      releaseOverlay(token);
    };
  }, [open]);
}

/**
 * 共享遮罩层：固定全屏 + 可定制背景，负责点击遮罩关闭（pending 时忽略）。
 * 只承载遮罩与定位，弹层内容由调用方传入，Modal 与 Drawer 共用同一套层级与关闭语义。
 */
export function Overlay({
  onClose,
  pending = false,
  zClassName = "z-dialog",
  layoutClassName = "flex items-center justify-center p-4",
  backdropClassName = "animate-[fade-in_0.18s_ease] bg-zinc-900/25 backdrop-blur-[2px]",
  ariaLabel,
  children,
}: {
  onClose: () => void;
  pending?: boolean;
  zClassName?: string;
  layoutClassName?: string;
  backdropClassName?: string;
  ariaLabel?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={`fixed inset-0 ${zClassName} ${layoutClassName}`}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
    >
      <button
        type="button"
        aria-label="关闭"
        className={`absolute inset-0 ${backdropClassName}`}
        onClick={() => {
          if (!pending) {
            onClose();
          }
        }}
      />
      {children}
    </div>
  );
}
