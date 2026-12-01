"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { BellIcon } from "@/components/ui/icons";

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

  const approvalTotal =
    pendingApprovals +
    pendingClaimApprovals +
    pendingMergeApprovals +
    pendingQuoteApprovals +
    pendingContractApprovals +
    pendingSampleApprovals +
    pendingShareApprovals;
  const reminderTotal = canReminder ? pendingReminders : 0;
  const total = approvalTotal + reminderTotal + pendingNotifications;
  const show =
    canManage ||
    pendingClaimApprovals > 0 ||
    pendingMergeApprovals > 0 ||
    pendingQuoteApprovals > 0 ||
    pendingContractApprovals > 0 ||
    pendingSampleApprovals > 0 ||
    pendingShareApprovals > 0 ||
    pendingNotifications > 0 ||
    reminderTotal > 0;

  const items = [
    canManage || pendingApprovals > 0
      ? { key: "approvals", label: "交接审批", count: pendingApprovals, href: "/me/approvals" }
      : null,
    canManage || pendingClaimApprovals > 0
      ? {
          key: "claims",
          label: "客户领用申请",
          count: pendingClaimApprovals,
          href: "/me/approvals",
        }
      : null,
    canManage || pendingMergeApprovals > 0
      ? {
          key: "merges",
          label: "合并申请",
          count: pendingMergeApprovals,
          href: "/me/approvals",
        }
      : null,
    pendingQuoteApprovals > 0
      ? {
          key: "quotes",
          label: "报价审批",
          count: pendingQuoteApprovals,
          href: "/me/approvals",
        }
      : null,
    pendingContractApprovals > 0
      ? {
          key: "contracts",
          label: "合同审批",
          count: pendingContractApprovals,
          href: "/me/approvals",
        }
      : null,
    pendingSampleApprovals > 0
      ? {
          key: "samples",
          label: "寄样审批",
          count: pendingSampleApprovals,
          href: "/me/approvals",
        }
      : null,
    pendingShareApprovals > 0
      ? {
          key: "shares",
          label: "知识共享",
          count: pendingShareApprovals,
          href: "/knowledge?tab=scout",
        }
      : null,
    pendingNotifications > 0
      ? {
          key: "notifications",
          label: "我的通知",
          count: pendingNotifications,
          href: "/me/notifications",
        }
      : null,
    canReminder
      ? { key: "reminders", label: "提醒中心", count: pendingReminders, href: "/crm/reminders" }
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
        onClick={() => setOpen((current) => !current)}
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
