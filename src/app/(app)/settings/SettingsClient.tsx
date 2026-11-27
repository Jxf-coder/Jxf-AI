"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Field } from "@/components/knowledge/Field";
import { InlineMessage } from "@/components/knowledge/InlineMessage";
import { SectionCard } from "@/components/knowledge/SectionCard";
import { Select } from "@/components/ui/select";
import { TABLE_PRESET_CLASS } from "@/components/ui/table";
import {
  actions,
  badge,
  btnBlue,
  btnGhost,
  formGrid,
  input,
  inputInline,
  linkBtn,
  meta,
  type Tone,
} from "@/components/knowledge/tokens";
import {
  OPS_TASK_KIND_LABEL,
  type OpsTaskKind,
  type OpsTaskStatus,
  type OpsTaskView,
} from "@/lib/ops/types";
import {
  EXPERIENCE_CHANNELS,
  EXPERIENCE_MODEL_TIERS,
  EXPERIENCE_POLICY_LIMITS,
  EXPERIENCE_SIGNAL_LEVELS,
  type DepartmentChannelMatrix,
  type ExperienceChannelKey,
  type ExperiencePolicy,
} from "@/lib/knowledge/experience/policy-shared";
import type { DeliveryStatus } from "@/lib/settings/delivery-status";
import {
  CLEAR_API_KEY,
  type BrandingSettings,
  type EffectiveAiSummary,
  type PlatformSettingsView,
} from "@/lib/settings/types";

import {
  createOpsTaskAction,
  saveAiSettingsAction,
  saveAuditRetentionAction,
  saveBrandingAction,
  saveExperienceChannelsAction,
  saveExperiencePolicyAction,
  saveNotificationAction,
  testAiConnectionAction,
  testNotificationAction,
} from "./actions";
import { NotifyChannels } from "./NotifyChannels";

interface SettingsClientProps {
  settings: PlatformSettingsView;
  effective: EffectiveAiSummary;
  delivery: DeliveryStatus;
  opsTasks: OpsTaskView[];
  experiencePolicy: ExperiencePolicy;
  experienceChannels: DepartmentChannelMatrix[];
  version: string;
  appEnv: string;
}

interface Message {
  tone: "info" | "error";
  text: string;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function formatUtc(value: string | null): string {
  if (!value) {
    return "—";
  }
  return `${value.slice(0, 19).replace("T", " ")} UTC`;
}

function StatusBadge({ ok, text }: { ok: boolean; text: string }) {
  return <span className={badge(ok ? "ok" : "muted")}>{text}</span>;
}

const OPS_STATUS_LABEL: Record<OpsTaskStatus, string> = {
  queued: "排队中",
  running: "执行中",
  done: "已完成",
  failed: "失败",
};

function opsTone(status: OpsTaskStatus): Tone {
  if (status === "done") {
    return "ok";
  }
  if (status === "failed") {
    return "error";
  }
  return status === "running" ? "blue" : "warn";
}

function formatDuration(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return "—";
  }
  return value >= 1000 ? `${(value / 1000).toFixed(1)}s` : `${value}ms`;
}

function opsResultText(task: OpsTaskView): string {
  if (task.error) {
    return task.error;
  }
  const dir = task.result?.backup_dir;
  const from = task.result?.from;
  if (typeof dir === "string") {
    return dir;
  }
  if (typeof from === "string") {
    return `来源 ${from}`;
  }
  return "—";
}

