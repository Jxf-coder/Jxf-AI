"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { decidePipelineGateAction } from "@/app/(app)/pipelines/actions";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast";
import { confirmField, input } from "@/components/knowledge/tokens";

export interface PipelineGateApprovalItem {
  id: string;
  pipelineName: string;
  stepTitle: string;
  departmentName: string;
  requesterName: string;
  requesterLevel: string;
  requestedAt: string;
}

/** 审批中心里的产线人工卡点：放行后由 runner 派发该步骤，驳回则整条运行停止 */
export function PipelineApprovals({ gates }: { gates: PipelineGateApprovalItem[] }) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ item: PipelineGateApprovalItem; approve: boolean } | null>(
    null,
  );
  const [note, setNote] = useState("");

  async function decide(item: PipelineGateApprovalItem, approve: boolean, reason: string) {
    if (busyId) {
      return;
    }
    setBusyId(item.id);
    try {
      const result = await decidePipelineGateAction(item.id, approve, reason);
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    } finally {
      setBusyId(null);
    }
  }

  if (gates.length === 0) {
    return null;
  }

  return (
    <div>
      <section className="settings-group">
        <h2 className="settings-group-title">产线卡点待审批（{gates.length}）</h2>
        {gates.map((item) => (
          <div className="settings-card" key={item.id}>
            <div className="settings-row">
              <span className="settings-label">产线 / 步骤</span>
              <div className="settings-value">
                <span className="font-semibold">{item.pipelineName}</span>
                <span className="perm-muted"> · {item.stepTitle}</span>
              </div>
            </div>
            <div className="settings-row">
              <span className="settings-label">发起人 / 部门</span>
              <div className="settings-value">
                {item.requesterName}
                <span className="perm-muted">
                  {" "}
                  · {item.requesterLevel} · {item.departmentName}
                </span>
              </div>
            </div>
            <div className="settings-row">
              <span className="settings-label">申请时间</span>
              <div className="settings-value perm-muted">{item.requestedAt}</div>
            </div>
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
                  {busyId === item.id ? "处理中…" : "放行"}
                </Button>
              </div>
            </div>
          </div>
        ))}
      </section>

      <ConfirmDialog
        open={dialog !== null}
        title={dialog?.approve ? "放行该产线步骤？" : "驳回该产线卡点"}
        description={
          dialog
            ? dialog.approve
              ? `放行后 runner 会派发「${dialog.item.stepTitle}」；派发仍使用产线发起人的权限。`
              : `驳回后「${dialog.item.pipelineName}」的本次运行立即停止，不会派发该步骤。`
            : ""
        }
        confirmLabel={dialog?.approve ? "确认放行" : "确认驳回"}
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
