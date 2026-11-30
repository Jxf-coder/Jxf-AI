"use client";

/**
 * 列表行操作浮层：固定定位到触发按钮下方，点击外部由调用方的既有 effect 关闭。
 *
 * 两种视觉变体对应既有页面，避免抽取时改变外观：
 * - compact：报价 / 合同列表，小圆角、紧凑内边距；
 * - account：客户列表，大圆角、固定宽度、支持禁用项。
 *
 * 键盘行为保持原生按钮语义（Tab / Enter / Space），不额外引入方向键逻辑。
 */
export interface RowActionMenuItem {
  key: string;
  label: string;
  tone?: "default" | "danger";
  disabled?: boolean;
  onSelect: () => void;
}

const ITEM_BASE = "block w-full px-3 py-1.5 text-left text-[12px] transition-colors";

function toneClass(tone: RowActionMenuItem["tone"]): string {
  return tone === "danger" ? "text-rose-600 hover:bg-rose-50" : "text-zinc-700 hover:bg-apple-canvas";
}

export function RowActionMenu({
  top,
  left,
  width,
  items,
  onClose,
  variant = "compact",
  pending = false,
}: {
  top: number;
  left: number;
  width?: number;
  items: RowActionMenuItem[];
  onClose: () => void;
  variant?: "compact" | "account";
  pending?: boolean;
}) {
  const compact = variant === "compact";
  return (
    <div
      data-row-menu
      role="menu"
      className={
        compact
          ? "fixed z-drawer animate-[menu-in_0.14s_ease] rounded-xl border border-black/[0.06] bg-white p-1.5 shadow-xl"
          : "fixed z-50 w-[168px] animate-[menu-in_0.14s_ease] overflow-hidden rounded-2xl border border-black/[0.06] bg-white p-1 shadow-[0_10px_30px_rgba(0,0,0,0.12)]"
      }
      style={{ top, left, ...(compact && width ? { width } : {}) }}
    >
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          role="menuitem"
          disabled={compact ? item.disabled : item.disabled || pending}
          className={
            compact
              ? `${ITEM_BASE} rounded-lg ${toneClass(item.tone)}`
              : `${ITEM_BASE} whitespace-nowrap rounded-xl font-medium disabled:opacity-40 ${toneClass(item.tone)}`
          }
          onClick={() => {
            onClose();
            item.onSelect();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
