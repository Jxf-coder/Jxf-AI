"use client";

import type { ReactNode } from "react";

import { Overlay, useOverlaySession } from "./overlay";

/** 关闭按钮：沿用既有链接按钮的中性类名，避免 UI 层依赖业务模块 tokens */
const closeButton =
  "rounded-lg px-1 py-1 text-[13px] text-apple-blue transition-opacity hover:underline hover:opacity-75 disabled:cursor-default disabled:text-zinc-500 disabled:no-underline text-[12px]";

const SIZES = {
  xs: "max-w-md",
  sm: "max-w-[480px]",
  md: "max-w-xl",
  lg: "max-w-[600px]",
  xl: "max-w-3xl",
  "2xl": "max-w-6xl",
} as const;

export type DrawerSize = keyof typeof SIZES;

export type DrawerPresentation = "overlay" | "inline";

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
 *
 * presentation="inline" 时不再渲染遮罩、不锁 body 滚动、不接管 Escape，
 * 只保留面板 / 内容区 / 底栏三段结构与调用方传入的 header，
 * 供整页编辑器这类「同一套表单、两种承载方式」的页面复用外壳。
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
  presentation = "overlay",
  header,
  inlineClassName,
  panelClassName,
  contentClassName,
  footerClassName,
  ariaLabel,
}: {
  title?: ReactNode;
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
  presentation?: DrawerPresentation;
  header?: ReactNode;
  inlineClassName?: string;
  panelClassName?: string;
  contentClassName?: string;
  footerClassName?: string;
  ariaLabel?: string;
}) {
  // 仅浮层形态需要登记弹层栈与锁滚动；inline 由页面自身滚动
  useOverlaySession(presentation === "overlay", onClose, !pending);

  const headerNode = header ?? (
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
  );

  const aside = (
    <aside
      className={
        panelClassName ??
        `relative flex h-full w-full ${SIZES[size]} flex-col overflow-hidden bg-white p-5 ${shadowClassName} ${
          animated ? "animate-sheet-in motion-reduce:animate-none sm:rounded-l-2xl" : ""
        }`
      }
    >
      {headerNode}
      <div className={contentClassName ?? "min-h-0 flex-1 overflow-y-auto"}>{children}</div>
      {footer ? (
        <div
          className={
            footerClassName ??
            "mt-4 flex items-center justify-end gap-2 border-t border-black/[0.05] pt-4"
          }
        >
          {footer}
        </div>
      ) : null}
    </aside>
  );

  if (presentation === "inline") {
    return (
      <>
        <section className={inlineClassName}>{aside}</section>
        {overlayChildren}
      </>
    );
  }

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
      ariaLabel={ariaLabel ?? (typeof title === "string" ? title : "对话框")}
    >
      {aside}
      {overlayChildren}
    </Overlay>
  );
}
