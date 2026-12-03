"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { EmptyState } from "@/components/knowledge/EmptyState";
import { toast } from "@/components/ui/toast";
import {
  actions,
  badge,
  btnBlue,
  btnGhost,
  card,
  cardDesc,
  cardHead,
  cardTitle,
  meta,
} from "@/components/knowledge/tokens";
import type { HandoffApprovalView } from "@/lib/team/delegation";

import { decideHandoffAction } from "./actions";

const TIME_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** 待交接：只列当前用户可审批的 pending 交接 */
export function HandoffInbox({ items }: { items: HandoffApprovalView[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busyId, setBusyId] = useState<string | null>(null);

  function decide(item: HandoffApprovalView, decision: "approve" | "reject") {
    setBusyId(item.workItemId);
    startTransition(async () => {
      const result = await decideHandoffAction(item.workItemId, decision);
      toast(result.message, result.ok ? "success" : "error");
      setBusyId(null);
      if (result.ok) {
        router.refresh();
      }
    });
  }

  return (
    <section className={card}>
      <div className={cardHead}>
        <h2 className={cardTitle}>待交接</h2>
        <span className={meta}>待审批 {items.length} 项</span>
      </div>
      <p className={cardDesc}>
        交接批准后会在目标员工下生成子工作项并派发；驳回不会建子项。审批权限为 L1 / L2 / 原派发人。
      </p>
      {items.length === 0 ? (
        <EmptyState>当前没有需要你处理的交接。</EmptyState>
      ) : (
        <ul className="grid list-none gap-2 p-0">
          {items.map((item) => (
            <li key={item.workItemId} className="rounded-xl border border-hairline bg-white px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate text-[13px] font-medium text-zinc-900">{item.title}</span>
                <span className={badge("warn")}>待审批</span>
                <span className={`${meta} ml-auto`}>
                  {TIME_FORMAT.format(new Date(item.createdAt))}
                </span>
              </div>
              <p className={`${meta} mt-1`}>
                {item.sourceEmployeeName ?? "已移除员工"} →{" "}
                {item.targetEmployeeName ?? "已移除员工"}
                {item.departmentName ? ` · ${item.departmentName}` : ""}
                {item.assignedByName ? ` · 发起 ${item.assignedByName}` : ""}
              </p>
              {item.note ? <p className={`${meta} mt-1`}>{item.note}</p> : null}
              <div className={actions}>
                <button
                  type="button"
                  className={btnBlue}
                  disabled={pending || busyId === item.workItemId}
                  onClick={() => decide(item, "approve")}
                >
                  {busyId === item.workItemId ? "处理中…" : "批准交接"}
                </button>
                <button
                  type="button"
                  className={btnGhost}
                  disabled={pending || busyId === item.workItemId}
                  onClick={() => decide(item, "reject")}
                >
                  驳回
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
