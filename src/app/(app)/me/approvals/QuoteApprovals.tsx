"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useLiveRefresh } from "@/lib/hooks/use-live-refresh";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonClassName } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast";
import { confirmField, input } from "@/components/knowledge/tokens";
import {
  REJECT_REASON_MAX_LENGTH,
  REJECT_REASON_REQUIRED_MESSAGE,
  isRejectReasonFilled,
} from "@/lib/crm/approval-reason";

import { decideQuoteApproval } from "@/app/(app)/crm/quotes/approval-actions";

export interface QuoteApprovalItem {
  id: string;
  code: string;
  accountName: string;
  departmentName: string;
  submitterName: string;
  submitterLevel: string;
  totalAmount: string;
  currency: string;
  submittedAt: string;
}

function formatAmount(value: string): string {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return "0.00";
  }
  return parsed.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** 审批中心里的报价单：L2 批 L3、L1 批 L2，与报价抽屉里的审批同源 */
export function QuoteApprovals({ requests }: { requests: QuoteApprovalItem[] }) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ item: QuoteApprovalItem; approve: boolean } | null>(null);
  const [note, setNote] = useState("");
  useLiveRefresh(() => router.refresh());

  async function decide(item: QuoteApprovalItem, approve: boolean, decisionNote: string) {
    if (busyId) {
      return;
    }
    setBusyId(item.id);
    try {
      const result = await decideQuoteApproval(item.id, approve, decisionNote);
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    } finally {
      setBusyId(null);
    }
  }

  const dialogDescription = dialog
    ? dialog.approve
      ? `通过后「${dialog.item.code}」审批状态变为已通过，业务员即可发送邮件。`
      : `驳回后「${dialog.item.code}」回到已驳回状态，业务员修改后可重新提交审批。`
    : "";

  // 处理完最后一条后列表会被刷新清空
  if (requests.length === 0) {
    return null;
  }

  return (
    <div>
      {requests.length > 0 ? (
        <section className="settings-group">
          <h2 className="settings-group-title">报价审批（{requests.length}）</h2>
          {requests.map((item) => (
            <div className="settings-card" key={item.id}>
              <div className="settings-row">
                <span className="settings-label">报价单</span>
                <div className="settings-value">
                  <Link className="link-action" href={`/crm/quotes?q=${encodeURIComponent(item.code)}`}>
                    {item.code}
                  </Link>
                  <span className="perm-muted">
                    {" "}
                    · {item.accountName} · {item.departmentName}
                  </span>
                </div>
              </div>
              <div className="settings-row">
                <span className="settings-label">金额</span>
                <div className="settings-value tabular-nums">
                  {formatAmount(item.totalAmount)} {item.currency}
                </div>
              </div>
              <div className="settings-row">
                <span className="settings-label">申请人</span>
                <div className="settings-value">
                  {item.submitterName}
                  <Badge className={`level-${item.submitterLevel.toLowerCase()}`}>
                    {item.submitterLevel}
                  </Badge>
                  <span className="perm-muted"> · {item.submittedAt}</span>
                </div>
              </div>
              <div className="settings-row">
                <span className="settings-label">操作</span>
                <div className="settings-value approval-actions">
                  <Link
                    className={buttonClassName("ghost")}
                    href={`/crm/quotes?q=${encodeURIComponent(item.code)}`}
                  >
                    查看报价
                  </Link>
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
                    {busyId === item.id ? "处理中…" : "审批通过"}
                  </Button>
                </div>
              </div>
            </div>
          ))}
        </section>
      ) : null}

      <ConfirmDialog
        open={dialog !== null}
        title={dialog?.approve ? "通过报价审批？" : "驳回报价审批"}
        description={dialogDescription}
        confirmLabel={dialog?.approve ? "确认通过" : "确认驳回"}
        danger={dialog ? !dialog.approve : false}
        pending={busyId !== null}
        confirmDisabled={Boolean(dialog && !dialog.approve && !isRejectReasonFilled(note))}
        onConfirm={() => {
          if (!dialog) {
            return;
          }
          const current = dialog;
          if (!current.approve && !isRejectReasonFilled(note)) {
            return;
          }
          setDialog(null);
          void decide(current.item, current.approve, note);
        }}
        onCancel={() => setDialog(null)}
      >
        {dialog && !dialog.approve ? (
          <>
            <label className={confirmField}>
              驳回原因
              <textarea
                className={input}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                maxLength={REJECT_REASON_MAX_LENGTH}
                placeholder="必填，最多 200 字"
              />
            </label>
            {isRejectReasonFilled(note) ? null : (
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
