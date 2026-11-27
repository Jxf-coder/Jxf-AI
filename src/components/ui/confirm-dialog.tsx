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
    <div className="confirm-layer" role="dialog" aria-modal="true" aria-label={title}>
      <button
        type="button"
        className="confirm-backdrop"
        aria-label={cancelLabel}
        onClick={() => {
          if (!pending) {
            onCancel();
          }
        }}
      />
      <div className={cardClassName ? `confirm-card ${cardClassName}` : "confirm-card"}>
        <h3 className="confirm-title">{title}</h3>
        {description ? <p className="confirm-desc">{description}</p> : null}
        {children}
        <div className="confirm-actions">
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
