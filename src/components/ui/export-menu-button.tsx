"use client";

import { useEffect, useRef, useState } from "react";

import { ChevronDown, Download } from "lucide-react";

import { RowActionMenu, type RowActionMenuItem } from "@/components/ui/row-action-menu";

const MENU_WIDTH = 208;
const MENU_ITEM_HEIGHT = 30;

/**
 * 列表「一键导出」下拉按钮：图标在左、文字在右、不换行；
 * 点击后在按钮下方展开选项，复用行操作浮层。
 */
export function ExportMenuButton({
  items,
  buttonClassName,
  label = "一键导出",
}: {
  items: RowActionMenuItem[];
  buttonClassName?: string;
  label?: string;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    if (!menu) {
      return;
    }
    function onPointerDown(event: MouseEvent) {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-row-menu]") || target?.closest("[data-export-menu-trigger]")) {
        return;
      }
      setMenu(null);
    }
    function onViewportChange() {
      setMenu(null);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMenu(null);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
    };
  }, [menu]);

  function toggle() {
    if (menu) {
      setMenu(null);
      return;
    }
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) {
      return;
    }
    const estimated = 12 + items.length * MENU_ITEM_HEIGHT;
    const top =
      rect.bottom + 6 + estimated > window.innerHeight
        ? Math.max(8, rect.top - estimated - 6)
        : rect.bottom + 6;
    const left = Math.max(8, Math.min(rect.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8));
    setMenu({ top, left });
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        data-export-menu-trigger
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        className={`inline-flex items-center gap-1.5 whitespace-nowrap ${buttonClassName ?? ""}`}
        onClick={toggle}
      >
        <Download className="h-3.5 w-3.5 shrink-0" />
        <span>{label}</span>
        <ChevronDown className="h-3 w-3 shrink-0" />
      </button>
      {menu ? (
        <RowActionMenu
          top={menu.top}
          left={menu.left}
          width={MENU_WIDTH}
          items={items}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </>
  );
}
