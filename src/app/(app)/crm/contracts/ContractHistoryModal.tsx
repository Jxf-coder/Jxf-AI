"use client";

import { useEffect, useState } from "react";

import { History } from "lucide-react";

import { btnGhost } from "@/components/knowledge/tokens";
import { Modal } from "@/components/ui/modal";
import { SkeletonGroup } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";

import { loadContractAudit, loadContractRevisions } from "./form-actions";
import type { ContractAuditItem, ContractRevisionItem } from "./types";

const STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  revising: "修改中",
  pending_approval: "待审批",
  approved: "已审批",
  rejected: "审批退回",
  shipping: "出货中",
  completed: "已完成",
  cancelled: "作废",
  archived: "已归档",
};

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString("zh-CN", { hour12: false });
}

export function ContractHistoryModal({
  open,
  contractId,
  contractCode,
  onClose,
}: {
  open: boolean;
  contractId: string;
  contractCode: string;
  onClose: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [events, setEvents] = useState<ContractAuditItem[]>([]);
  const [revisions, setRevisions] = useState<ContractRevisionItem[]>([]);
  const [tab, setTab] = useState<"audit" | "revisions">("audit");

  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const [loadedEvents, loadedRevisions] = await Promise.all([
          loadContractAudit(contractId),
          loadContractRevisions(contractId),
        ]);
        if (!cancelled) {
          setEvents(loadedEvents);
          setRevisions(loadedRevisions);
        }
      } catch (error) {
        if (!cancelled) {
          toast(error instanceof Error ? error.message : "加载修改历史失败", "error");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, contractId]);

  return (
    <Modal
      open={open}
      title={`修改历史 · ${contractCode}`}
      description="合同创建、审批、出货、文件与状态变更记录，以及每次保存的版本快照"
      onClose={onClose}
      footer={
        <button type="button" className={btnGhost} onClick={onClose}>
          关闭
        </button>
      }
    >
      <div className="mb-3 flex items-center gap-1">
        {[
          { key: "audit" as const, label: `操作记录 ${events.length}` },
          { key: "revisions" as const, label: `版本快照 ${revisions.length}` },
        ].map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setTab(item.key)}
            className={`rounded-lg px-3 py-1 text-[12px] transition-colors ${
              tab === item.key ? "bg-apple-blue/10 font-medium text-apple-blue" : "text-zinc-500 hover:bg-black/[0.04]"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {loading ? (
        <SkeletonGroup label="正在加载修改历史" className="space-y-2">
          {Array.from({ length: 5 }).map((_, index) => (
            <span key={index} className="block h-12 rounded-xl bg-black/[0.05]" />
          ))}
        </SkeletonGroup>
      ) : tab === "audit" ? (
        events.length === 0 ? (
          <p className="rounded-2xl bg-apple-canvas px-4 py-6 text-center text-[12px] text-zinc-500">
            还没有修改记录。
          </p>
        ) : (
          <ol className="relative space-y-2 border-l border-black/[0.08] pl-4">
            {events.map((event) => (
              <li key={event.id} className="relative">
                <span className="absolute -left-[21px] top-2 h-2 w-2 rounded-full bg-apple-blue" />
                <div className="rounded-xl border border-black/[0.06] px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2 text-[12px]">
                    <History className="h-3.5 w-3.5 text-zinc-400" />
                    <span className="font-medium text-zinc-900">{event.actionLabel}</span>
                    <span className="text-[11px] text-zinc-500">{formatTime(event.createdAt)}</span>
                    <span className="text-[11px] text-zinc-500">{event.actorName}</span>
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )
      ) : revisions.length === 0 ? (
        <p className="rounded-2xl bg-apple-canvas px-4 py-6 text-center text-[12px] text-zinc-500">
          还没有版本快照。首次保存已提交过的合同后会生成。
        </p>
      ) : (
        <ol className="space-y-2">
          {revisions.map((revision) => (
            <li key={revision.id} className="rounded-xl border border-black/[0.06] px-3 py-2">
              <div className="flex flex-wrap items-center gap-2 text-[12px]">
                <span className="font-medium text-zinc-900">第 {revision.revisionNo} 版</span>
                <span className="text-[11px] text-zinc-500">
                  {STATUS_LABEL[revision.status] ?? (revision.status || "—")}
                </span>
                <span className="text-[11px] text-zinc-500">
                  {revision.itemCount} 个明细 · {revision.currency} {Number(revision.totalAmount).toFixed(2)}
                </span>
                <span className="ml-auto text-[11px] text-zinc-500">
                  {revision.createdByName} · {formatTime(revision.createdAt)}
                </span>
              </div>
            </li>
          ))}
        </ol>
      )}
    </Modal>
  );
}
