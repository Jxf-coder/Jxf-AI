"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import {
  badge,
  bodyText,
  card,
  emptyState,
  headerRow,
  linkBtn,
  meta,
  pageSubtitle,
  pageTitle,
} from "@/components/knowledge/tokens";

import { markAllNotificationsRead, markNotificationRead } from "./actions";

export interface NotificationItem {
  id: string;
  title: string;
  body: string;
  path: string | null;
  unread: boolean;
  createdAt: string;
}

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString("zh-CN", { hour12: false });
}

/** 我的通知：审批结果等站内消息，支持单条 / 全部标为已读 */
export function NotificationsClient({
  items,
  unread,
}: {
  items: NotificationItem[];
  unread: number;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);

  async function markRead(id: string) {
    if (busy) {
      return;
    }
    setBusy(id);
    try {
      const result = await markNotificationRead(id);
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      router.refresh();
    } finally {
      setBusy(null);
    }
  }

  async function markAll() {
    if (busy) {
      return;
    }
    setBusy("all");
    try {
      const result = await markAllNotificationsRead();
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      toast("已全部标为已读", "success");
      router.refresh();
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <div className={headerRow}>
        <div>
          <h1 className={pageTitle}>我的通知</h1>
          <p className={pageSubtitle}>
            报价单、合同、寄样单的审批结果会集中推送到这里，只展示与你本人相关的通知。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className={badge(unread > 0 ? "warn" : "muted")}>
            {unread > 0 ? `${unread} 条未读` : "全部已读"}
          </span>
          <Button
            variant="secondary"
            onClick={markAll}
            disabled={busy !== null || unread === 0}
          >
            {busy === "all" ? "处理中…" : "全部标为已读"}
          </Button>
        </div>
      </div>

      <div className="mt-6">
        {items.length === 0 ? (
          <div className={emptyState}>
            暂时没有通知。报价单、合同、寄样单的审批结果会出现在这里。
          </div>
        ) : (
          items.map((item) => (
            <article key={item.id} className={card}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-[14px] font-semibold tracking-tight text-zinc-900">
                      {item.title}
                    </h2>
                    {item.unread ? <span className={badge("warn")}>未读</span> : null}
                  </div>
                  <p className={`${meta} mt-1`}>{formatTime(item.createdAt)}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {item.path ? (
                    <Link href={item.path} className={linkBtn}>
                      查看单据
                    </Link>
                  ) : null}
                  {item.unread ? (
                    <Button
                      variant="ghost"
                      onClick={() => markRead(item.id)}
                      disabled={busy !== null}
                    >
                      {busy === item.id ? "处理中…" : "标为已读"}
                    </Button>
                  ) : null}
                </div>
              </div>
              {item.body ? <p className={`${bodyText} mt-3`}>{item.body}</p> : null}
            </article>
          ))
        )}
      </div>
    </div>
  );
}
