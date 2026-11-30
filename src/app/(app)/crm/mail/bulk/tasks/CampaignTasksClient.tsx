"use client";

import { useState, useTransition } from "react";

import { useRouter } from "next/navigation";

import { AlertCircle, CheckCircle2, Clock, Copy, Loader2, Pause, Play, RotateCcw } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Modal } from "@/components/ui/modal";
import { toast } from "@/components/ui/toast";
import { badge, btnBlue, btnGhost, fieldLabel, linkBtn, meta } from "@/components/knowledge/tokens";
import { EmptyState } from "@/components/knowledge/EmptyState";

import {
  cancelMailCampaign,
  listMailCampaignFailures,
  pauseMailCampaign,
  resumeMailCampaign,
  retryFailedMailRecipients,
} from "../actions";

export interface CampaignTaskSummary {
  campaigns: number;
  total: number;
  sent: number;
  failed: number;
  skipped: number;
  replies: number;
  replyRate: number;
}

export interface CampaignTaskItem {
  id: string;
  subject: string;
  status: string;
  creatorName: string;
  total: number;
  sent: number;
  failed: number;
  skipped: number;
  pending: number;
  replies: number;
  replyRate: number;
  accountEmails: string[];
  intervalSeconds: number;
  scheduledAt: string | null;
  createdAt: string;
  finishedAt: string | null;
  lastError: string;
}

interface FailureItem {
  email: string;
  status: string;
  reason: string;
  attempts: number;
}

const STATUS_META: Record<string, { label: string; tone: "ok" | "warn" | "error" | "blue" | "muted" }> = {
  pending: { label: "待发送", tone: "blue" },
  running: { label: "发送中", tone: "blue" },
  paused: { label: "已暂停", tone: "warn" },
  done: { label: "已完成", tone: "ok" },
  cancelled: { label: "已取消", tone: "muted" },
};

function percent(value: number): string {
  return `${(value * 100).toFixed(value >= 0.1 ? 0 : 1)}%`;
}

/** 固定时区：服务端与浏览器输出一致，避免列表时间造成水合不一致 */
function formatTime(value: string | null): string {
  if (!value) {
    return "—";
  }
  return new Date(value).toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" });
}

function SummaryCard({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: "ok" | "error" | "muted" | "blue" | "warn";
}) {
  const valueTone =
    tone === "ok"
      ? "text-emerald-600"
      : tone === "error"
        ? "text-rose-600"
        : tone === "blue"
          ? "text-apple-blue"
          : tone === "warn"
            ? "text-amber-600"
            : "text-zinc-900";
  return (
    <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card">
      <p className="text-[11px] font-medium text-zinc-500">{label}</p>
      <p className={`mt-1 text-[20px] font-semibold tabular-nums tracking-tight ${valueTone}`}>{value}</p>
      {hint ? <p className="mt-0.5 text-[11px] tabular-nums text-zinc-400">{hint}</p> : null}
    </div>
  );
}

/**
 * 群发任务记录：顶部整体汇总 + 单批次明细。
 * 不做追踪像素；回复数按「发出后同一收件地址回信」统计，语义见页面说明。
 */
