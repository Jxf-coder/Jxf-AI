"use client";

import { useEffect, useRef } from "react";

/**
 * 审批状态实时同步：页面可见时定时刷新，并在切回标签页 / 窗口聚焦时立即刷新。
 * 用于报价、合同列表/详情与审批中心，避免其他审批人操作后仍需手动刷新网页。
 */
export function useLiveRefresh(refresh: () => void, intervalMs = 15000): void {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    if (intervalMs <= 0) {
      return;
    }
    const run = () => {
      if (document.visibilityState === "visible") {
        refreshRef.current();
      }
    };
    const timer = window.setInterval(run, intervalMs);
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        refreshRef.current();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [intervalMs]);
}
