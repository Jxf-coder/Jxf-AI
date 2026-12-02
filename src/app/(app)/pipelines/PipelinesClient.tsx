"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Field } from "@/components/knowledge/Field";
import { Alert } from "@/components/ui/alert";
import { SectionCard } from "@/components/knowledge/SectionCard";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  actions,
  badge,
  btnBlue,
  btnGhost,
  formGrid,
  input,
  linkBtn,
  meta,
  type Tone,
} from "@/components/knowledge/tokens";
import { Select } from "@/components/ui/select";
import { TABLE_PRESET_CLASS } from "@/components/ui/table";
import type { AutomationTaskView } from "@/lib/automation";
import type { PipelineRunStatus, PipelineRunView, PipelineView } from "@/lib/pipelines";
import { ARCHIVE_FOLDERS, folderLabel } from "@/lib/knowledge/folders";

import { AutomationTasksPanel } from "./AutomationTasksPanel";
import { PipelineRunDetailDialog } from "./PipelineRunDetailDialog";
import {
  archivePipelineAction,
  createPipelineAction,
  disableWebhookAction,
  publishPipelineAction,
  rotateWebhookAction,
  runPipelineAction,
  setArchiveFolderAction,
  setEventSubscriptionAction,
  togglePipelineAction,
} from "./actions";
import { PipelineRunDialog, countPipelineParams } from "./PipelineRunDialog";

interface EmployeeOption {
  id: string;
  name: string;
}

interface EventOption {
  value: string;
  label: string;
}

interface PipelinesClientProps {
  pipelines: PipelineView[];
  runs: PipelineRunView[];
  employees: EmployeeOption[];
  canManage: boolean;
  automationTasks: AutomationTaskView[];
  eventOptions: EventOption[];
}

