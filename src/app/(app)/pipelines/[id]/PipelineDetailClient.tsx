"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { SectionCard } from "@/components/knowledge/SectionCard";
import { Alert } from "@/components/ui/alert";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  badge,
  btnBlue,
  btnGhost,
  card,
  cardTitle,
  divider,
  linkBtn,
  meta,
  type Tone,
} from "@/components/knowledge/tokens";
import { Select } from "@/components/ui/select";
import { TABLE_PRESET_CLASS } from "@/components/ui/table";
import { ARCHIVE_FOLDERS, folderLabel } from "@/lib/knowledge/folders";
import type {
  PipelineRunStatus,
  PipelineRunView,
  PipelineStatus,
  PipelineView,
} from "@/lib/pipelines";

import { PipelineRunDetailDialog } from "../PipelineRunDetailDialog";
import {
  archivePipelineAction,
  disableWebhookAction,
  publishPipelineAction,
  rotateWebhookAction,
  runPipelineAction,
  setArchiveFolderAction,
  setEventSubscriptionAction,
  togglePipelineAction,
} from "../actions";
import { PipelineRunDialog, countPipelineParams } from "../PipelineRunDialog";

interface PipelineDetailClientProps {
  pipeline: PipelineView;
  runs: PipelineRunView[];
  canManage: boolean;
  eventOptions: Array<{ value: string; label: string }>;
}

interface Message {
  tone: "info" | "error";
  text: string;
}

const RUN_STATUS_LABEL: Record<PipelineRunStatus, string> = {
  running: "执行中",
  waiting_review: "待验收",
  done: "已完成",
  partial: "有失败",
  blocked: "待审批",
};

const PIPELINE_STATUS_LABEL: Record<PipelineStatus, string> = {
  draft: "草稿",
  published: "已发布",
  archived: "已归档",
};

const PIPELINE_STATUS_TONE: Record<PipelineStatus, Tone> = {
  draft: "warn",
  published: "ok",
  archived: "muted",
};

const TRIGGER_LABEL: Record<string, string> = {
  manual: "手动",
  schedule: "定时",
  webhook: "Webhook",
  event: "事件",
};

function runTone(status: PipelineRunStatus): Tone {
  if (status === "done") {
    return "ok";
  }
  if (status === "partial") {
    return "error";
  }
  return status === "running" ? "blue" : "warn";
}

function formatTime(value: string): string {
  return `${value.slice(0, 19).replace("T", " ")} UTC`;
}

