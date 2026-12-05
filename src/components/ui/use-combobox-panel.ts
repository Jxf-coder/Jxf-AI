"use client";

import { useEffect, useRef, useState } from "react";

export interface ComboboxPanelPosition {
  left: number;
  width: number;
  top?: number;
  bottom?: number;
}

interface UseComboboxPanelOptions {
  /** 浮层最小宽度（px），各组件按自身触发器宽度取不同下限 */
  minWidth?: number;
}

/**
 * Combobox 公共交互内核：触发器定位、浮层挂载位置、外部点击 / Esc / 滚动收起。
 *
 * 只承载交互，不关心值模型：单选（SearchableSelect）与多选（ProductInterestPicker）
 * 各自维护自己的值、过滤与提交格式。
 */
export function useComboboxPanel<T extends HTMLElement = HTMLButtonElement>({
  minWidth = 240,
}: UseComboboxPanelOptions = {}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<ComboboxPanelPosition | null>(null);
  const triggerRef = useRef<T | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  function openPanel() {
    const element = triggerRef.current;
    if (!element) {
      return;
    }
    const rect = element.getBoundingClientRect();
    const width = Math.max(rect.width, minWidth);
    const left = Math.min(rect.left, Math.max(12, window.innerWidth - width - 12));
    // 下方空间不足时向上展开，避免被弹窗底部裁掉
    const spaceBelow = window.innerHeight - rect.bottom;
    if (spaceBelow < 300 && rect.top > spaceBelow) {
      setPosition({ left, width, bottom: window.innerHeight - rect.top + 6 });
    } else {
      setPosition({ left, width, top: rect.bottom + 6 });
    }
    setOpen(true);
  }

  function closePanel() {
    setOpen(false);
  }

  useEffect(() => {
    if (!open) {
      return;
    }
    function onPointerDown(event: MouseEvent) {
      const target = event.target as Node | null;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") {
        return;
      }
      // 只关闭下拉浮层，不再触达外层弹窗的 Esc 关闭
      event.stopPropagation();
      setOpen(false);
      // 键盘关闭后焦点归还触发器，避免落回 body 丢失位置
      triggerRef.current?.focus();
    }
    function onScroll(event: Event) {
      const target = event.target as Node | null;
      // 浮层内部滚动（列表）不收起，页面/弹窗滚动才收起
      if (target && panelRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", closePanel);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", closePanel);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  return { open, setOpen, openPanel, closePanel, position, triggerRef, panelRef };
}
