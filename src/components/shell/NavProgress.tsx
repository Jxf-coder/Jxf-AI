"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

/**
 * 全局导航进度条。
 *
 * App Router 不暴露路由事件，远程链路（隧道 / 高延迟）下单次 RSC 往返可能要 1s+，
 * 点击后必须立刻有反馈。这里在捕获阶段监听站内链接点击：
 * - 点击瞬间显示顶部进度条，URL 变化后自动收起；
 * - 仅监听站内可导航链接，忽略新窗口 / 下载 / 修饰键 / 同址点击；
 * - 兜底 15s，避免导航失败时进度条常驻。
 */
export function NavProgress() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, setPending] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setPending(false);
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  }, [pathname, searchParams]);

  useEffect(() => {
    function clearTimer() {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
    }

    function onClick(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) {
        return;
      }
      const href = anchor.getAttribute("href") ?? "";
      if (!href.startsWith("/") || anchor.target === "_blank" || anchor.hasAttribute("download")) {
        return;
      }
      const next = new URL(href, window.location.origin);
      // 接口 / 静态资源 / 文件下载不产生路由跳转，不能挂进度条
      if (next.pathname.startsWith("/api/") || next.pathname.startsWith("/_next/")) {
        return;
      }
      if (/\.[a-z0-9]{2,5}$/i.test(next.pathname)) {
        return;
      }
      // 同一个地址（例如再次点当前页签）不需要进度反馈
      if (next.pathname === window.location.pathname && next.search === window.location.search) {
        return;
      }
      setPending(true);
      clearTimer();
      timeoutRef.current = setTimeout(() => setPending(false), 15_000);
    }

    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("click", onClick, true);
      clearTimer();
    };
  }, []);

  if (!pending) {
    return null;
  }

  return (
    <div
      role="progressbar"
      aria-label="页面加载中"
      aria-valuetext="加载中"
      className="pointer-events-none fixed inset-x-0 top-0 z-[80] h-0.5 overflow-hidden bg-apple-blue/15"
    >
      <div className="h-full w-1/3 animate-nav-progress bg-apple-blue" />
    </div>
  );
}