export function PipelineDetailClient({
  pipeline,
  runs,
  canManage,
  eventOptions,
}: PipelineDetailClientProps) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [detailRunId, setDetailRunId] = useState<string | null>(null);
  const [runTarget, setRunTarget] = useState<{ preview: boolean } | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<"publish" | "archive" | null>(null);
  const [webhookToken, setWebhookToken] = useState<{ token: string; path: string } | null>(null);
  const [origin, setOrigin] = useState("");

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  function apply(result: { ok: boolean; message: string }) {
    setMessage({ tone: result.ok ? "info" : "error", text: result.message });
    if (result.ok) {
      router.refresh();
    }
  }

  async function executeRun(params: Record<string, unknown>, preview: boolean) {
    setBusy("run");
    setMessage(null);
    try {
      const result = await runPipelineAction(pipeline.id, { params, preview });
      setRunTarget(null);
      apply(result);
    } finally {
      setBusy(null);
    }
  }

  function requestRun() {
    const preview = pipeline.status === "draft";
    if (countPipelineParams(pipeline) > 0) {
      setRunTarget({ preview });
      return;
    }
    void executeRun({}, preview);
  }

  async function publish() {
    setBusy("confirm");
    setMessage(null);
    try {
      const result = await publishPipelineAction(pipeline.id);
      setConfirmTarget(null);
      apply(result);
    } finally {
      setBusy(null);
    }
  }

  async function archive() {
    setBusy("confirm");
    setMessage(null);
    try {
      const result = await archivePipelineAction(pipeline.id);
      setConfirmTarget(null);
      apply(result);
    } finally {
      setBusy(null);
    }
  }

  async function toggle(enabled: boolean) {
    setBusy("toggle");
    setMessage(null);
    try {
      apply(await togglePipelineAction(pipeline.id, enabled));
    } finally {
      setBusy(null);
    }
  }

  async function changeArchiveFolder(folder: string) {
    setBusy("archive-folder");
    setMessage(null);
    try {
      apply(await setArchiveFolderAction(pipeline.id, folder));
    } finally {
      setBusy(null);
    }
  }

  async function rotateWebhook() {
    setBusy("webhook");
    setMessage(null);
    try {
      const result = await rotateWebhookAction(pipeline.id);
      if (result.ok && result.token && result.webhookPath) {
        setWebhookToken({ token: result.token, path: result.webhookPath });
      }
      apply(result);
    } finally {
      setBusy(null);
    }
  }

  async function disableWebhook() {
    setBusy("webhook");
    setMessage(null);
    try {
      const result = await disableWebhookAction(pipeline.id);
      if (result.ok) {
        setWebhookToken(null);
      }
      apply(result);
    } finally {
      setBusy(null);
    }
  }

  async function toggleEvent(eventType: string, enabled: boolean) {
    setBusy("event");
    setMessage(null);
    try {
      apply(await setEventSubscriptionAction(pipeline.id, eventType, enabled));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      {message ? (
        <Alert variant="inline" tone={message.tone}>
          {message.text}
        </Alert>
      ) : null}

      <div className={card}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className={`${cardTitle} truncate`}>{pipeline.name}</h2>
              <span className={badge(PIPELINE_STATUS_TONE[pipeline.status])}>
                {PIPELINE_STATUS_LABEL[pipeline.status]}
              </span>
              <span className={badge(pipeline.enabled ? "ok" : "muted")}>
                {pipeline.enabled ? "启用中" : "已停用"}
              </span>
              <span className={badge()}>{pipeline.steps.length} 步</span>
              {countPipelineParams(pipeline) > 0 ? (
                <span className={badge()}>参数 {countPipelineParams(pipeline)}</span>
              ) : null}
            </div>
            <p className={`${meta} mt-1`}>{pipeline.description || "未填写说明"}</p>
            <p className={`${meta} mt-1 tabular-nums`}>
              定义 v{pipeline.definitionVersion} · 创建 {formatTime(pipeline.createdAt)}
              {pipeline.publishedAt ? ` · 发布 ${formatTime(pipeline.publishedAt)}` : ""}
              {pipeline.archivedAt ? ` · 归档 ${formatTime(pipeline.archivedAt)}` : ""}
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {pipeline.status === "published" ? (
              <button
                type="button"
                className={`${btnBlue} !px-3 !py-1 text-[12px]`}
                disabled={busy !== null || !pipeline.enabled}
                onClick={requestRun}
              >
                {busy === "run" ? "运行中…" : "运行"}
              </button>
            ) : pipeline.status === "draft" && canManage ? (
              <button
                type="button"
                className={`${btnBlue} !px-3 !py-1 text-[12px]`}
                disabled={busy !== null}
                onClick={requestRun}
              >
                {busy === "run" ? "试跑中…" : "试跑"}
              </button>
            ) : null}
            {canManage && pipeline.status === "draft" ? (
              <button
                type="button"
                className={`${btnGhost} !px-3 !py-1 text-[12px]`}
                disabled={busy !== null}
                onClick={() => setConfirmTarget("publish")}
              >
                发布
              </button>
            ) : null}
            {canManage && pipeline.status !== "draft" ? (
              <button
                type="button"
                className={`${btnGhost} !px-3 !py-1 text-[12px]`}
                disabled={busy !== null}
                onClick={() => setConfirmTarget("archive")}
              >
                归档
              </button>
            ) : null}
            {canManage ? (
              <button
                type="button"
                className={`${btnGhost} !px-3 !py-1 text-[12px]`}
                disabled={busy !== null}
                onClick={() => void toggle(!pipeline.enabled)}
              >
                {busy === "toggle" ? "处理中…" : pipeline.enabled ? "停用" : "启用"}
              </button>
            ) : null}
          </div>
        </div>
      </div>

      <SectionCard
        title="步骤"
        desc="一步一个任务：运行只派第一步，上一步完成后由 runner 自动推进；交付物仍在 AI 员工页人工验收。"
        right={<span className={badge()}>{pipeline.steps.length} 步</span>}
      >
        <ol className="grid list-none gap-2 p-0">
          {pipeline.steps.map((step, index) => (
            <li
              key={`${index}-${step.title}`}
              className="rounded-xl border border-hairline bg-white px-3 py-2.5"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[12px] font-semibold text-zinc-700">第 {index + 1} 步</span>
                <span className="min-w-0 truncate text-[13px] font-medium text-zinc-900">
                  {step.title}
                </span>
                <span className={badge()}>{step.aiEmployeeName}</span>
                {step.optional ? <span className={badge("muted")}>可选</span> : null}
                {step.gate === "manual" ? <span className={badge("warn")}>人工卡点</span> : null}
                {step.onFailure === "retry" ? (
                  <span className={badge("blue")}>失败重试 {step.maxAttempts ?? 2}</span>
                ) : null}
                {step.onFailure === "continue" ? <span className={badge()}>失败跳过</span> : null}
                {step.timeoutMinutes ? (
                  <span className={badge()}>{step.timeoutMinutes} 分钟超时</span>
                ) : null}
              </div>
              <p className={`${meta} mt-1 whitespace-pre-wrap break-words`}>
                {step.brief || "未填写工作说明"}
              </p>
            </li>
          ))}
        </ol>
      </SectionCard>

      <SectionCard
        title="触发与收口"
        desc="定时与事件由 runner 触发；收口归档只影响交付物落点。"
      >
        <dl className="grid gap-3 text-[12px] sm:grid-cols-2">
          <div>
            <dt className={meta}>定时触发</dt>
            <dd className="text-zinc-800">
              {pipeline.scheduleIntervalMinutes
                ? `每 ${pipeline.scheduleIntervalMinutes} 分钟`
                : "只手动触发"}
            </dd>
          </div>
          <div>
            <dt className={meta}>上次定时</dt>
            <dd className="tabular-nums text-zinc-800">
              {pipeline.lastScheduledAt ? formatTime(pipeline.lastScheduledAt) : "—"}
            </dd>
          </div>
        </dl>

        <div className={divider} />

        {canManage ? (
          <div className="grid gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className={meta}>收口归档</span>
              <Select
                className="w-auto"
                value={pipeline.archiveFolder ?? ""}
                aria-label="产线收口归档目录"
                disabled={busy !== null}
                onValueChange={(value) => void changeArchiveFolder(value)}
                options={[
                  { value: "", label: "不归档" },
                  ...ARCHIVE_FOLDERS.map((folder) => ({
                    value: folder,
                    label: folderLabel(folder),
                  })),
                ]}
              />
              <span className={meta}>收口后把交付物归档为待确认卡片</span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className={meta}>Webhook</span>
              {pipeline.webhookEnabled ? (
                <span className={badge("ok")}>已启用 {pipeline.webhookTokenHint ?? ""}</span>
              ) : (
                <span className={badge("muted")}>未启用</span>
              )}
              <button
                type="button"
                className={`${linkBtn} text-[11px]`}
                disabled={busy !== null}
                onClick={() => void rotateWebhook()}
              >
                {pipeline.webhookEnabled ? "重置令牌" : "生成令牌"}
              </button>
              {pipeline.webhookEnabled ? (
                <button
                  type="button"
                  className={`${linkBtn} text-[11px]`}
                  disabled={busy !== null}
                  onClick={() => void disableWebhook()}
                >
                  停用 Webhook
                </button>
              ) : null}
            </div>

            {webhookToken ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
                <div className="break-all">
                  URL：<code className="font-mono">{`${origin}${webhookToken.path}`}</code>
                </div>
                <div className="mt-1 break-all">
                  Token（仅显示一次）：<code className="font-mono">{webhookToken.token}</code>
                </div>
                <div className="mt-1">
                  请求头：<code className="font-mono">X-JXF-Token: &lt;token&gt;</code>
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
              <span className={meta}>事件订阅</span>
              {eventOptions.map((option) => (
                <label
                  key={option.value}
                  className="inline-flex items-center gap-1.5 text-[12px] text-zinc-600"
                >
                  <input
                    type="checkbox"
                    checked={pipeline.eventTypes.includes(option.value)}
                    disabled={busy !== null}
                    onChange={(event) => void toggleEvent(option.value, event.target.checked)}
                  />
                  {option.label}
                </label>
              ))}
            </div>
          </div>
        ) : (
          <p className={`${meta}`}>
            缺少管理产线权限：存档目录、Webhook 与事件订阅仅管理员可改。
            {pipeline.webhookEnabled ? " Webhook 已启用。" : ""}
            {pipeline.eventTypes.length > 0 ? ` 已订阅 ${pipeline.eventTypes.length} 类事件。` : ""}
          </p>
        )}
      </SectionCard>

      <SectionCard
        title="运行参数"
        desc="本次产线的参数 Schema；运行时按它校验必填与类型。"
        right={
          countPipelineParams(pipeline) > 0 ? (
            <span className={badge()}>{countPipelineParams(pipeline)} 个参数</span>
          ) : (
            <span className={badge("muted")}>无参数</span>
          )
        }
      >
        <pre className="overflow-x-auto rounded-xl bg-apple-canvas px-3 py-2.5 text-[11px] leading-relaxed text-zinc-600">
          {JSON.stringify(pipeline.params, null, 2)}
        </pre>
      </SectionCard>

      <SectionCard
        title="这条产线的运行记录"
        desc="按产线隔离，最近 50 条；跨产线概览在列表页的「全部运行」。"
        right={<span className={badge()}>{runs.length} 条</span>}
      >
        {runs.length === 0 ? (
          <p className={`${meta}`}>这条产线还没有运行记录。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className={TABLE_PRESET_CLASS}>
              <thead>
                <tr>
                  <th>状态</th>
                  <th>触发</th>
                  <th>进度</th>
                  <th>失败 / 跳过</th>
                  <th>发起时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => (
                  <tr key={run.id}>
                    <td>
                      <span className={badge(runTone(run.status))}>{RUN_STATUS_LABEL[run.status]}</span>
                    </td>
                    <td>
                      {TRIGGER_LABEL[run.triggerKind] ?? run.triggerKind}
                      {run.isPreview ? (
                        <span className={`${badge("warn")} ml-1`}>试跑</span>
                      ) : null}
                      {run.triggerRef ? (
                        <span className={`${meta} ml-1`}>{run.triggerRef.slice(0, 22)}</span>
                      ) : null}
                    </td>
                    <td className="mono">
                      执行 {run.activeCount} · 待验收 {run.reviewCount} · 完成 {run.doneCount} · 失败{" "}
                      {run.failedCount}
                    </td>
                    <td className="mono">
                      {run.pendingGateStep
                        ? `待审批：${run.pendingGateStep}`
                        : run.failedStep
                          ? `失败：${run.failedStep}`
                          : "—"}
                      {run.skippedSteps.length > 0 ? ` · 跳过：${run.skippedSteps.join("、")}` : ""}
                    </td>
                    <td className="mono">{formatTime(run.createdAt)}</td>
                    <td>
                      <button
                        type="button"
                        className={`${linkBtn} text-[11px]`}
                        onClick={() => setDetailRunId(run.id)}
                      >
                        详情
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className={`${meta} mt-3`}>
          去{" "}
          <Link className={linkBtn} href="/ai-employees">
            AI 员工
          </Link>{" "}
          查看任务与验收交付物。
        </p>
      </SectionCard>

      <PipelineRunDetailDialog runId={detailRunId} onClose={() => setDetailRunId(null)} />

      <PipelineRunDialog
        key={runTarget ? "open" : "none"}
        open={runTarget !== null}
        pipeline={pipeline}
        preview={runTarget?.preview ?? false}
        pending={busy === "run"}
        onCancel={() => {
          if (busy === null) setRunTarget(null);
        }}
        onConfirm={(params) => {
          void executeRun(params, runTarget?.preview ?? false);
        }}
      />

      <ConfirmDialog
        open={confirmTarget !== null}
        title={confirmTarget === "archive" ? "归档产线" : "发布产线"}
        description={
          confirmTarget === "archive"
            ? "归档后不能发起新的正式运行，历史运行记录保留；重新发布可解除归档。"
            : "发布后定时、Webhook 与事件才能触发；定义版本会推进。"
        }
        confirmLabel={confirmTarget === "archive" ? "归档" : "发布"}
        danger={confirmTarget === "archive"}
        pending={busy === "confirm"}
        onConfirm={() => {
          if (confirmTarget === "archive") {
            void archive();
          } else {
            void publish();
          }
        }}
        onCancel={() => {
          if (busy === null) setConfirmTarget(null);
        }}
      />
    </>
  );
}
