"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { CheckCircle2, Eye, Paperclip, RotateCcw } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast";
import { EmptyState } from "@/components/knowledge/EmptyState";
import {
  actions,
  badge,
  card,
  headerRow,
  input,
  meta,
  pageSubtitle,
  pageTitle,
  pageWrap,
} from "@/components/knowledge/tokens";
import { tableStickyTd, tableStickyTh } from "@/components/knowledge/tokens";

import { updateContractStatus } from "../actions";
import { ContractEditorDrawer } from "../ContractEditorDrawer";

export interface ContractApprovalRow {
  id: string;
  code: string;
  contractDate: string;
  accountName: string;
  salesName: string;
  currency: string;
  exporter: string;
  totalAmount: string;
  shippingDeadline: string;
  portDestination: string;
  submittedAt: string;
  attachmentCount: number;
}

const TH =
  "whitespace-nowrap px-3 py-2.5 text-left text-[10.5px] font-semibold uppercase tracking-[0.08em] text-zinc-400";
const TD = "truncate px-3 py-2.5 text-[12px] text-zinc-700 tabular-nums";
const STICKY_HEAD = `${TH} ${tableStickyTh} text-right`;
const STICKY_CELL =
  `${tableStickyTd} px-2 py-2`;
const rowBtn =
  "inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1 text-[12px] font-medium transition-colors disabled:opacity-40";

function formatAmount(value: string): string {
  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? parsed.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : "0.00";
}

export function ContractApprovalsClient({ rows }: { rows: ContractApprovalRow[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [editor, setEditor] = useState<{ open: boolean; contractId: string | null }>({
    open: false,
    contractId: null,
  });
  const [rejectTarget, setRejectTarget] = useState<ContractApprovalRow | null>(null);
  const [rejectReason, setRejectReason] = useState("");

  function approve(row: ContractApprovalRow) {
    startTransition(async () => {
      const result = await updateContractStatus(row.id, "approve");
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    });
  }

  function reject() {
    if (!rejectTarget) {
      return;
    }
    const reason = rejectReason.trim();
    if (!reason) {
      toast("请填写退回原因", "error");
      return;
    }
    const target = rejectTarget;
    startTransition(async () => {
      const result = await updateContractStatus(target.id, "reject", reason);
      toast(result.message, result.ok ? "success" : "error");
      setRejectTarget(null);
      if (result.ok) {
        router.refresh();
      }
    });
  }

  return (
    <section className={pageWrap}>
      <div className={headerRow}>
        <div>
          <h1 className={pageTitle}>合同审批</h1>
          <p className={pageSubtitle}>仅显示待审批合同；可打开合同核对明细与条款后通过或退回。</p>
        </div>
        <div className={actions}>
          <span className={`${badge("warn")} tabular-nums`}>待审批 {rows.length}</span>
        </div>
      </div>

      <section className={`${card} mt-4`}>
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full min-w-[1000px] table-fixed border-collapse">
                <thead>
                  <tr className="border-b border-black/[0.06]">
                    <th className={`${TH} w-[150px]`}>合同号</th>
                    <th className={TH}>客户名称</th>
                    <th className={`${TH} w-[90px]`}>业务员</th>
                    <th className={`${TH} w-[105px]`}>签约日期</th>
                    <th className={`${TH} w-[60px]`}>币种</th>
                    <th className={`${TH} w-[130px]`}>出口公司</th>
                    <th className={`${TH} w-[110px]`}>金额</th>
                    <th className={`${TH} w-[110px]`}>装运期限</th>
                    <th className={`${TH} w-[100px]`}>目的口岸</th>
                    <th className={`${TH} w-[130px]`}>提交时间</th>
                    <th className={STICKY_HEAD}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="px-3 py-10">
                        <EmptyState>当前没有待审批合同。</EmptyState>
                      </td>
                    </tr>
                  ) : null}
                  {rows.map((row) => (
                    <tr
                      key={row.id}
                      className="group border-b border-black/[0.04] last:border-0 transition-colors hover:bg-apple-hover-tint"
                    >
                      <td className={TD}>
                        <button
                          type="button"
                          className="truncate text-left text-[13px] font-semibold text-zinc-900 transition-colors hover:text-apple-blue"
                          onClick={() => setEditor({ open: true, contractId: row.id })}
                        >
                          {row.code}
                        </button>
                      </td>
                      <td className={TD} title={row.accountName}>{row.accountName || "—"}</td>
                      <td className={TD}>{row.salesName || "—"}</td>
                      <td className={TD}>{row.contractDate}</td>
                      <td className={TD}>{row.currency}</td>
                      <td className={TD} title={row.exporter}>{row.exporter || "—"}</td>
                      <td className={`${TD} font-medium text-zinc-900`}>{formatAmount(row.totalAmount)}</td>
                      <td className={TD}>{row.shippingDeadline || "—"}</td>
                      <td className={TD}>{row.portDestination || "—"}</td>
                      <td className={TD}>{row.submittedAt || "—"}</td>
                      <td className={STICKY_CELL}>
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            className={`${rowBtn} bg-apple-canvas text-zinc-700 hover:bg-apple-hover-tint`}
                            onClick={() => setEditor({ open: true, contractId: row.id })}
                          >
                            <Eye className="h-3.5 w-3.5" />
                            查看
                          </button>
                          <button
                            type="button"
                            className={`${rowBtn} bg-apple-blue text-white hover:bg-apple-blue-hover`}
                            disabled={pending}
                            onClick={() => approve(row)}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            通过
                          </button>
                          <button
                            type="button"
                            className={`${rowBtn} bg-apple-canvas text-rose-600 hover:bg-rose-50`}
                            disabled={pending}
                            onClick={() => {
                              setRejectReason("");
                              setRejectTarget(row);
                            }}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            退回
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className={`${meta} mt-3 tabular-nums`}>按提交时间升序排列，最多显示 200 份。</p>
      </section>

      <ContractEditorDrawer
        open={editor.open}
        contractId={editor.contractId}
        canApprove
        onClose={() => setEditor({ open: false, contractId: null })}
        onSaved={() => {
          setEditor({ open: false, contractId: null });
          router.refresh();
        }}
      />

      <ConfirmDialog
        open={rejectTarget !== null}
        title="审批退回"
        description={
          rejectTarget
            ? `「${rejectTarget.code}」将退回修改中，业务员可修改后重新提交。请填写退回原因。`
            : ""
        }
        confirmLabel="确认退回"
        danger
        pending={pending}
        confirmDisabled={rejectReason.trim().length === 0}
        onCancel={() => {
          if (!pending) {
            setRejectTarget(null);
          }
        }}
        onConfirm={reject}
      >
        <textarea
          className={`${input} mt-3 min-h-[72px] resize-y`}
          maxLength={500}
          placeholder="填写退回原因（必填，最多 500 字）"
          value={rejectReason}
          onChange={(event) => setRejectReason(event.target.value)}
          disabled={pending}
        />
      </ConfirmDialog>
    </section>
  );
}
