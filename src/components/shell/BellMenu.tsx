"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { BellIcon } from "@/components/ui/icons";
import type { ShellBellCounts } from "@/lib/bell-counts";
import { useLiveRefresh } from "@/lib/hooks/use-live-refresh";
import { BELL_REFRESH_EVENT } from "@/lib/shell/bell-events";

export interface BellMenuProps {
  pendingApprovals: number;
  pendingClaimApprovals: number;
  pendingMergeApprovals: number;
  pendingQuoteApprovals: number;
  pendingContractApprovals: number;
  pendingSampleApprovals: number;
  pendingShareApprovals: number;
  pendingNotifications: number;
  pendingReminders: number;
  canManage: boolean;
  canReminder: boolean;
}

/**
 * 顶栏待办铃铛：数字由服务端在 Suspense 内异步补齐，先出外壳再补角标。
 * 交互（外部点击 / Esc 关闭）保持在客户端，避免整页刷新。
 */
export function BellMenu({
  pendingApprovals,
  pendingClaimApprovals,
  pendingMergeApprovals,
  pendingQuoteApprovals,
  pendingContractApprovals,
  pendingSampleApprovals,
  pendingShareApprovals,
  pendingNotifications,
  pendingReminders,
  canManage,
  canReminder,
}: BellMenuProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const [counts, setCounts] = useState<ShellBellCounts>(() => ({
    approvals: pendingApprovals,
    claimApprovals: pendingClaimApprovals,
    mergeApprovals: pendingMergeApprovals,
    quoteApprovals: pendingQuoteApprovals,
    contractApprovals: pendingContractApprovals,
    sampleApprovals: pendingSampleApprovals,
    shareApprovals: pendingShareApprovals,
    notifications: pendingNotifications,
    reminders: pendingReminders,
  }));

  // 服务端重新渲染外壳时同步新计数；日常变化由接口轮询与刷新事件补齐
  useEffect(() => {
    setCounts({
      approvals: pendingApprovals,
      claimApprovals: pendingClaimApprovals,
      mergeApprovals: pendingMergeApprovals,
      quoteApprovals: pendingQuoteApprovals,
      contractApprovals: pendingContractApprovals,
      sampleApprovals: pendingSampleApprovals,
      shareApprovals: pendingShareApprovals,
      notifications: pendingNotifications,
      reminders: pendingReminders,
    });
  }, [
    pendingApprovals,
    pendingClaimApprovals,
    pendingMergeApprovals,
    pendingQuoteApprovals,
    pendingContractApprovals,
    pendingSampleApprovals,
    pendingShareApprovals,
    pendingNotifications,
    pendingReminders,
  ]);

  const refreshCounts = useCallback(async () => {
    try {
      const response = await fetch("/api/shell/bell-counts?fresh=1", { cache: "no-store" });
      if (!response.ok) {
        return;
      }
      setCounts((await response.json()) as ShellBellCounts);
    } catch {
      // 角标刷新失败不影响当前页面
    }
  }, []);

  // 定时刷新 + 切回标签页刷新，保证跨用户与跨页面的计数不过期
  useLiveRefresh(refreshCounts, 15000);

  // 当前页写操作（如提醒确认/完成）成功后立即刷新角标
  useEffect(() => {
    const onRefresh = () => {
      void refreshCounts();
    };
    window.addEventListener(BELL_REFRESH_EVENT, onRefresh);
    return () => {
      window.removeEventListener(BELL_REFRESH_EVENT, onRefresh);
    };
  }, [refreshCounts]);

  const {
    approvals,
    claimApprovals,
    mergeApprovals,
    quoteApprovals,
    contractApprovals,
    sampleApprovals,
    shareApprovals,
    notifications,
    reminders,
  } = counts;

  const approvalTotal =
    approvals +
    claimApprovals +
    mergeApprovals +
    quoteApprovals +
    contractApprovals +
    sampleApprovals +
    shareApprovals;
  const reminderTotal = canReminder ? reminders : 0;
  const total = approvalTotal + reminderTotal + notifications;
  const show =
    canManage ||
    claimApprovals > 0 ||
    mergeApprovals > 0 ||
    quoteApprovals > 0 ||
    contractApprovals > 0 ||
    sampleApprovals > 0 ||
    shareApprovals > 0 ||
    notifications > 0 ||
    reminderTotal > 0;

  const items = [
    canManage || approvals > 0
      ? { key: "approvals", label: "交接审批", count: approvals, href: "/me/approvals" }
      : null,
    canManage || claimApprovals > 0
      ? {
          key: "claims",
          label: "客户领用申请",
          count: claimApprovals,
          href: "/me/approvals",
        }
      : null,
    canManage || mergeApprovals > 0
      ? {
          key: "merges",
          label: "合并申请",
          count: mergeApprovals,
          href: "/me/approvals",
        }
      : null,
    quoteApprovals > 0
      ? {
          key: "quotes",
          label: "报价审批",
          count: quoteApprovals,
          href: "/me/approvals",
        }
      : null,
    contractApprovals > 0
      ? {
          key: "contracts",
          label: "合同审批",
          count: contractApprovals,
          href: "/me/approvals",
        }
      : null,
    sampleApprovals > 0
      ? {
          key: "samples",
          label: "寄样审批",
          count: sampleApprovals,
          href: "/me/approvals",
        }
      : null,
    shareApprovals > 0
      ? {
          key: "shares",
          label: "知识共享",
          count: shareApprovals,
          href: "/knowledge?tab=scout",
        }
      : null,
    notifications > 0
      ? {
          key: "notifications",
          label: "我的通知",
          count: notifications,
          href: "/me/notifications",
        }
      : null,
    canReminder
      ? { key: "reminders", label: "提醒中心", count: reminders, href: "/crm/reminders" }
      : null,
  ].filter((item): item is { key: string; label: string; count: number; href: string } => item !== null);

  useEffect(() => {
    if (!open) {
      return;
    }
    function onMouseDown(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
      }
    }
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (!show) {
    return null;
  }

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        className="topbar-bell"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={total > 0 ? `待办提醒，${total} 条待处理` : "待办中心"}
        title={total > 0 ? `待办提醒 · ${total} 条待处理` : "待办中心"}
        onClick={() => {
          if (!open) {
            void refreshCounts();
          }
          setOpen((current) => !current);
        }}
      >
        <BellIcon size={18} />
        {total > 0 ? <span className="topbar-bell-count">{total > 99 ? "99+" : total}</span> : null}
      </button>

      {open ? (
        <div
          role="menu"
          className="absolute right-0 top-full z-50 mt-2 w-60 overflow-hidden rounded-xl border border-black/[0.06] bg-white p-1.5 shadow-xl"
        >
          <p className="px-3 py-1.5 text-[11px] font-semibold text-zinc-400">待办</p>
          {items.map((item) => (
            <Link
              key={item.key}
              href={item.href}
              role="menuitem"
              onClick={() => setOpen(false)}
              className="flex items-center justify-between rounded-lg px-3 py-2 text-[13px] text-zinc-700 transition-colors hover:bg-apple-canvas hover:text-zinc-900"
            >
              <span>{item.label}</span>
              <span
                className={`text-[11px] tabular-nums ${
                  item.count > 0 ? "font-semibold text-rose-600" : "text-zinc-400"
                }`}
              >
                {item.count > 99 ? "99+" : item.count}
              </span>
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  );
}
