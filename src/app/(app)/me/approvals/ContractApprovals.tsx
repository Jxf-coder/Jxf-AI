"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { updateContractStatus } from "@/app/(app)/crm/contracts/actions";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { NoticeBar } from "@/components/ui/notice-bar";

export interface ContractApprovalItem {
  id: string;
  code: string;
  accountName: string;
  quoteCode: string;
  departmentName: string;
  salesName: string;
  totalAmount: string;
  currency: string;
  submittedAt: string;
}

/** 审批中心里的合同待审批：通过/驳回直接推进合同状态机 */
export function ContractApprovals({ contracts }: { contracts: ContractApprovalItem[] }) {
  const router = useRouter();
  const [notice, setNotice] = useState<{ kind: "info" | "error"; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ item: ContractApprovalItem; approve: boolean } | null>(null);
  const [reason, setReason] = useState("");

  async function decide(item: ContractApprovalItem, approve: boolean, note: string) {
    if (busyId) {
      return;
    }
    setBusyId(item.id);
    try {
      const result = await updateContractStatus(item.id, approve ? "approve" : "reject", note);
      setNotice({ kind: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        router.refresh();
      }
    } finally {
      setBusyId(null);
    }
  }

  if (contracts.length === 0 && !notice) {
    return null;
  }

  return (
    <div>
      {notice ? (
        <NoticeBar kind={notice.kind} onClose={() => setNotice(null)}>
          {notice.text}
        </NoticeBar>
      ) : null}

      {contracts.length > 0 ? (
        <section className="settings-group">
          <h2 className="settings-group-title">合同待审批（{contracts.length}）</h2>
          {contracts.map((item) => (
            <div className="settings-card" key={item.id}>
              <div className="settings-row">
                <span className="settings-label">合同</span>
                <div className="settings-value">
                  <span className="font-semibold">{item.code}</span>
                  <span className="perm-muted">
                    {" "}
                    · {item.accountName || "未命名客户"} · {item.departmentName || "未知部门"}
                  </span>
                </div>
              </div>
              <div className="settings-row">
                <span className="settings-label">金额 / 来源</span>
                <div className="settings-value">
                  {item.currency} {item.totalAmount}
                  {item.quoteCode ? <span className="perm-muted"> · 报价 {item.quoteCode}</span> : null}
                </div>
              </div>
              <div className="settings-row">
                <span className="settings-label">业务员 / 时间</span>
                <div className="settings-value">
                  {item.salesName || "—"}
                  <span className="perm-muted"> · {item.submittedAt}</span>
                </div>
              </div>
              <div className="settings-row">
                <span className="settings-label">操作</span>
                <div className="settings-value approval-actions">
                  <button
                    type="button"
                    className="button button-ghost"
                    onClick={() => {
                      setReason("");
                      setDialog({ item, approve: false });
                    }}
                    disabled={busyId !== null}
                  >
                    驳回
                  </button>
                  <button
                    type="button"
                    className="button"
                    onClick={() => {
                      setReason("");
                      setDialog({ item, approve: true });
                    }}
                    disabled={busyId !== null}
                  >
                    {busyId === item.id ? "处理中…" : "审批通过"}
                  </button>
                </div>
              </div>
            </div>
          ))}
        </section>
      ) : null}

      <ConfirmDialog
        open={dialog !== null}
        title={dialog?.approve ? "审批通过合同？" : "驳回合同"}
        description={
          dialog
            ? dialog.approve
              ? `通过后「${dialog.item.code}」进入已审批，可登记出货。`
              : `驳回后「${dialog.item.code}」退回草稿，业务员可修改后重新提交。`
            : ""
        }
        confirmLabel={dialog?.approve ? "确认通过" : "确认驳回"}
        danger={dialog ? !dialog.approve : false}
        pending={busyId !== null}
        confirmDisabled={Boolean(dialog && !dialog.approve && reason.trim().length === 0)}
        onConfirm={() => {
          if (!dialog) {
            return;
          }
          const current = dialog;
          setDialog(null);
          void decide(current.item, current.approve, reason);
        }}
        onCancel={() => setDialog(null)}
      >
        {dialog && !dialog.approve ? (
          <label className="confirm-field">
            驳回原因
            <textarea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={500}
              placeholder="必填，最多 500 字；业务员会在合同里看到"
            />
          </label>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