export function CampaignTasksClient({
  summary,
  items,
  rangeLabel,
}: {
  summary: CampaignTaskSummary;
  items: CampaignTaskItem[];
  rangeLabel: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busyId, setBusyId] = useState("");
  const [cancelTarget, setCancelTarget] = useState<CampaignTaskItem | null>(null);
  const [failureTarget, setFailureTarget] = useState<CampaignTaskItem | null>(null);
  const [failures, setFailures] = useState<FailureItem[]>([]);
  const [failureLoading, setFailureLoading] = useState(false);

  function runAction(id: string, action: () => Promise<{ ok: boolean; message: string }>) {
    setBusyId(id);
    startTransition(async () => {
      const result = await action();
      toast(result.message, result.ok ? "success" : "error");
      setBusyId("");
      if (result.ok) {
        setCancelTarget(null);
        if (failureTarget) {
          await openFailures(failureTarget);
        }
        router.refresh();
      }
    });
  }

  async function openFailures(item: CampaignTaskItem) {
    setFailureTarget(item);
    setFailureLoading(true);
    const result = await listMailCampaignFailures({ id: item.id });
    setFailureLoading(false);
    if (result.ok) {
      setFailures(result.items);
    } else {
      setFailures([]);
      toast(result.message, "error");
    }
  }

  async function copyFailures() {
    const emails = failures.filter((item) => item.status === "failed").map((item) => item.email);
    if (emails.length === 0) {
      toast("没有可复制的失败收件人", "error");
      return;
    }
    try {
      await navigator.clipboard.writeText(emails.join("\n"));
      toast(`已复制 ${emails.length} 个失败收件人`, "success");
    } catch {
      toast("复制失败，请手动选择复制", "error");
    }
  }

  if (items.length === 0) {
    return (
      <EmptyState className="mt-4">
        {rangeLabel}还没有群发任务。去「邮件群发」提交一个任务后，这里会显示发送进度与统计。
      </EmptyState>
    );
  }

  return (
    <div className="mt-4 flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <SummaryCard label="群发任务" value={String(summary.campaigns)} hint={rangeLabel} />
        <SummaryCard label="收件人总数" value={String(summary.total)} hint="含未发送" />
        <SummaryCard label="成功送达" value={String(summary.sent)} tone="ok" hint="已进入已发送" />
        <SummaryCard label="发送失败" value={String(summary.failed)} tone="error" hint="可在批次内重试" />
        <SummaryCard label="跳过" value={String(summary.skipped)} tone="muted" hint="抑制/无权/已取消" />
        <SummaryCard
          label="客户回信"
          value={String(summary.replies)}
          tone="blue"
          hint={`回复率 ${percent(summary.replyRate)}`}
        />
      </div>

      <div className="flex flex-col gap-3">
        {items.map((item) => {
          const status = STATUS_META[item.status] ?? { label: item.status, tone: "muted" as const };
          const sentPercent = item.total > 0 ? item.sent / item.total : 0;
          const failedPercent = item.total > 0 ? item.failed / item.total : 0;
          const skippedPercent = item.total > 0 ? item.skipped / item.total : 0;
          const active = busyId === item.id && pending;
          const canRun = item.status === "pending" || item.status === "running";
          const canResume = item.status === "paused";
          const canCancel = item.status === "pending" || item.status === "running" || item.status === "paused";
          const canRetry = item.failed > 0 && item.status !== "cancelled";
          const canInspect = item.failed + item.skipped > 0;

          return (
            <div key={item.id} className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
              <div className="flex flex-wrap items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <p className="min-w-0 truncate text-[13px] font-semibold text-zinc-900">{item.subject}</p>
                    <span className={badge(status.tone)}>{status.label}</span>
                    {item.scheduledAt && item.status === "pending" ? (
                      <span className={`${badge("muted")} inline-flex items-center gap-1`}>
                        <Clock className="h-3 w-3" />
                        定时 {formatTime(item.scheduledAt)}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1 truncate text-[11px] text-zinc-500">
                    {item.creatorName ? `${item.creatorName} · ` : ""}
                    创建于 {formatTime(item.createdAt)}
                    {item.accountEmails.length > 0 ? ` · ${item.accountEmails.join(" / ")}` : ""}
                    {` · 间隔 ${item.intervalSeconds}s`}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  {canRun ? (
                    <button
                      type="button"
                      className={btnGhost}
                      disabled={active}
                      onClick={() => runAction(item.id, () => pauseMailCampaign({ id: item.id }))}
                    >
                      <Pause className="h-3.5 w-3.5" />
                      暂停
                    </button>
                  ) : null}
                  {canResume ? (
                    <button
                      type="button"
                      className={btnGhost}
                      disabled={active}
                      onClick={() => runAction(item.id, () => resumeMailCampaign({ id: item.id }))}
                    >
                      <Play className="h-3.5 w-3.5" />
                      继续
                    </button>
                  ) : null}
                  {canRetry ? (
                    <button
                      type="button"
                      className={btnGhost}
                      disabled={active}
                      onClick={() => runAction(item.id, () => retryFailedMailRecipients({ id: item.id }))}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      重试失败
                    </button>
                  ) : null}
                  {canInspect ? (
                    <button type="button" className={linkBtn} onClick={() => void openFailures(item)}>
                      失败明细
                    </button>
                  ) : null}
                  {canCancel ? (
                    <button
                      type="button"
                      className={linkBtn}
                      disabled={active}
                      onClick={() => setCancelTarget(item)}
                    >
                      取消
                    </button>
                  ) : null}
                  {active ? <Loader2 className="h-4 w-4 animate-spin text-apple-blue" /> : null}
                </div>
              </div>

              <div className="mt-3 flex h-1.5 overflow-hidden rounded-full bg-apple-canvas">
                <div className="h-full bg-emerald-500" style={{ width: `${sentPercent * 100}%` }} />
                <div className="h-full bg-rose-500" style={{ width: `${failedPercent * 100}%` }} />
                <div className="h-full bg-zinc-300" style={{ width: `${skippedPercent * 100}%` }} />
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-[11px]">
                <span className="tabular-nums text-zinc-500">
                  进度 <span className="font-semibold text-zinc-800">{item.sent + item.failed + item.skipped}</span>
                  <span className="text-zinc-400"> / {item.total}</span>
                  {item.pending > 0 ? <span className="ml-1 text-zinc-400">待发 {item.pending}</span> : null}
                </span>
                <span className="tabular-nums text-emerald-600">成功 {item.sent}</span>
                <span className="tabular-nums text-rose-600">失败 {item.failed}</span>
                <span className="tabular-nums text-zinc-500">跳过 {item.skipped}</span>
                <span className="tabular-nums text-apple-blue">
                  回信 {item.replies} · 回复率 {percent(item.replyRate)}
                </span>
                {item.lastError ? (
                  <span className="flex min-w-0 items-center gap-1 text-rose-600">
                    <AlertCircle className="h-3 w-3 shrink-0" />
                    <span className="truncate">{item.lastError}</span>
                  </span>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        title="取消群发任务"
        description={
          cancelTarget
            ? `取消「${cancelTarget.subject}」后，未发送的收件人会标记为跳过，已发送的邮件不受影响。`
            : undefined
        }
        confirmLabel="取消任务"
        cancelLabel="返回"
        danger
        pending={pending}
        onConfirm={() => {
          if (cancelTarget) {
            runAction(cancelTarget.id, () => cancelMailCampaign({ id: cancelTarget.id }));
          }
        }}
        onCancel={() => {
          if (!pending) {
            setCancelTarget(null);
          }
        }}
      />

      <Modal
        open={Boolean(failureTarget)}
        title="失败与跳过明细"
        description={failureTarget?.subject}
        onClose={() => {
          setFailureTarget(null);
          setFailures([]);
        }}
        footer={
          <>
            <button type="button" className={btnGhost} onClick={() => void copyFailures()}>
              <Copy className="h-3.5 w-3.5" />
              复制失败收件人
            </button>
            <button
              type="button"
              className={btnBlue}
              disabled={pending || !failureTarget || failures.every((item) => item.status !== "failed")}
              onClick={() => {
                if (failureTarget) {
                  runAction(failureTarget.id, () => retryFailedMailRecipients({ id: failureTarget.id }));
                }
              }}
            >
              重试失败收件人
            </button>
          </>
        }
      >
        {failureLoading ? (
          <p className={meta}>加载中…</p>
        ) : failures.length === 0 ? (
          <div className="flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2.5 text-[12px] text-emerald-700">
            <CheckCircle2 className="h-4 w-4" />
            没有失败或跳过的收件人。
          </div>
        ) : (
          <ul className="divide-y divide-black/[0.04] rounded-xl border border-black/[0.05]">
            {failures.map((item) => (
              <li key={item.email} className="flex items-start gap-2 px-3 py-2">
                <span className="min-w-0 flex-1 truncate text-[12px] text-zinc-700">{item.email}</span>
                <span
                  className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                    item.status === "failed" ? "bg-rose-50 text-rose-600" : "bg-apple-canvas text-zinc-500"
                  }`}
                >
                  {item.status === "failed" ? "失败" : "跳过"}
                </span>
                <span className="max-w-[50%] break-words text-right text-[11px] text-zinc-500">
                  {item.reason}
                  {item.attempts > 1 ? `（已尝试 ${item.attempts} 次）` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className={`${meta} mt-2`}>
          跳过通常是命中退信抑制、账号无权或任务取消；重试只会重新排队「失败」的收件人。
        </p>
        <div className="mt-3">
          <span className={fieldLabel}>说明</span>
          <p className="text-[11px] leading-relaxed text-zinc-500">
            回复数按「发出后同一收件地址向该批次发件账号回信」统计，未使用跟踪像素或链接改写。
          </p>
        </div>
      </Modal>
    </div>
  );
}