export function SettingsClient({
  settings,
  effective,
  delivery,
  opsTasks,
  experiencePolicy,
  experienceChannels,
  version,
  appEnv,
}: SettingsClientProps) {
  const router = useRouter();
  const [brand, setBrand] = useState<BrandingSettings>(settings.branding);
  const [brandBusy, setBrandBusy] = useState(false);
  const [brandMessage, setBrandMessage] = useState<Message | null>(null);

  const [aiMode, setAiMode] = useState<"inherit" | "on" | "off">(
    settings.ai.enabled === null ? "inherit" : settings.ai.enabled ? "on" : "off",
  );
  const [baseUrl, setBaseUrl] = useState(settings.ai.baseUrl ?? "");
  const [modelPro, setModelPro] = useState(settings.ai.modelPro ?? "");
  const [modelFlash, setModelFlash] = useState(settings.ai.modelFlash ?? "");
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [keyConfigured, setKeyConfigured] = useState(settings.ai.keyConfigured);
  const [keyHint, setKeyHint] = useState(settings.ai.keyHint);
  const [aiBusy, setAiBusy] = useState(false);
  const [testBusy, setTestBusy] = useState(false);
  const [aiMessage, setAiMessage] = useState<Message | null>(null);

  const [retention, setRetention] = useState(settings.audit.retentionDays?.toString() ?? "");
  const [retentionBusy, setRetentionBusy] = useState(false);
  const [retentionMessage, setRetentionMessage] = useState<Message | null>(null);

  const [mailEnabled, setMailEnabled] = useState(settings.notifications.enabled);
  const [smtpHost, setSmtpHost] = useState(settings.notifications.smtpHost ?? "");
  const [smtpPort, setSmtpPort] = useState(settings.notifications.smtpPort?.toString() ?? "587");
  const [smtpUser, setSmtpUser] = useState(settings.notifications.smtpUser ?? "");
  const [smtpPass, setSmtpPass] = useState("");
  const [clearSmtpPass, setClearSmtpPass] = useState(false);
  const [passConfigured, setPassConfigured] = useState(settings.notifications.passConfigured);
  const [passHint, setPassHint] = useState(settings.notifications.passHint);
  const [mailRecipients, setMailRecipients] = useState(settings.notifications.to ?? "");
  const [mailBusy, setMailBusy] = useState(false);
  const [mailTestBusy, setMailTestBusy] = useState(false);
  const [mailMessage, setMailMessage] = useState<Message | null>(null);

  const [opsKind, setOpsKind] = useState<OpsTaskKind | null>(null);
  const [opsMessage, setOpsMessage] = useState<Message | null>(null);

  const [policy, setPolicy] = useState<ExperiencePolicy>(experiencePolicy);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [policyMessage, setPolicyMessage] = useState<Message | null>(null);

  const [matrix, setMatrix] = useState<DepartmentChannelMatrix[]>(experienceChannels);
  const [channelsBusy, setChannelsBusy] = useState(false);
  const [channelsMessage, setChannelsMessage] = useState<Message | null>(null);

  const hasActiveOps = opsTasks.some(
    (task) => task.status === "queued" || task.status === "running",
  );

  useEffect(() => {
    if (!hasActiveOps) {
      return;
    }
    const timer = setInterval(() => router.refresh(), 5_000);
    return () => clearInterval(timer);
  }, [hasActiveOps, router]);

  async function submitBranding() {
    setBrandBusy(true);
    setBrandMessage(null);
    try {
      const result = await saveBrandingAction(brand);
      setBrandMessage({ tone: result.ok ? "info" : "error", text: result.message });
    } finally {
      setBrandBusy(false);
    }
  }

  async function submitAi() {
    setAiBusy(true);
    setAiMessage(null);
    try {
      const result = await saveAiSettingsAction({
        enabled: aiMode,
        baseUrl,
        modelPro,
        modelFlash,
        apiKey: clearKey ? CLEAR_API_KEY : apiKey,
      });
      setAiMessage({ tone: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        setApiKey("");
        setClearKey(false);
        setKeyConfigured(Boolean(result.keyConfigured));
        setKeyHint(result.keyHint ?? null);
      }
    } finally {
      setAiBusy(false);
    }
  }

  async function runAiTest() {
    setTestBusy(true);
    setAiMessage(null);
    try {
      const result = await testAiConnectionAction();
      setAiMessage({ tone: result.ok ? "info" : "error", text: result.message });
    } finally {
      setTestBusy(false);
    }
  }

  async function submitRetention() {
    setRetentionBusy(true);
    setRetentionMessage(null);
    try {
      const parsed = retention.trim() ? Number.parseInt(retention.trim(), 10) : null;
      const result = await saveAuditRetentionAction(parsed !== null && Number.isFinite(parsed) ? parsed : null);
      setRetentionMessage({ tone: result.ok ? "info" : "error", text: result.message });
    } finally {
      setRetentionBusy(false);
    }
  }

  async function submitMail() {
    setMailBusy(true);
    setMailMessage(null);
    try {
      const parsedPort = smtpPort.trim() ? Number.parseInt(smtpPort.trim(), 10) : null;
      const result = await saveNotificationAction({
        enabled: mailEnabled,
        smtpHost,
        smtpPort: parsedPort !== null && Number.isFinite(parsedPort) ? parsedPort : null,
        smtpUser,
        smtpPass: clearSmtpPass ? CLEAR_API_KEY : smtpPass,
        to: mailRecipients,
      });
      setMailMessage({ tone: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        setSmtpPass("");
        setClearSmtpPass(false);
        setPassConfigured(Boolean(result.keyConfigured));
        setPassHint(result.keyHint ?? null);
      }
    } finally {
      setMailBusy(false);
    }
  }

  async function runMailTest() {
    setMailTestBusy(true);
    setMailMessage(null);
    try {
      const result = await testNotificationAction();
      setMailMessage({ tone: result.ok ? "info" : "error", text: result.message });
    } finally {
      setMailTestBusy(false);
    }
  }

  async function submitPolicy() {
    setPolicyBusy(true);
    setPolicyMessage(null);
    try {
      const result = await saveExperiencePolicyAction(policy);
      setPolicyMessage({ tone: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        router.refresh();
      }
    } finally {
      setPolicyBusy(false);
    }
  }

  async function submitChannels() {
    setChannelsBusy(true);
    setChannelsMessage(null);
    try {
      const inputs = matrix.flatMap((department) =>
        EXPERIENCE_CHANNELS.map((channel) => ({
          departmentId: department.departmentId,
          channel: channel.key as ExperienceChannelKey,
          enabled: department.channels[channel.key] ?? true,
        })),
      );
      const result = await saveExperienceChannelsAction(inputs);
      setChannelsMessage({ tone: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        router.refresh();
      }
    } finally {
      setChannelsBusy(false);
    }
  }

  function toggleChannel(departmentId: string, channel: string) {
    setMatrix((previous) =>
      previous.map((department) =>
        department.departmentId === departmentId
          ? {
              ...department,
              channels: {
                ...department.channels,
                [channel]: !(department.channels[channel] ?? true),
              },
            }
          : department,
      ),
    );
  }

  async function requestOpsTask(kind: OpsTaskKind, cold = false) {
    setOpsKind(kind);
    setOpsMessage(null);
    try {
      const result = await createOpsTaskAction(kind, cold);
      setOpsMessage({ tone: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        router.refresh();
      }
    } finally {
      setOpsKind(null);
    }
  }

  return (
    <>
      <SectionCard
        title="品牌与站点"
        desc="站点名称、登录页标题与全站主题色。保存后无需重建，下一次页面加载即生效。"
        right={<span className={meta}>{settings.updatedAt ? `最近更新 ${formatUtc(settings.updatedAt)}` : "使用默认值"}</span>}
      >
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-2xl border border-hairline bg-white px-3.5 py-3">
          <span
            className="inline-block h-2.5 w-2.5 rounded-full"
            style={{ backgroundColor: brand.brandPrimary }}
            aria-hidden="true"
          />
          <span className="text-[13px] font-semibold" style={{ color: brand.brandDeep }}>
            {brand.siteName || "站点名称"}
          </span>
          <span className={meta}>{brand.siteTagline}</span>
          <span
            className="ml-auto rounded-full px-2.5 py-0.5 text-[11px] font-medium"
            style={{ backgroundColor: brand.brandSoft, color: brand.brandPrimary }}
          >
            主题预览
          </span>
        </div>

        <div className={formGrid}>
          <Field label="站点名称">
            <input
              className={input}
              value={brand.siteName}
              maxLength={40}
              onChange={(event) => setBrand({ ...brand, siteName: event.target.value })}
              placeholder="例如：Jxf AI 工作台"
            />
          </Field>
          <Field label="副标题">
            <input
              className={input}
              value={brand.siteTagline}
              maxLength={120}
              onChange={(event) => setBrand({ ...brand, siteTagline: event.target.value })}
              placeholder="显示在登录页与浏览器描述中"
            />
          </Field>
          <Field label="品牌主色">
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label="品牌主色"
                className="h-9 w-12 rounded-lg border-0 bg-transparent p-0"
                value={brand.brandPrimary}
                onChange={(event) => setBrand({ ...brand, brandPrimary: event.target.value })}
              />
              <input
                className={inputInline}
                value={brand.brandPrimary}
                maxLength={7}
                onChange={(event) => setBrand({ ...brand, brandPrimary: event.target.value })}
              />
            </div>
          </Field>
          <Field label="品牌浅色（激活底色）">
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label="品牌浅色"
                className="h-9 w-12 rounded-lg border-0 bg-transparent p-0"
                value={brand.brandSoft}
                onChange={(event) => setBrand({ ...brand, brandSoft: event.target.value })}
              />
              <input
                className={inputInline}
                value={brand.brandSoft}
                maxLength={7}
                onChange={(event) => setBrand({ ...brand, brandSoft: event.target.value })}
              />
            </div>
          </Field>
          <Field label="品牌深色">
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label="品牌深色"
                className="h-9 w-12 rounded-lg border-0 bg-transparent p-0"
                value={brand.brandStrong}
                onChange={(event) => setBrand({ ...brand, brandStrong: event.target.value })}
              />
              <input
                className={inputInline}
                value={brand.brandStrong}
                maxLength={7}
                onChange={(event) => setBrand({ ...brand, brandStrong: event.target.value })}
              />
            </div>
          </Field>
          <Field label="品牌最深色">
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label="品牌最深色"
                className="h-9 w-12 rounded-lg border-0 bg-transparent p-0"
                value={brand.brandDeep}
                onChange={(event) => setBrand({ ...brand, brandDeep: event.target.value })}
              />
              <input
                className={inputInline}
                value={brand.brandDeep}
                maxLength={7}
                onChange={(event) => setBrand({ ...brand, brandDeep: event.target.value })}
              />
            </div>
          </Field>
        </div>

        <div className={actions}>
          <button type="button" className={btnBlue} disabled={brandBusy} onClick={submitBranding}>
            {brandBusy ? "保存中…" : "保存品牌"}
          </button>
          <button
            type="button"
            className={btnGhost}
            disabled={brandBusy}
            onClick={() => {
              setBrand(settings.branding);
              setBrandMessage(null);
            }}
          >
            还原为当前已保存值
          </button>
        </div>
        {brandMessage ? <InlineMessage tone={brandMessage.tone}>{brandMessage.text}</InlineMessage> : null}
      </SectionCard>

      <SectionCard
        title="模型 Key"
        desc="数据库中的配置会覆盖环境变量，保存后 Web 即时生效；Key 以 AES-256-GCM 加密入库，页面只显示末 4 位。"
        right={<StatusBadge ok={effective.enabled} text={effective.enabled ? "生成已启用" : "仅检索"} />}
      >
        <div className="mb-4 grid gap-2 sm:grid-cols-2">
          <div className="rounded-xl bg-apple-canvas px-3.5 py-2.5">
            <div className={meta}>当前生效 Base URL</div>
            <div className="break-all font-mono text-[12px] text-zinc-900">{effective.baseUrl}</div>
          </div>
          <div className="rounded-xl bg-apple-canvas px-3.5 py-2.5">
            <div className={meta}>当前生效 Key</div>
            <div className="font-mono text-[12px] text-zinc-900">
              {effective.apiKeyHint ?? "未配置（AI 生成将降级为纯关键词检索）"}
            </div>
          </div>
          <div className="rounded-xl bg-apple-canvas px-3.5 py-2.5">
            <div className={meta}>深度模型 / 轻量模型</div>
            <div className="font-mono text-[12px] text-zinc-900">
              {effective.chatModel} · {effective.fastModel}
            </div>
          </div>
          <div className="rounded-xl bg-apple-canvas px-3.5 py-2.5">
            <div className={meta}>向量 / OCR</div>
            <div className="text-[12px] text-zinc-900">
              {effective.embeddingEnabled ? "向量已配置" : "仅关键词"} ·{" "}
              {effective.ocrEnabled ? "OCR 已启用" : "OCR 关闭"}
            </div>
          </div>
        </div>

        <div className={formGrid}>
          <Field label="启用 AI 生成">
            <Select
              className="w-full"
              value={aiMode}
              onValueChange={(value) => setAiMode(value as "inherit" | "on" | "off")}
              options={[
                { value: "inherit", label: "跟随环境变量（JXF_AI_ENABLED）" },
                { value: "on", label: "强制开启" },
                { value: "off", label: "强制关闭（只做检索）" },
              ]}
            />
          </Field>
          <Field label="Base URL">
            <input
              className={input}
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder="留空跟随环境变量，例如 https://api.openai.com/v1"
            />
          </Field>
          <Field label="深度推理模型（pro）">
            <input
              className={input}
              value={modelPro}
              onChange={(event) => setModelPro(event.target.value)}
              placeholder="留空跟随环境变量"
            />
          </Field>
          <Field label="高频轻量模型（flash）">
            <input
              className={input}
              value={modelFlash}
              onChange={(event) => setModelFlash(event.target.value)}
              placeholder="留空跟随环境变量"
            />
          </Field>
          <Field label="API Key" className="block sm:col-span-2">
            <input
              type="password"
              className={input}
              value={apiKey}
              disabled={clearKey}
              autoComplete="new-password"
              onChange={(event) => setApiKey(event.target.value)}
              placeholder={
                keyConfigured
                  ? `已配置 ${keyHint ?? ""}，留空不修改`
                  : "粘贴新的 Key（保存后只显示末 4 位）"
              }
            />
          </Field>
        </div>

        <label className="mt-3 inline-flex items-center gap-2 text-[12px] text-zinc-600">
          <input
            type="checkbox"
            checked={clearKey}
            onChange={(event) => setClearKey(event.target.checked)}
          />
          清除已保存的 Key（回退到环境变量）
        </label>

        <div className={actions}>
          <button type="button" className={btnBlue} disabled={aiBusy} onClick={submitAi}>
            {aiBusy ? "保存中…" : "保存模型配置"}
          </button>
          <button type="button" className={btnGhost} disabled={testBusy} onClick={runAiTest}>
            {testBusy ? "测试中…" : "测试当前连接"}
          </button>
          {keyConfigured ? <span className={meta}>库内 Key：{keyHint ?? "已配置"}</span> : null}
        </div>
        {aiMessage ? <InlineMessage tone={aiMessage.tone}>{aiMessage.text}</InlineMessage> : null}
      </SectionCard>

      <SectionCard
        title="邮件通知"
        desc="连接器异常/恢复、运维任务失败与产线失败时发送邮件提醒。设置面优先于环境变量；SMTP 口令加密入库。"
        right={<StatusBadge ok={mailEnabled} text={mailEnabled ? "已启用" : "未启用"} />}
      >
        <div className={formGrid}>
          <Field label="启用邮件通知">
            <Select
              className="w-full"
              value={mailEnabled ? "on" : "off"}
              onValueChange={(value) => setMailEnabled(value === "on")}
              options={[
                { value: "off", label: "关闭" },
                { value: "on", label: "开启" },
              ]}
            />
          </Field>
          <Field label="SMTP_HOST">
            <input
              className={input}
              value={smtpHost}
              maxLength={255}
              onChange={(event) => setSmtpHost(event.target.value)}
              placeholder="例如 smtp.example.com"
            />
          </Field>
          <Field label="SMTP_PORT">
            <input
              type="number"
              min={1}
              max={65535}
              className={input}
              value={smtpPort}
              onChange={(event) => setSmtpPort(event.target.value)}
              placeholder="587（465 自动使用 TLS）"
            />
          </Field>
          <Field label="SMTP_USER">
            <input
              className={input}
              value={smtpUser}
              maxLength={255}
              onChange={(event) => setSmtpUser(event.target.value)}
              placeholder="登录用户名，留空为匿名发信"
            />
          </Field>
          <Field label="SMTP_PASS" className="block sm:col-span-2">
            <input
              type="password"
              className={input}
              value={smtpPass}
              disabled={clearSmtpPass}
              autoComplete="new-password"
              onChange={(event) => setSmtpPass(event.target.value)}
              placeholder={
                passConfigured
                  ? `已配置 ${passHint ?? ""}，留空不修改`
                  : "粘贴 SMTP 口令（保存后只显示末 4 位）"
              }
            />
          </Field>
          <Field label="收件人（逗号分隔）" className="block sm:col-span-2">
            <input
              className={input}
              value={mailRecipients}
              maxLength={500}
              onChange={(event) => setMailRecipients(event.target.value)}
              placeholder="ops@example.com, boss@example.com"
            />
          </Field>
        </div>

        <label className="mt-3 inline-flex items-center gap-2 text-[12px] text-zinc-600">
          <input
            type="checkbox"
            checked={clearSmtpPass}
            onChange={(event) => setClearSmtpPass(event.target.checked)}
          />
          清除已保存的 SMTP 口令（回退到环境变量）
        </label>

        <div className={actions}>
          <button type="button" className={btnBlue} disabled={mailBusy} onClick={submitMail}>
            {mailBusy ? "保存中…" : "保存邮件通知"}
          </button>
          <button type="button" className={btnGhost} disabled={mailTestBusy} onClick={runMailTest}>
            {mailTestBusy ? "发送中…" : "发送测试邮件"}
          </button>
          {passConfigured ? <span className={meta}>口令：{passHint ?? "已配置"}</span> : null}
        </div>
        {mailMessage ? <InlineMessage tone={mailMessage.tone}>{mailMessage.text}</InlineMessage> : null}

        <p className={`${meta} mt-3`}>
          环境变量兜底：<code className="font-mono">SMTP_HOST</code> /{" "}
          <code className="font-mono">SMTP_PORT</code> / <code className="font-mono">SMTP_USER</code> /{" "}
          <code className="font-mono">SMTP_PASS</code> /{" "}
          <code className="font-mono">NOTIFICATION_EMAIL_TO</code>。设置面保存过 SMTP_HOST 后以设置面为准。
        </p>
      </SectionCard>

      <NotifyChannels settings={settings.notifications} />

      <SectionCard
        title="审计与留存"
        desc="审计只追加不修改。留存清理由宿主机脚本执行，优先使用这里的配置。"
        right={<span className={badge()}>{settings.audit.totalEvents} 条事件</span>}
      >
        <div className="mb-4 grid gap-2 sm:grid-cols-2">
          <div className="rounded-xl bg-apple-canvas px-3.5 py-2.5">
            <div className={meta}>最早事件</div>
            <div className="text-[12px] text-zinc-900">{formatUtc(settings.audit.earliestEventAt)}</div>
          </div>
          <div className="rounded-xl bg-apple-canvas px-3.5 py-2.5">
            <div className={meta}>当前留存策略</div>
            <div className="text-[12px] text-zinc-900">
              {settings.audit.retentionDays ? `${settings.audit.retentionDays} 天` : "默认 365 天"}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <Field label="留存天数（30–3650，留空恢复默认）" className="block w-full sm:w-64">
            <input
              type="number"
              min={30}
              max={3650}
              className={input}
              value={retention}
              onChange={(event) => setRetention(event.target.value)}
              placeholder="365"
            />
          </Field>
          <button type="button" className={btnBlue} disabled={retentionBusy} onClick={submitRetention}>
            {retentionBusy ? "保存中…" : "保存留存"}
          </button>
        </div>
        {retentionMessage ? (
          <InlineMessage tone={retentionMessage.tone}>{retentionMessage.text}</InlineMessage>
        ) : null}

        <p className={`${meta} mt-3`}>
          清理命令：<code className="font-mono">npm run audit:prune -- --yes</code>（在宿主机仓库根目录执行；
          未指定 <code className="font-mono">--days</code> 时读取此配置）。
        </p>
        <div className={actions}>
          <Link className={linkBtn} href="/api/audit/export?format=csv">
            导出 CSV
          </Link>
          <Link className={linkBtn} href="/api/audit/export?format=jsonl">
            导出 JSONL
          </Link>
          <Link className={linkBtn} href="/admin/permissions?tab=audit">
            查看审计日志
          </Link>
        </div>
      </SectionCard>

      <SectionCard
        title="经验沉淀策略"
        desc="失败经验与验收备注的采集/提炼阈值。保存后新入队的 job 与新提炼立即使用新值；已产出的卡片不受影响。"
        right={<span className={badge()}>仅 L1 可改</span>}
      >
        <div className={formGrid}>
          {(Object.keys(EXPERIENCE_POLICY_LIMITS) as Array<keyof typeof EXPERIENCE_POLICY_LIMITS>).map(
            (key) => {
              const limit = EXPERIENCE_POLICY_LIMITS[key];
              return (
                <Field key={key} label={`${limit.label}（${limit.min}–${limit.max}）`}>
                  <input
                    type="number"
                    min={limit.min}
                    max={limit.max}
                    className={input}
                    value={policy[key]}
                    onChange={(event) =>
                      setPolicy({ ...policy, [key]: Number(event.target.value) })
                    }
                  />
                </Field>
              );
            },
          )}
          <Field label="模型档位">
            <Select
              className="w-full"
              value={policy.modelTier}
              onValueChange={(value) => setPolicy({ ...policy, modelTier: value })}
              options={EXPERIENCE_MODEL_TIERS.map((tier) => ({
                value: tier,
                label: tier === "pro" ? "pro · 深度模型" : "fast · 轻量模型",
              }))}
            />
          </Field>
          <Field label="成功后自动沉淀">
            <Select
              className="w-full"
              value={policy.autoCaptureSuccess ? "on" : "off"}
              onValueChange={(value) =>
                setPolicy({ ...policy, autoCaptureSuccess: value === "on" })
              }
              options={[
                { value: "off", label: "关闭（只采失败/退回/复盘）" },
                { value: "on", label: "开启（产线成功也入队）" },
              ]}
            />
          </Field>
        </div>

        <div className={actions}>
          <button type="button" className={btnBlue} disabled={policyBusy} onClick={submitPolicy}>
            {policyBusy ? "保存中…" : "保存策略"}
          </button>
          <button
            type="button"
            className={btnGhost}
            disabled={policyBusy}
            onClick={() => {
              setPolicy(experiencePolicy);
              setPolicyMessage(null);
            }}
          >
            还原为当前已保存值
          </button>
        </div>
        {policyMessage ? (
          <InlineMessage tone={policyMessage.tone}>{policyMessage.text}</InlineMessage>
        ) : null}

        <p className={`${meta} mt-3`}>
          最短字数决定「值不值得入队」；截断上限只保留头 30% + 关键段 + 尾 30%；
          冷却窗与去重窗口控制同一故障的合并；最小信号等级：
          {EXPERIENCE_SIGNAL_LEVELS.map((item) => item.label).join(" / ")}。人工复盘不受信号阈值限制。
        </p>
      </SectionCard>

      <SectionCard
        title="经验采集开关（部门 × 通道）"
        desc="关闭后该部门对应通道的来源不再入队；没有配置过的组合默认启用。"
        right={<span className={badge()}>{matrix.length} 个部门</span>}
      >
        {matrix.length === 0 ? (
          <div className="rounded-2xl bg-apple-canvas px-4 py-6 text-center text-[13px] text-zinc-500">
            还没有部门，先到组织管理创建部门。
          </div>
        ) : (
          <div className="max-h-96 overflow-auto">
            <table className="w-full border-separate border-spacing-y-1 text-[12px]">
              <thead>
                <tr className={`${meta} text-left`}>
                  <th className="sticky left-0 bg-white px-2 py-1 font-medium">部门</th>
                  {EXPERIENCE_CHANNELS.map((channel) => (
                    <th key={channel.key} className="px-2 py-1 text-center font-medium">
                      {channel.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {matrix.map((department) => (
                  <tr key={department.departmentId} className="bg-apple-canvas/60">
                    <td className="sticky left-0 bg-apple-canvas/60 px-2 py-1.5 text-zinc-800">
                      {department.departmentName}
                    </td>
                    {EXPERIENCE_CHANNELS.map((channel) => (
                      <td key={channel.key} className="px-2 py-1.5 text-center">
                        <input
                          type="checkbox"
                          aria-label={`${department.departmentName} · ${channel.label}`}
                          checked={department.channels[channel.key] ?? true}
                          onChange={() => toggleChannel(department.departmentId, channel.key)}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className={actions}>
          <button
            type="button"
            className={btnBlue}
            disabled={channelsBusy}
            onClick={submitChannels}
          >
            {channelsBusy ? "保存中…" : "保存采集开关"}
          </button>
          <button
            type="button"
            className={btnGhost}
            disabled={channelsBusy}
            onClick={() => {
              setMatrix(experienceChannels);
              setChannelsMessage(null);
            }}
          >
            还原为当前已保存值
          </button>
        </div>
        {channelsMessage ? (
          <InlineMessage tone={channelsMessage.tone}>{channelsMessage.text}</InlineMessage>
        ) : null}
      </SectionCard>

      <SectionCard
        title="交付与备份"
        desc="只读展示宿主机 backups/ 的备份与升级产物；执行仍由运维脚本完成。"
        right={<StatusBadge ok={delivery.available} text={delivery.available ? "备份目录已挂载" : "未挂载备份目录"} />}
      >
        <div className="mb-4 grid gap-2 sm:grid-cols-3">
          <div className="rounded-xl bg-apple-canvas px-3.5 py-2.5">
            <div className={meta}>应用版本</div>
            <div className="font-mono text-[12px] text-zinc-900">{version}</div>
          </div>
          <div className="rounded-xl bg-apple-canvas px-3.5 py-2.5">
            <div className={meta}>运行环境</div>
            <div className="font-mono text-[12px] text-zinc-900">{appEnv}</div>
          </div>
          <div className="rounded-xl bg-apple-canvas px-3.5 py-2.5">
            <div className={meta}>备份目录</div>
            <div className="break-all font-mono text-[12px] text-zinc-900">{delivery.backupDir}</div>
          </div>
        </div>

        {delivery.backups.length === 0 ? (
          <div className="rounded-2xl bg-apple-canvas px-4 py-6 text-center text-[13px] text-zinc-500">
            暂无备份产物。在宿主机执行 <code className="font-mono">npm run backup</code> 后刷新本页。
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className={TABLE_PRESET_CLASS}>
              <thead>
                <tr>
                  <th>备份</th>
                  <th>类型</th>
                  <th>时间</th>
                  <th>DB 版本</th>
                  <th>关键表</th>
                  <th>大小</th>
                </tr>
              </thead>
              <tbody>
                {delivery.backups.map((item) => (
                  <tr key={item.name}>
                    <td className="mono">{item.name}</td>
                    <td>{item.cold ? "冷备" : "热备"}</td>
                    <td className="mono">{formatUtc(item.createdAt)}</td>
                    <td className="mono">{item.dbVersion ?? "—"}</td>
                    <td className="mono">
                      {item.counts.users ?? "—"} 用户 / {item.counts.memberships ?? "—"} 任用
                    </td>
                    <td className="mono">{formatBytes(item.totalBytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          <div className="rounded-xl bg-apple-canvas px-3.5 py-2.5">
            <div className={meta}>最近升级</div>
            <div className="text-[12px] text-zinc-900">
              {delivery.lastUpgrade
                ? `${delivery.lastUpgrade.status} · ${formatUtc(delivery.lastUpgrade.startedAt)}${
                    delivery.lastUpgrade.rolledBackAt ? " · 已回滚" : ""
                  }`
                : "暂无升级记录"}
            </div>
          </div>
          <div className="rounded-xl bg-apple-canvas px-3.5 py-2.5">
            <div className={meta}>升级 / 回滚</div>
            <div className="font-mono text-[12px] text-zinc-900">npm run upgrade · npm run rollback</div>
          </div>
        </div>

        <p className={`${meta} mt-3`}>
          恢复演练：<code className="font-mono">npm run restore -- --from backups/&lt;stamp&gt; --verify</code>；
          完整健康面见{" "}
          <Link className={linkBtn} href="/health">
            系统健康状态
          </Link>
        </p>
      </SectionCard>

      <SectionCard
        title="运维任务"
        desc="由宿主机 runner 执行固定命令，Web 容器不持有 docker 权限。发起后保持本页打开会自动刷新状态。"
        right={
          hasActiveOps ? (
            <span className={badge("warn")}>
              {opsTasks.filter((task) => task.status === "queued" || task.status === "running").length} 个进行中
            </span>
          ) : (
            <span className={badge()}>{opsTasks.length} 条记录</span>
          )
        }
      >
        <div className={actions}>
          <button
            type="button"
            className={btnBlue}
            disabled={opsKind !== null}
            onClick={() => requestOpsTask("backup")}
          >
            {opsKind === "backup" ? "提交中…" : "发起备份（热备）"}
          </button>
          <button
            type="button"
            className={btnGhost}
            disabled={opsKind !== null}
            onClick={() => requestOpsTask("backup", true)}
          >
            发起冷备（短暂停应用）
          </button>
          <button
            type="button"
            className={btnGhost}
            disabled={opsKind !== null}
            onClick={() => requestOpsTask("restore_verify")}
          >
            {opsKind === "restore_verify" ? "提交中…" : "最近备份恢复演练"}
          </button>
        </div>
        {opsMessage ? <InlineMessage tone={opsMessage.tone}>{opsMessage.text}</InlineMessage> : null}

        {opsTasks.length === 0 ? (
          <div className="rounded-2xl bg-apple-canvas px-4 py-6 text-center text-[13px] text-zinc-500">
            还没有运维任务。确认宿主机已运行 <code className="font-mono">npm run ops:runner</code> 后再发起。
          </div>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className={TABLE_PRESET_CLASS}>
              <thead>
                <tr>
                  <th>类型</th>
                  <th>状态</th>
                  <th>发起时间</th>
                  <th>耗时</th>
                  <th>结果</th>
                </tr>
              </thead>
              <tbody>
                {opsTasks.map((task) => (
                  <tr key={task.id}>
                    <td>
                      {OPS_TASK_KIND_LABEL[task.kind]}
                      {task.cold ? " · 冷备" : ""}
                    </td>
                    <td>
                      <span className={badge(opsTone(task.status))}>{OPS_STATUS_LABEL[task.status]}</span>
                    </td>
                    <td className="mono">{formatUtc(task.requestedAt)}</td>
                    <td className="mono">{formatDuration(task.result?.duration_ms)}</td>
                    <td className="mono break-all">{opsResultText(task)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <p className={`${meta} mt-3`}>
          宿主机常驻：<code className="font-mono">npm run ops:runner</code>；也可用{" "}
          <code className="font-mono">--once</code> 交给 cron。未启动 runner 时任务会停在「排队中」。
        </p>
      </SectionCard>
    </>
  );
}
