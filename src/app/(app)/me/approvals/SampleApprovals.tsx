"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { decideSampleShipmentApproval } from "@/app/(app)/crm/samples/approval-actions";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast";
import { confirmField, input } from "@/components/knowledge/tokens";
import {
  REJECT_REASON_MAX_LENGTH,
  REJECT_REASON_REQUIRED_MESSAGE,
  isRejectReasonFilled,
} from "@/lib/crm/approval-reason";
import { SAMPLE_TARGET_LABEL, type SampleShipmentTarget } from "@/app/(app)/crm/samples/types";

export interface SampleApprovalItem {
  id: string;
  code: string;
  targetType: string;
  counterparty: string;
  submitterName: string;
  submitterLevel: string;
  submittedAt: string;
}

/** 审批中心里的寄样待审批：通过/驳回后结果会通知提交人 */
export function SampleApprovals({ shipments }: { shipments: SampleApprovalItem[] }) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ item: SampleApprovalItem; approve: boolean } | null>(null);
  const [reason, setReason] = useState("");

  async function decide(item: SampleApprovalItem, approve: boolean, note: string) {
    if (busyId) {
      return;
    }
    setBusyId(item.id);
    try {
      const result = await decideSampleShipmentApproval(item.id, approve, note);
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    } finally {
      setBusyId(null);
    }
  }

  if (shipments.length === 0) {
    return null;
  }

  return (
    <div>
      <section className="settings-group">
        <h2 className="settings-group-title">寄样待审批（{shipments.length}）</h2>
        {shipments.map((item) => (
          <div className="settings-card" key={item.id}>
            <div className="settings-row">
              <span className="settings-label">寄样单</span>
              <div className="settings-value">
                <span className="font-semibold">{item.code}</span>
                <span className="perm-muted">
                  {" "}
                  · {SAMPLE_TARGET_LABEL[item.targetType as SampleShipmentTarget] ?? item.targetType}
                  {item.counterparty ? ` · ${item.counterparty}` : ""}
                </span>
              </div>
            </div>
            <div className="settings-row">
              <span className="settings-label">提交人 / 时间</span>
              <div className="settings-value">
                {item.submitterName}
                <span className="perm-muted">
                  {" "}
                  · {item.submitterLevel} · {item.submittedAt}
                </span>
              </div>
            </div>
            <div className="settings-row">
              <span className="settings-label">操作</span>
              <div className="settings-value approval-actions">
                <Button
                  variant="ghost"
                  onClick={() => {
                    setReason("");
                    setDialog({ item, approve: false });
                  }}
                  disabled={busyId !== null}
                >
                  驳回
                </Button>
                <Button
                  onClick={() => {
                    setReason("");
                    setDialog({ item, approve: true });
                  }}
                  disabled={busyId !== null}
                >
                  {busyId === item.id ? "处理中…" : "审批通过"}
                </Button>
              </div>
            </div>
          </div>
        ))}
      </section>

      <ConfirmDialog
        open={dialog !== null}
        title={dialog?.approve ? "审批通过寄样单？" : "驳回寄样单"}
        description={
          dialog
            ? dialog.approve
              ? `通过后「${dialog.item.code}」可进入寄出流程，提交人会收到通知。`
              : `驳回后「${dialog.item.code}」回到可编辑状态，提交人会收到驳回原因。`
            : ""
        }
        confirmLabel={dialog?.approve ? "确认通过" : "确认驳回"}
        danger={dialog ? !dialog.approve : false}
        pending={busyId !== null}
        confirmDisabled={Boolean(dialog && !dialog.approve && !isRejectReasonFilled(reason))}
        onConfirm={() => {
          if (!dialog) {
            return;
          }
          const current = dialog;
          if (!current.approve && !isRejectReasonFilled(reason)) {
            return;
          }
          setDialog(null);
          void decide(current.item, current.approve, reason);
        }}
        onCancel={() => setDialog(null)}
      >
        {dialog && !dialog.approve ? (
          <>
            <label className={confirmField}>
              驳回原因
              <textarea
                className={input}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={REJECT_REASON_MAX_LENGTH}
                placeholder="必填，最多 200 字；提交人会在通知与寄样单里看到"
              />
            </label>
            {isRejectReasonFilled(reason) ? null : (
              <Alert variant="inline" tone="warning">
                {REJECT_REASON_REQUIRED_MESSAGE}
              </Alert>
            )}
          </>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
