"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { decideHandoffAction } from "@/app/(app)/ai-employees/actions";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast";
import { confirmField, input } from "@/components/knowledge/tokens";
import type { HandoffApprovalView } from "@/lib/team/delegation";

/** 审批中心里的工作交接：批准后按来源部门建子项并派发，驳回不建子项 */
export function HandoffApprovals({ items }: { items: HandoffApprovalView[] }) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ item: HandoffApprovalView; approve: boolean } | null>(
    null,
  );
  const [note, setNote] = useState("");

  async function decide(item: HandoffApprovalView, approve: boolean, reason: string) {
    if (busyId) {
      return;
    }
    setBusyId(item.workItemId);
    try {
      const result = await decideHandoffAction(
        item.workItemId,
        approve ? "approve" : "reject",
        reason,
      );
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    } finally {
      setBusyId(null);
    }
  }

  if (items.length === 0) {
    return null;
  }

  return (
    <div>
      <section className="settings-group">
        <h2 className="settings-group-title">工作交接待审批（{items.length}）</h2>
        {items.map((item) => (
          <div className="settings-card" key={item.workItemId}>
            <div className="settings-row">
              <span className="settings-label">工作项</span>
              <div className="settings-value">
                <span className="font-semibold">{item.title}</span>
                <span className="perm-muted"> · {item.departmentName ?? "未知部门"}</span>
              </div>
            </div>
            <div className="settings-row">
              <span className="settings-label">交接方向</span>
              <div className="settings-value">
                {item.sourceEmployeeName ?? "已移除员工"}
                <span className="perm-muted"> → </span>
                {item.targetEmployeeName ?? "已移除员工"}
              </div>
            </div>
            <div className="settings-row">
              <span className="settings-label">发起人</span>
              <div className="settings-value perm-muted">
                {item.assignedByName ?? "未知"} · {item.createdAt.slice(0, 16).replace("T", " ")}
              </div>
            </div>
            {item.note ? (
              <div className="settings-row">
                <span className="settings-label">交接说明</span>
                <div className="settings-value perm-muted">{item.note}</div>
              </div>
            ) : null}
            <div className="settings-row">
              <span className="settings-label">操作</span>
              <div className="settings-value approval-actions">
                <Button
                  variant="ghost"
                  onClick={() => {
                    setNote("");
                    setDialog({ item, approve: false });
                  }}
                  disabled={busyId !== null}
                >
                  驳回
                </Button>
                <Button
                  onClick={() => {
                    setNote("");
                    setDialog({ item, approve: true });
                  }}
                  disabled={busyId !== null}
                >
                  {busyId === item.workItemId ? "处理中…" : "批准交接"}
                </Button>
              </div>
            </div>
          </div>
        ))}
      </section>

      <ConfirmDialog
        open={dialog !== null}
        title={dialog?.approve ? "批准这次工作交接？" : "驳回这次工作交接"}
        description={
          dialog
            ? dialog.approve
              ? `批准后会在「${dialog.item.targetEmployeeName ?? "目标员工"}」下生成子工作项并派发。`
              : "驳回后不会生成子工作项，来源工作项保持已完成状态。"
            : ""
        }
        confirmLabel={dialog?.approve ? "确认批准" : "确认驳回"}
        danger={dialog ? !dialog.approve : false}
        pending={busyId !== null}
        onConfirm={() => {
          if (!dialog) {
            return;
          }
          const current = dialog;
          setDialog(null);
          void decide(current.item, current.approve, note);
        }}
        onCancel={() => setDialog(null)}
      >
        <label className={confirmField}>
          {dialog?.approve ? "备注" : "驳回说明"}
          <textarea
            className={input}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            maxLength={500}
            placeholder="选填，最多 500 字"
          />
        </label>
      </ConfirmDialog>
    </div>
  );
}
