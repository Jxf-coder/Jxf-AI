"use client";

import { useEffect, useState } from "react";

import { badge, meta, type Tone } from "@/components/knowledge/tokens";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import type { PipelineRunDetailView, PipelineRunStatus } from "@/lib/pipelines";

import { getPipelineRunDetailAction } from "./actions";

const STATUS_LABEL: Record<PipelineRunStatus, string> = {
  running: "执行中",
  waiting_review: "待验收",
  done: "已完成",
  partial: "有失败",
  blocked: "待审批",
};

const WORK_ITEM_LABEL: Record<string, string> = {
  draft: "草稿",
  queued: "排队中",
  running: "执行中",
  waiting_review: "待验收",
  done: "已完成",
  failed: "失败",
  cancelled: "已取消",
  returned: "已退回",
};

const GATE_LABEL: Record<string, string> = {
  pending: "待审批",
  approved: "已放行",
  rejected: "已驳回",
  expired: "已过期",
};

const TRIGGER_LABEL: Record<string, string> = {
  manual: "手动",
  schedule: "定时",
  webhook: "Webhook",
  event: "事件",
};

function formatTime(value: string | null): string {
  return value ? `${value.slice(0, 19).replace("T", " ")} UTC` : "—";
}

function stepTone(status: string | null): Tone {
  if (status === "done") {
    return "ok";
  }
  if (status === "waiting_review") {
    return "warn";
  }
  if (status === "failed" || status === "cancelled" || status === "returned") {
    return "error";
  }
  if (status === "queued" || status === "running") {
    return "blue";
  }
  return "muted";
}

/** 运行详情：参数快照、逐步状态、卡点、重试与产物 */
export function PipelineRunDetailDialog({
  runId,
  onClose,
}: {
  runId: string | null;
  onClose: () => void;
}) {
  const [detail, setDetail] = useState<PipelineRunDetailView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!runId) {
      setDetail(null);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDetail(null);
    void getPipelineRunDetailAction(runId)
      .then((result) => {
        if (cancelled) {
          return;
        }
        if (result.ok && result.detail) {
          setDetail(result.detail);
        } else {
          setError(result.message || "运行详情加载失败");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [runId]);

  return (
    <Modal
      open={runId !== null}
      title={detail ? `运行详情 · ${detail.pipelineName}` : "运行详情"}
      description={detail ? formatTime(detail.createdAt) : undefined}
      onClose={onClose}
      footer={
        <Button variant="ghost" onClick={onClose}>
          关闭
        </Button>
      }
    >
      {loading ? <p className={meta}>加载中…</p> : null}
      {error ? <Alert tone="error">{error}</Alert> : null}
      {detail ? (
        <div className="grid gap-4">
          <div className="grid gap-1.5 text-[12px] text-zinc-600">
            <div className="flex flex-wrap items-center gap-2">
              <span className={badge(detail.status === "done" ? "ok" : detail.status === "partial" ? "error" : "warn")}>
                {STATUS_LABEL[detail.status]}
              </span>
              <span className={badge()}>{TRIGGER_LABEL[detail.triggerKind] ?? detail.triggerKind}</span>
              {detail.isPreview ? <span className={badge("warn")}>试跑</span> : null}
              {detail.triggerRef ? <span className={meta}>{detail.triggerRef.slice(0, 40)}</span> : null}
            </div>
            <p>
              失败步骤：{detail.failedStep ?? "—"} · 结束时间：{formatTime(detail.finishedAt)}
            </p>
            {detail.skippedSteps.length > 0 ? <p>跳过：{detail.skippedSteps.join("、")}</p> : null}
            <p>
              运行参数：
              <code className="ml-1 break-all text-[11px]">
                {Object.keys(detail.params).length > 0 ? JSON.stringify(detail.params) : "—"}
              </code>
            </p>
          </div>

          <div className="grid gap-2">
            {detail.steps.map((step) => (
              <div
                key={step.index}
                className="rounded-xl border border-hairline bg-white px-3 py-2.5"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[12px] font-medium text-zinc-900">
                    {step.index + 1}. {step.title}
                  </span>
                  <span className={badge(stepTone(step.workItemStatus))}>
                    {step.workItemStatus ? WORK_ITEM_LABEL[step.workItemStatus] ?? step.workItemStatus : "未派发"}
                  </span>
                  {step.gate === "manual" ? <span className={badge("warn")}>人工卡点</span> : null}
                  {step.gateStatus ? (
                    <span className={badge(step.gateStatus === "approved" ? "ok" : step.gateStatus === "rejected" ? "error" : "warn")}>
                      {GATE_LABEL[step.gateStatus] ?? step.gateStatus}
                    </span>
                  ) : null}
                  {step.attempts > 0 ? <span className={badge()}>重试 {step.attempts} 次</span> : null}
                  {step.skipped ? <span className={badge("muted")}>已跳过</span> : null}
                </div>
                <p className={`${meta} mt-1`}>
                  {step.aiEmployeeName}
                  {step.onFailure === "retry"
                    ? ` · 失败重试，最多 ${step.maxAttempts} 次`
                    : step.onFailure === "continue"
                      ? " · 失败跳过"
                      : " · 失败停止"}
                </p>
                {step.gateNote ? <p className={`${meta} mt-1`}>审批备注：{step.gateNote}</p> : null}
                {step.deliverable ? (
                  <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-apple-canvas p-2 text-[11px] text-zinc-700">
                    {step.deliverable}
                  </pre>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
