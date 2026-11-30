"use client";

import { useEffect, useRef, type ReactNode } from "react";

import { Button, type ButtonVariant } from "./button";
import { acquireOverlay, isTopOverlay, releaseOverlay } from "./overlay";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description?: ReactNode;
  /** 需要额外输入（如驳回原因）时传入表单内容 */
  children?: ReactNode;
  /** 追加到确认卡片的类名（如内容较多需要加宽时传 handover-card） */
  cardClassName?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** 取消按钮视觉：默认 ghost；需要保留浅灰填充形态时传 secondary */
  cancelVariant?: ButtonVariant;
  danger?: boolean;
  pending?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 弹层外壳与内容样式：与旧 `.confirm-*` 规则逐值一致 */
const LAYER = "fixed inset-0 z-dialog flex items-center justify-center p-4";
const BACKDROP =
  "absolute inset-0 cursor-default border-0 bg-black/[0.24] p-0 backdrop-blur-[2px] animate-[fade-in_0.16s_ease]";
const CARD =
  "relative w-[min(24rem,100%)] rounded-2xl bg-white px-6 py-[1.375rem] " +
  "shadow-[var(--shadow-pop),var(--hairline)] backdrop-blur-[30px] backdrop-saturate-[1.8] " +
  "animate-[menu-in_0.16s_ease]";
const TITLE = "m-0 mb-2 text-[0.9375rem] font-semibold tracking-[-0.01em]";
const DESC = "m-0 text-[0.8125rem] leading-[1.6] text-[color:var(--text-secondary)]";
const ACTIONS = "mt-5 flex justify-end gap-2";

/**
 * 全局唯一确认弹窗：替换 window.confirm / window.alert / window.prompt。
 *
 * 原生阻塞弹窗在 Electron / IDE 内置浏览器中由宿主主窗口托管，
 * 一旦对话框状态异常会导致整个宿主主线程假死，因此统一使用页内 Modal。
 */
export function ConfirmDialog({
  open,
  title,
  description,
  children,
  cardClassName,
  confirmLabel = "确认",
  cancelLabel = "取消",
  cancelVariant = "ghost",
  danger = false,
  pending = false,
  confirmDisabled = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  // 用 ref 保存最新回调，避免 effect 随重渲染反复入栈出栈
  const onCancelRef = useRef(onCancel);
  const pendingRef = useRef(pending);
  onCancelRef.current = onCancel;
  pendingRef.current = pending;

  useEffect(() => {
    if (!open) {
      return;
    }
    const token = Symbol("confirm");
    acquireOverlay(token);
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") {
        return;
      }
      // 与 Modal 共用同一套栈：只有最上层弹层响应 Escape
      if (!isTopOverlay(token)) {
        return;
      }
      if (!pendingRef.current) {
        onCancelRef.current();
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
    <div className={LAYER} role="dialog" aria-modal="true" aria-label={title}>
      <button
        type="button"
        className={BACKDROP}
        aria-label={cancelLabel}
        onClick={() => {
          if (!pending) {
            onCancel();
          }
        }}
      />
      <div className={cardClassName ? `${CARD} ${cardClassName}` : CARD}>
        <h3 className={TITLE}>{title}</h3>
        {description ? <p className={DESC}>{description}</p> : null}
        {children}
        <div className={ACTIONS}>
          <Button
            type="button"
            variant={cancelVariant}
            onClick={onCancel}
            disabled={pending}
          >
            {cancelLabel}
          </Button>
          <Button
            type="button"
            variant={danger ? "danger" : "primary"}
            onClick={onConfirm}
            disabled={pending || confirmDisabled}
          >
            {pending ? "处理中…" : confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
