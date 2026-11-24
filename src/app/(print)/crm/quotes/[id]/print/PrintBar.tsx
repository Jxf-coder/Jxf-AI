"use client";

import { Printer, X } from "lucide-react";

/** 打印页工具条：只在屏幕显示，打印时自动隐藏 */
export function PrintBar() {
  return (
    <div className="sticky top-0 z-10 mb-6 flex flex-wrap items-center justify-end gap-2 border-b border-black/[0.06] bg-white/90 px-8 py-3 backdrop-blur print:hidden">
      <button
        type="button"
        onClick={() => window.close()}
        className="inline-flex items-center gap-1.5 rounded-xl bg-apple-canvas px-3.5 py-2 text-[12px] font-medium text-zinc-700 transition-colors hover:bg-apple-hover-strong"
      >
        <X className="h-3.5 w-3.5" />
        关闭
      </button>
      <button
        type="button"
        onClick={() => window.print()}
        className="inline-flex items-center gap-1.5 rounded-xl bg-apple-blue px-3.5 py-2 text-[12px] font-medium text-white transition-colors hover:bg-apple-blue-hover"
      >
        <Printer className="h-3.5 w-3.5" />
        打印 / 另存 PDF
      </button>
    </div>
  );
}
