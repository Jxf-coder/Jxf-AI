"use client";

import type { ReactNode } from "react";

import { Overlay, useOverlaySession } from "./overlay";

/** 关闭按钮：沿用既有链接按钮的中性类名，避免 UI 层依赖业务模块 tokens */
const closeButton =
  "rounded-lg px-1 py-1 text-[13px] text-apple-blue transition-opacity hover:underline hover:opacity-75 disabled:cursor-default disabled:text-zinc-500 disabled:no-underline text-[12px]";

const SIZES = {
  sm: "max-w-[480px]",
  md: "max-w-xl",
  lg: "max-w-[600px]",
  xl: "max-w-3xl",
  "2xl": "max-w-6xl",
} as const;

export type DrawerSize = keyof typeof SIZES;

/**
 * 通用右侧抽屉：遮罩 + 右对齐面板，固定标题栏、可选固定底栏、独立滚动内容区。
 *
 * 弹层栈、body 滚动锁、Escape 关闭全部复用共享 overlay：
 * - 与 Modal / ConfirmDialog 嵌套时只有最上层响应 Escape；
 * - 最后一个弹层关闭后才恢复 body 滚动；
 * - pending 时禁用 Escape、遮罩与关闭按钮。
 *
 * 层级默认 z-50，高于它的全屏编辑器（z-editor）不受影响；需要沿用历史层级的页面可传 zClassName。
 * 面板投影默认 shadow-2xl；需要保留页面原有单侧投影时可传 shadowClassName。
 * headerActions 放在关闭按钮左侧；overlayChildren 渲染在遮罩层内、面板之外，
 * 供抽屉内嵌套的 Modal / ConfirmDialog 使用（层级高于 z-editor 面板）。
 */
export function Drawer({
  title,
  description,
  onClose,
  children,
  footer,
  pending = false,
  size = "md",
  zClassName = "z-50",
  shadowClassName = "shadow-2xl",
  headerActions,
  overlayChildren,
  animated = false,
}: {
  title: string;
  description?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  pending?: boolean;
  size?: DrawerSize;
  zClassName?: string;
  shadowClassName?: string;
  headerActions?: ReactNode;
  overlayChildren?: ReactNode;
  animated?: boolean;
}) {
  // Drawer 仅在打开时挂载，因此 open 恒为 true；pending 时不允许任何方式关闭
  useOverlaySession(true, onClose, !pending);

  return (
    <Overlay
      onClose={onClose}
      pending={pending}
      zClassName={zClassName}
      layoutClassName="flex justify-end"
      backdropClassName={
        animated
          ? "animate-[fade-in_0.18s_ease] bg-zinc-900/25 backdrop-blur-[2px] motion-reduce:animate-none"
          : "bg-black/25"
      }
      ariaLabel={title}
    >
      <aside
        className={`relative flex h-full w-full ${SIZES[size]} flex-col overflow-hidden bg-white p-5 ${shadowClassName} ${
          animated ? "animate-sheet-in motion-reduce:animate-none sm:rounded-l-2xl" : ""
        }`}
      >
        <div
          className={`relative mb-4 flex ${
            description ? "items-start" : "items-center"
          } justify-between gap-3 after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-2 after:h-px after:bg-black/[0.05]`}
        >
          <div>
            <h2 className="text-base font-semibold tracking-tight text-zinc-900">{title}</h2>
            {description ? <p className="mt-1 text-[11px] text-zinc-500">{description}</p> : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {headerActions}
            <button type="button" className={closeButton} onClick={onClose} disabled={pending}>
              关闭
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        {footer ? (
          <div className="mt-4 flex items-center justify-end gap-2 border-t border-black/[0.05] pt-4">
            {footer}
          </div>
        ) : null}
      </aside>
      {overlayChildren}
    </Overlay>
  );
}
