"use client";

import { useEffect, useState } from "react";

import { History } from "lucide-react";

import { btnGhost, meta } from "@/components/knowledge/tokens";
import { Modal } from "@/components/ui/modal";
import { SkeletonGroup } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";

import { loadQuoteRevisions } from "./form-actions";
import type { QuoteRevisionSummary } from "./types";

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString("zh-CN", { hour12: false });
}

export function QuoteHistoryModal({
  open,
  quoteId,
  quoteCode,
  onClose,
}: {
  open: boolean;
  quoteId: string;
  quoteCode: string;
  onClose: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [revisions, setRevisions] = useState<QuoteRevisionSummary[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    setExpanded(null);
    (async () => {
      try {
        const loaded = await loadQuoteRevisions(quoteId);
        if (!cancelled) {
          setRevisions(loaded);
        }
      } catch (error) {
        if (!cancelled) {
          toast(error instanceof Error ? error.message : "加载版本历史失败", "error");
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
  }, [open, quoteId]);

  return (
    <Modal
      open={open}
      title={`版本历史 · ${quoteCode}`}
      description="已发送后每次保存都会留存旧版本快照"
      onClose={onClose}
      footer={
        <button type="button" className={btnGhost} onClick={onClose}>
          关闭
        </button>
      }
    >
      {loading ? (
        <SkeletonGroup label="正在加载版本历史" className="space-y-2">
          {Array.from({ length: 4 }).map((_, index) => (
            <span key={index} className="block h-12 rounded-xl bg-black/[0.05]" />
          ))}
        </SkeletonGroup>
      ) : revisions.length === 0 ? (
        <p className="rounded-2xl bg-apple-canvas px-4 py-6 text-center text-[12px] text-zinc-500">
          还没有历史版本。报价发出后再次修改并保存时，会自动生成旧版本快照。
        </p>
      ) : (
        <ul className="space-y-2">
          {revisions.map((revision) => {
            const openItem = expanded === revision.id;
            return (
              <li key={revision.id} className="rounded-2xl border border-black/[0.06]">
                <button
                  type="button"
                  className="flex w-full flex-wrap items-center gap-2 px-3.5 py-3 text-left transition-colors hover:bg-apple-canvas/60"
                  onClick={() => setExpanded(openItem ? null : revision.id)}
                >
                  <History className="h-4 w-4 text-zinc-400" />
                  <span className="text-[13px] font-semibold text-zinc-900">V{revision.revisionNo}</span>
                  <span className="text-[11px] text-zinc-500">{formatTime(revision.createdAt)}</span>
                  <span className="text-[11px] text-zinc-500">{revision.createdByName || "—"}</span>
                  <span className="ml-auto text-[12px] tabular-nums text-zinc-700">
                    {revision.currency} {revision.totalAmount}
                  </span>
                  <span className={`${meta}`}>{revision.itemCount} 行</span>
                </button>
                {openItem ? (
                  <div className="border-t border-black/[0.04] px-3.5 py-3">
                    <div className="mb-2 grid gap-1 text-[11px] text-zinc-500 sm:grid-cols-3">
                      <span>报价日期：{revision.quoteDate || "—"}</span>
                      <span>有效期：{revision.validUntil || "—"}</span>
                      <span>状态：{revision.status || "—"}</span>
                    </div>
                    <div className="overflow-x-auto rounded-xl border border-black/[0.06]">
                      <table className="w-full min-w-[560px] table-fixed border-collapse text-[11.5px]">
                        <thead>
                          <tr className="bg-apple-canvas text-left text-zinc-500">
                            <th className="w-10 px-2 py-1.5 font-medium">#</th>
                            <th className="w-[110px] px-2 py-1.5 font-medium">产品代码</th>
                            <th className="px-2 py-1.5 font-medium">品名 / 规格</th>
                            <th className="w-16 px-2 py-1.5 font-medium">单位</th>
                            <th className="w-20 px-2 py-1.5 text-right font-medium">数量</th>
                            <th className="w-20 px-2 py-1.5 text-right font-medium">单价</th>
                            <th className="w-24 px-2 py-1.5 text-right font-medium">金额</th>
                          </tr>
                        </thead>
                        <tbody>
                          {revision.items.map((item) => (
                            <tr key={`${revision.id}-${item.lineNo}`} className="border-t border-black/[0.04]">
                              <td className="px-2 py-1.5 text-zinc-400">{item.lineNo}</td>
                              <td className="truncate px-2 py-1.5">{item.productCode || "—"}</td>
                              <td className="px-2 py-1.5">
                                <span className="block truncate">{item.nameCn || "—"}</span>
                                {item.specCn ? (
                                  <span className="block truncate text-[10.5px] text-zinc-400">{item.specCn}</span>
                                ) : null}
                              </td>
                              <td className="px-2 py-1.5">{item.unit || "—"}</td>
                              <td className="px-2 py-1.5 text-right tabular-nums">{item.qty}</td>
                              <td className="px-2 py-1.5 text-right tabular-nums">{item.unitPrice}</td>
                              <td className="px-2 py-1.5 text-right tabular-nums">{item.amount}</td>
                            </tr>
                          ))}
                          {revision.items.length === 0 ? (
                            <tr>
                              <td colSpan={7} className="px-2 py-4 text-center text-zinc-400">
                                该版本没有明细快照
                              </td>
                            </tr>
                          ) : null}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}