interface StepDraft {
  title: string;
  brief: string;
  aiEmployeeId: string;
  optional: boolean;
  /** 派发前需要人工放行 */
  gate: boolean;
  /** 失败策略：stop 停止 / continue 跳过 / retry 退避重试 */
  onFailure: "stop" | "continue" | "retry";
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

const EMPTY_STEP: StepDraft = {
  title: "",
  brief: "",
  aiEmployeeId: "",
  optional: false,
  gate: false,
  onFailure: "stop",
};

export function PipelinesClient({
  pipelines,
  runs,
  employees,
  canManage,
  automationTasks,
  eventOptions,
}: PipelinesClientProps) {
  const router = useRouter();
  const [tab, setTab] = useState<"pipelines" | "automation">("pipelines");
  const [detailRunId, setDetailRunId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [schedule, setSchedule] = useState("");
  const [archiveFolder, setArchiveFolder] = useState("");
  const [paramsText, setParamsText] = useState("");
  const [steps, setSteps] = useState<StepDraft[]>([{ ...EMPTY_STEP }]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [webhookToken, setWebhookToken] = useState<{
    pipelineId: string;
    token: string;
    path: string;
  } | null>(null);
  const [runTarget, setRunTarget] = useState<{ pipeline: PipelineView; preview: boolean } | null>(
    null,
  );
  const [confirmTarget, setConfirmTarget] = useState<{
    type: "publish" | "archive";
    pipeline: PipelineView;
  } | null>(null);
  const [origin, setOrigin] = useState("");

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  function updateStep(index: number, patch: Partial<StepDraft>) {
    setSteps((current) => current.map((step, item) => (item === index ? { ...step, ...patch } : step)));
  }

  function addStep() {
    setSteps((current) => (current.length >= 10 ? current : [...current, { ...EMPTY_STEP }]));
  }

  function removeStep(index: number) {
    setSteps((current) => (current.length === 1 ? current : current.filter((_, item) => item !== index)));
  }

  async function submitCreate() {
    let params: unknown;
    if (paramsText.trim()) {
      try {
        params = JSON.parse(paramsText);
      } catch {
        setMessage({ tone: "error", text: "运行参数 Schema 不是合法 JSON" });
        return;
      }
    }
    setBusy("create");
    setMessage(null);
    try {
      const result = await createPipelineAction({
        name: name.trim(),
        description: description.trim(),
        scheduleIntervalMinutes: schedule.trim() ? Number.parseInt(schedule.trim(), 10) : null,
        archiveFolder: archiveFolder || null,
        params,
        steps: steps.map((step) => ({
          title: step.title.trim(),
          brief: step.brief.trim(),
          aiEmployeeId: step.aiEmployeeId,
          aiEmployeeName: employees.find((employee) => employee.id === step.aiEmployeeId)?.name ?? "AI 员工",
          optional: step.optional,
          gate: step.gate ? "manual" : "none",
          onFailure: step.optional ? "continue" : step.onFailure,
          maxAttempts: step.onFailure === "retry" ? 2 : 1,
        })),
      });
      setMessage({ tone: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        setCreating(false);
        setName("");
        setDescription("");
        setSchedule("");
        setArchiveFolder("");
        setParamsText("");
        setSteps([{ ...EMPTY_STEP }]);
      }
    } finally {
      setBusy(null);
    }
  }

  async function executeRun(
    pipelineId: string,
    params: Record<string, unknown>,
    preview: boolean,
  ) {
    setBusy(pipelineId);
    setMessage(null);
    try {
      const result = await runPipelineAction(pipelineId, { params, preview });
      setMessage({ tone: result.ok ? "info" : "error", text: result.message });
      setRunTarget(null);
      if (result.ok) {
        router.refresh();
      }
    } finally {
      setBusy(null);
    }
  }

  function requestRun(pipeline: PipelineView) {
    const preview = pipeline.status === "draft";
    if (countPipelineParams(pipeline) > 0) {
      setRunTarget({ pipeline, preview });
      return;
    }
    void executeRun(pipeline.id, {}, preview);
  }

  async function publish(pipelineId: string) {
    setBusy(pipelineId);
    setMessage(null);
    try {
      const result = await publishPipelineAction(pipelineId);
      setMessage({ tone: result.ok ? "info" : "error", text: result.message });
      setConfirmTarget(null);
      if (result.ok) {
        router.refresh();
      }
    } finally {
      setBusy(null);
    }
  }

  async function archive(pipelineId: string) {
    setBusy(pipelineId);
    setMessage(null);
    try {
      const result = await archivePipelineAction(pipelineId);
      setMessage({ tone: result.ok ? "info" : "error", text: result.message });
      setConfirmTarget(null);
      if (result.ok) {
        router.refresh();
      }
    } finally {
      setBusy(null);
    }
  }

  async function toggle(pipelineId: string, enabled: boolean) {
    setBusy(pipelineId);
    setMessage(null);
    try {
      const result = await togglePipelineAction(pipelineId, enabled);
      setMessage({ tone: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        router.refresh();
      }
    } finally {
      setBusy(null);
    }
  }

  async function changeArchiveFolder(pipelineId: string, folder: string) {
    setBusy(pipelineId);
    setMessage(null);
    try {
      const result = await setArchiveFolderAction(pipelineId, folder);
      setMessage({ tone: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        router.refresh();
      }
    } finally {
      setBusy(null);
    }
  }

  async function rotateWebhook(pipelineId: string) {
    setBusy(pipelineId);
    setMessage(null);
    try {
      const result = await rotateWebhookAction(pipelineId);
      setMessage({ tone: result.ok ? "info" : "error", text: result.message });
      if (result.ok && result.token && result.webhookPath) {
        setWebhookToken({ pipelineId, token: result.token, path: result.webhookPath });
        router.refresh();
      }
    } finally {
      setBusy(null);
    }
  }

  async function disableWebhook(pipelineId: string) {
    setBusy(pipelineId);
    setMessage(null);
    try {
      const result = await disableWebhookAction(pipelineId);
      setMessage({ tone: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        router.refresh();
      }
    } finally {
      setBusy(null);
    }
  }

  async function toggleEvent(pipelineId: string, eventType: string, enabled: boolean) {
    setBusy(pipelineId);
    setMessage(null);
    try {
      const result = await setEventSubscriptionAction(pipelineId, eventType, enabled);
      setMessage({ tone: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        router.refresh();
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      {message ? <Alert variant="inline" tone={message.tone}>{message.text}</Alert> : null}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={`${tab === "pipelines" ? btnBlue : btnGhost} !px-3 !py-1 text-[12px]`}
          onClick={() => setTab("pipelines")}
        >
          流程应用
        </button>
        <button
          type="button"
          className={`${tab === "automation" ? btnBlue : btnGhost} !px-3 !py-1 text-[12px]`}
          onClick={() => setTab("automation")}
        >
          定时任务{automationTasks.length > 0 ? `（${automationTasks.length}）` : ""}
        </button>
      </div>

      {tab === "automation" ? (
        <AutomationTasksPanel
          tasks={automationTasks}
          employees={employees}
          canManage={canManage}
        />
      ) : (
      <SectionCard
        title="产线定义"
        desc="一步一个任务：选员工、写清目标与交付要求。运行只派第一步，上一步完成后由 runner 自动推进下一步；可用 {{previous}} 引用上一步交付。"
        right={
          canManage ? (
            <button
              type="button"
              className={`${linkBtn} shrink-0 text-[11px]`}
              onClick={() => setCreating((value) => !value)}
            >
              {creating ? "收起" : "新建产线"}
            </button>
          ) : (
            <span className={meta}>只读（缺少管理产线权限）</span>
          )
        }
      >
        {creating ? (
          <div className="mb-4 grid gap-3 rounded-2xl bg-apple-canvas p-3">
            <div className={formGrid}>
              <Field label="产线名称">
                <input
                  className={input}
                  value={name}
                  maxLength={60}
                  placeholder="例如：季度经营分析"
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Field label="说明（可选）">
                <input
                  className={input}
                  value={description}
                  maxLength={300}
                  placeholder="这条产线解决什么问题"
                  onChange={(event) => setDescription(event.target.value)}
                />
              </Field>
              <Field label="定时触发（分钟，留空只手动）">
                <input
                  type="number"
                  min={5}
                  max={10080}
                  className={input}
                  value={schedule}
                  placeholder="例如 1440 = 每天一次"
                  onChange={(event) => setSchedule(event.target.value)}
                />
              </Field>
              <Field label="收口归档目录（可选）">
                <Select
                  className="w-full"
                  value={archiveFolder}
                  aria-label="收口归档目录"
                  onValueChange={setArchiveFolder}
                  options={[
                    { value: "", label: "不归档" },
                    ...ARCHIVE_FOLDERS.map((folder) => ({
                      value: folder,
                      label: folderLabel(folder),
                    })),
                  ]}
                />
              </Field>
            </div>

            <Field label="运行参数 Schema（JSON，可选）">
              <textarea
                className={`${input} min-h-[90px] font-mono text-[12px]`}
                value={paramsText}
                placeholder='{"type":"object","properties":{"topic":{"type":"string","title":"主题"}},"required":["topic"]}'
                onChange={(event) => setParamsText(event.target.value)}
              />
            </Field>
            <p className={meta}>
              步骤说明里用 {"{{param.键名}}"} 引用参数；运行时会按 Schema 校验必填与类型。
            </p>

            <div className="grid gap-2">
              {steps.map((step, index) => (
                <div
                  key={index}
                  className="grid gap-2 rounded-xl border border-hairline bg-white px-3 py-2.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] font-semibold text-zinc-700">第 {index + 1} 步</span>
                    <button
                      type="button"
                      className={`${linkBtn} text-[11px]`}
                      disabled={steps.length === 1}
                      onClick={() => removeStep(index)}
                    >
                      移除
                    </button>
                  </div>
                  <div className={formGrid}>
                    <Field label="任务标题">
                      <input
                        className={input}
                        value={step.title}
                        maxLength={80}
                        placeholder="例如：整理销售数据"
                        onChange={(event) => updateStep(index, { title: event.target.value })}
                      />
                    </Field>
                    <Field label="执行员工">
                      <Select
                        className="w-full"
                        value={step.aiEmployeeId}
                        aria-label="执行员工"
                        onValueChange={(value) => updateStep(index, { aiEmployeeId: value })}
                        options={[
                          { value: "", label: "请选择 AI 员工" },
                          ...employees.map((employee) => ({
                            value: employee.id,
                            label: employee.name,
                          })),
                        ]}
                      />
                    </Field>
                  </div>
                  <Field label="工作说明">
                    <textarea
                      className={`${input} min-h-[70px] resize-y`}
                      value={step.brief}
                      maxLength={2000}
                      placeholder="目标、背景、约束、交付格式；可用 {{previous}} 引用上一步交付"
                      onChange={(event) => updateStep(index, { brief: event.target.value })}
                    />
                  </Field>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="inline-flex items-center gap-2 text-[12px] text-zinc-600">
                      <input
                        type="checkbox"
                        checked={step.optional}
                        onChange={(event) => updateStep(index, { optional: event.target.checked })}
                      />
                      可选步骤：失败时跳过并继续
                    </label>
                    <label className="inline-flex items-center gap-2 text-[12px] text-zinc-600">
                      <input
                        type="checkbox"
                        checked={step.gate}
                        onChange={(event) => updateStep(index, { gate: event.target.checked })}
                      />
                      人工卡点：派发前需审批
                    </label>
                    <Select
                      className="w-[132px]"
                      value={step.onFailure}
                      aria-label="失败策略"
                      onValueChange={(value) =>
                        updateStep(index, { onFailure: value as StepDraft["onFailure"] })
                      }
                      options={[
                        { value: "stop", label: "失败即停止" },
                        { value: "continue", label: "失败跳过" },
                        { value: "retry", label: "失败重试 2 次" },
                      ]}
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className={actions}>
              <button
                type="button"
                className={btnGhost}
                disabled={steps.length >= 10}
                onClick={addStep}
              >
                添加步骤（最多 10 步）
              </button>
              <button
                type="button"
                className={btnBlue}
                disabled={busy === "create" || !name.trim()}
                onClick={submitCreate}
              >
                {busy === "create" ? "创建中…" : "创建产线"}
              </button>
            </div>
            {employees.length === 0 ? (
              <p className={`${meta} text-amber-600`}>
                当前部门没有已上线且授权的 AI 员工，请先到{" "}
                <Link className={linkBtn} href="/ai-employees">
                  AI 员工
                </Link>{" "}
                创建并上线。
              </p>
            ) : null}
          </div>
        ) : null}

        {pipelines.length === 0 ? (
          <div className="rounded-2xl bg-apple-canvas px-4 py-8 text-center text-[13px] text-zinc-500">
            还没有产线。新建一条，把重复的派活流程固定下来。
          </div>
        ) : (
          <ul className="grid list-none gap-2 p-0">
            {pipelines.map((pipeline) => (
              <li key={pipeline.id} className="rounded-xl border border-hairline bg-white px-3 py-2.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-medium text-zinc-900">{pipeline.name}</span>
                      <span
                        className={badge(
                          pipeline.status === "published"
                            ? "ok"
                            : pipeline.status === "draft"
                              ? "warn"
                              : "muted",
                        )}
                      >
                        {pipeline.status === "published"
                          ? "已发布"
                          : pipeline.status === "draft"
                            ? "草稿"
                            : "已归档"}
                      </span>
                      <span className={badge(pipeline.enabled ? "ok" : "muted")}>
                        {pipeline.enabled ? "启用中" : "已停用"}
                      </span>
                      <span className={badge()}>{pipeline.steps.length} 步</span>
                      {countPipelineParams(pipeline) > 0 ? (
                        <span className={badge()}>参数 {countPipelineParams(pipeline)}</span>
                      ) : null}
                      {pipeline.scheduleIntervalMinutes ? (
                        <span className={badge("blue")}>
                          每 {pipeline.scheduleIntervalMinutes} 分钟
                        </span>
                      ) : null}
                      {pipeline.archiveFolder ? (
                        <span className={badge("blue")}>
                          归档 · {folderLabel(pipeline.archiveFolder)}
                        </span>
                      ) : null}
                    </div>
                    {pipeline.description ? (
                      <p className={`${meta} mt-1`}>{pipeline.description}</p>
                    ) : null}
                    <p className={`${meta} mt-1`}>
                      {pipeline.steps
                        .map(
                          (step, index) =>
                            `${index + 1}. ${step.title}（${step.aiEmployeeName}${
                              step.optional ? " · 可选" : ""
                            }${step.gate === "manual" ? " · 卡点" : ""}）`,
                        )
                        .join(" → ")}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {pipeline.status === "published" ? (
                      <button
                        type="button"
                        className={`${btnBlue} !px-3 !py-1 text-[12px]`}
                        disabled={busy === pipeline.id || !pipeline.enabled}
                        onClick={() => requestRun(pipeline)}
                      >
                        {busy === pipeline.id ? "运行中…" : "运行"}
                      </button>
                    ) : pipeline.status === "draft" && canManage ? (
                      <button
                        type="button"
                        className={`${btnBlue} !px-3 !py-1 text-[12px]`}
                        disabled={busy === pipeline.id}
                        onClick={() => requestRun(pipeline)}
                      >
                        {busy === pipeline.id ? "试跑中…" : "试跑"}
                      </button>
                    ) : null}
                    {canManage && pipeline.status === "draft" ? (
                      <button
                        type="button"
                        className={`${btnGhost} !px-3 !py-1 text-[12px]`}
                        disabled={busy === pipeline.id}
                        onClick={() => setConfirmTarget({ type: "publish", pipeline })}
                      >
                        发布
                      </button>
                    ) : null}
                    {canManage && pipeline.status !== "draft" ? (
                      <button
                        type="button"
                        className={`${btnGhost} !px-3 !py-1 text-[12px]`}
                        disabled={busy === pipeline.id}
                        onClick={() => setConfirmTarget({ type: "archive", pipeline })}
                      >
                        归档
                      </button>
                    ) : null}
                    {canManage ? (
                      <button
                        type="button"
                        className={`${btnGhost} !px-3 !py-1 text-[12px]`}
                        disabled={busy === pipeline.id}
                        onClick={() => toggle(pipeline.id, !pipeline.enabled)}
                      >
                        {pipeline.enabled ? "停用" : "启用"}
                      </button>
                    ) : null}
                  </div>
                </div>

                {canManage ? (
                  <div className="mt-2 grid gap-2 rounded-xl bg-apple-canvas px-3 py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={meta}>收口归档</span>
                      <Select
                        className="w-auto"
                        value={pipeline.archiveFolder ?? ""}
                        aria-label="产线收口归档目录"
                        disabled={busy === pipeline.id}
                        onValueChange={(value) => changeArchiveFolder(pipeline.id, value)}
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
                        <span className={badge("ok")}>
                          已启用 {pipeline.webhookTokenHint ?? ""}
                        </span>
                      ) : (
                        <span className={badge("muted")}>未启用</span>
                      )}
                      <button
                        type="button"
                        className={`${linkBtn} text-[11px]`}
                        disabled={busy === pipeline.id}
                        onClick={() => rotateWebhook(pipeline.id)}
                      >
                        {pipeline.webhookEnabled ? "重置令牌" : "生成令牌"}
                      </button>
                      {pipeline.webhookEnabled ? (
                        <button
                          type="button"
                          className={`${linkBtn} text-[11px]`}
                          disabled={busy === pipeline.id}
                          onClick={() => disableWebhook(pipeline.id)}
                        >
                          停用 Webhook
                        </button>
                      ) : null}
                    </div>

                    {webhookToken?.pipelineId === pipeline.id ? (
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
                            disabled={busy === pipeline.id}
                            onChange={(event) =>
                              toggleEvent(pipeline.id, option.value, event.target.checked)
                            }
                          />
                          {option.label}
                        </label>
                      ))}
                    </div>
                  </div>
                ) : pipeline.webhookEnabled || pipeline.eventTypes.length > 0 ? (
                  <p className={`${meta} mt-2`}>
                    Webhook {pipeline.webhookEnabled ? "已启用" : "未启用"} · 已订阅{" "}
                    {pipeline.eventTypes.length} 类事件
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
      )}

      <SectionCard
        title="运行记录"
        desc="产线只负责批量派活；执行进度与验收在 AI 员工页完成。"
        right={<span className={badge()}>{runs.length} 条</span>}
      >
        {runs.length === 0 ? (
          <p className={`${meta}`}>还没有运行记录。点击产线的「运行」开始。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className={TABLE_PRESET_CLASS}>
              <thead>
                <tr>
                  <th>产线</th>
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
                    <td>{run.pipelineName}</td>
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

      <PipelineRunDetailDialog
        runId={detailRunId}
        onClose={() => setDetailRunId(null)}
      />

      <PipelineRunDialog
        key={runTarget?.pipeline.id ?? "none"}
        open={runTarget !== null}
        pipeline={runTarget?.pipeline ?? null}
        preview={runTarget?.preview ?? false}
        pending={busy !== null && busy === runTarget?.pipeline.id}
        onCancel={() => {
          if (busy === null) setRunTarget(null);
        }}
        onConfirm={(params) => {
          if (runTarget) {
            void executeRun(runTarget.pipeline.id, params, runTarget.preview);
          }
        }}
      />

      <ConfirmDialog
        open={confirmTarget !== null}
        title={confirmTarget?.type === "archive" ? "归档产线" : "发布产线"}
        description={
          confirmTarget?.type === "archive"
            ? "归档后不能发起新的正式运行，历史运行记录保留；重新发布可解除归档。"
            : "发布后定时、Webhook 与事件才能触发；定义版本会推进。"
        }
        confirmLabel={confirmTarget?.type === "archive" ? "归档" : "发布"}
        danger={confirmTarget?.type === "archive"}
        pending={busy !== null && busy === confirmTarget?.pipeline.id}
        onConfirm={() => {
          if (!confirmTarget) return;
          if (confirmTarget.type === "archive") {
            void archive(confirmTarget.pipeline.id);
          } else {
            void publish(confirmTarget.pipeline.id);
          }
        }}
        onCancel={() => {
          if (busy === null) setConfirmTarget(null);
        }}
      />
    </>
  );
}
