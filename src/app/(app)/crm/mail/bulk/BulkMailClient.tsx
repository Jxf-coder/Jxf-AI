"use client";

import { useMemo, useRef, useState } from "react";

import Link from "next/link";

import {
  Bold,
  CheckCircle2,
  Clock,
  Eraser,
  FileText,
  Italic,
  Link2,
  List,
  ListOrdered,
  Loader2,
  Paperclip,
  Strikethrough,
  Underline,
  Upload,
  X,
} from "lucide-react";

import { Modal } from "@/components/ui/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { badge, btnBlue, btnGhost, fieldLabel, input, meta } from "@/components/knowledge/tokens";
import { EmptyState } from "@/components/knowledge/EmptyState";
import { formatMailSize } from "@/lib/mail/format";
import type { MailComposeLibrary } from "@/lib/mail/types";

import { createMailCampaign } from "./actions";

/** 与服务端 createMailCampaign 的限制保持一致 */
const SUGGESTED_MAX_RECIPIENTS = 5000;
const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 40 * 1024 * 1024;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 发送间隔（秒）：0 表示连续发送 */
const INTERVAL_OPTIONS = [0, 5, 10, 30, 60];

/** 关键字只做逐封替换，不依赖后端模板变量 */
const KEYWORDS = [
  { token: "{{email}}", label: "收件人邮箱" },
  { token: "{{subject}}", label: "邮件主题" },
  { token: "{{date}}", label: "当前日期" },
];

export interface BulkMailAccount {
  id: string;
  email: string;
  displayName: string;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function toParagraphs(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => `<p>${line ? escapeHtml(line) : "<br>"}</p>`)
    .join("");
}

/** 拆分粘贴/导入文本：空白、逗号、分号、顿号都当作分隔符 */
function parseRecipients(raw: string): { accepted: string[]; invalid: number; invalidSample: string[] } {
  const parts = raw
    .split(/[\s,;，；、]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  const accepted: string[] = [];
  const invalidSample: string[] = [];
  let invalid = 0;
  for (const part of parts) {
    if (!EMAIL_PATTERN.test(part)) {
      invalid += 1;
      if (invalidSample.length < 3) {
        invalidSample.push(part);
      }
      continue;
    }
    if (!accepted.includes(part)) {
      accepted.push(part);
    }
  }
  return { accepted, invalid, invalidSample };
}

function defaultScheduleValue(): string {
  const when = new Date(Date.now() + 10 * 60 * 1000);
  const pad = (value: number) => `${value}`.padStart(2, "0");
  return `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}T${pad(
    when.getHours(),
  )}:${pad(when.getMinutes())}`;
}

/**
 * 邮件群发：只负责组装任务并提交，实际发送由后台 runner 逐封推进。
 * 定时发信由 scheduled_at 控制；阅读跟踪没有跟踪像素能力，保持置灰说明。
 */
export function BulkMailClient({
  accounts,
  library,
}: {
  accounts: BulkMailAccount[];
  library: MailComposeLibrary;
}) {
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const [rotationEnabled, setRotationEnabled] = useState(false);
  const [rotationIds, setRotationIds] = useState<string[]>([]);
  const [replyTo, setReplyTo] = useState(accounts[0]?.email ?? "");
  const [replyToTouched, setReplyToTouched] = useState(false);
  const [intervalSeconds, setIntervalSeconds] = useState(5);
  const [dsnRequested, setDsnRequested] = useState(true);
  const [mdnRequested, setMdnRequested] = useState(false);
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [scheduledAt, setScheduledAt] = useState(defaultScheduleValue());

  const [recipientInput, setRecipientInput] = useState("");
  const [recipients, setRecipients] = useState<string[]>([]);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");

  const [subject, setSubject] = useState("");
  const [bodyHtml, setBodyHtml] = useState("");
  const [templatePick, setTemplatePick] = useState("");
  const [quickPick, setQuickPick] = useState("");
  const [keywordPick, setKeywordPick] = useState("");
  const [signatureId, setSignatureId] = useState("");
  const [signatureApplied, setSignatureApplied] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("https://");
  const [linkError, setLinkError] = useState<string | null>(null);

  const [files, setFiles] = useState<File[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState<{ id: string; message: string } | null>(null);

  const editorRef = useRef<HTMLDivElement | null>(null);

  const templates = library.templates;
  const signatures = library.signatures;
  const quickReplies = library.quickReplies;
  const selectedSignature = signatures.find((item) => item.id === signatureId) ?? null;

  const senderIds = useMemo(() => {
    if (!rotationEnabled) {
      return accounts.filter((account) => account.id === accountId).map((account) => account.id);
    }
    return accounts.filter((account) => rotationIds.includes(account.id)).map((account) => account.id);
  }, [accounts, accountId, rotationEnabled, rotationIds]);

  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);

  function syncEditor() {
    setBodyHtml(editorRef.current?.innerHTML ?? "");
  }

  function setEditorHtml(html: string) {
    if (editorRef.current) {
      editorRef.current.innerHTML = html;
    }
    setBodyHtml(html);
  }

  function exec(command: string, value?: string) {
    editorRef.current?.focus();
    document.execCommand(command, false, value);
    syncEditor();
  }

  function insertHtml(html: string) {
    if (!html) {
      return;
    }
    editorRef.current?.focus();
    document.execCommand("insertHTML", false, html);
    syncEditor();
  }

  function insertLink() {
    const url = linkUrl.trim();
    if (!/^(https?:\/\/|mailto:)/i.test(url)) {
      setLinkError("请输入以 http://、https:// 或 mailto: 开头的地址");
      return;
    }
    exec("createLink", url);
    setLinkOpen(false);
  }

  function addRecipients(raw: string): number {
    const value = raw.trim();
    if (!value) {
      toast("请输入邮箱地址", "info");
      return 0;
    }
    const { accepted, invalid, invalidSample } = parseRecipients(value);
    if (invalid > 0) {
      toast(
        invalidSample.length > 0
          ? `${invalid} 个地址格式不正确：${invalidSample.join("、")}`
          : `${invalid} 个地址格式不正确`,
        "error",
      );
    }
    if (accepted.length === 0) {
      if (invalid === 0) {
        toast("这些地址已在收件人列表中", "info");
      }
      return 0;
    }

    const seen = new Set(recipients);
    const merged = [...recipients];
    let added = 0;
    let duplicated = 0;
    for (const email of accepted) {
      if (seen.has(email)) {
        duplicated += 1;
        continue;
      }
      seen.add(email);
      merged.push(email);
      added += 1;
    }
    const limited = merged.slice(0, SUGGESTED_MAX_RECIPIENTS);
    const overflow = merged.length - limited.length;
    setRecipients(limited);

    if (added > 0) {
      toast(`已添加 ${added} 个收件人`, "success");
    }
    if (duplicated > 0) {
      toast(`${duplicated} 个地址已在列表中，已跳过`, "info");
    }
    if (overflow > 0) {
      toast(`单批最多 ${SUGGESTED_MAX_RECIPIENTS} 个收件人，已忽略 ${overflow} 个`, "error");
    }
    return added;
  }

  function toggleRotationAccount(id: string) {
    setRotationIds((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  }

  function handleAccountChange(next: string) {
    setAccountId(next);
    if (!replyToTouched) {
      setReplyTo(accounts.find((account) => account.id === next)?.email ?? "");
    }
  }

  function clearForm() {
    setRecipients([]);
    setRecipientInput("");
    setSubject("");
    setEditorHtml("");
    setFiles([]);
    setSignatureId("");
    setSignatureApplied(false);
    setTemplatePick("");
    setQuickPick("");
    setCreated(null);
  }

  function validationError(): string {
    if (accounts.length === 0) {
      return "当前没有可发信邮箱，请先在「邮件设置」里启用账号";
    }
    if (recipients.length === 0) {
      return "请先添加收件人";
    }
    if (!subject.trim()) {
      return "请填写主题";
    }
    if (!(editorRef.current?.innerText ?? "").trim()) {
      return "请填写正文";
    }
    if (replyTo.trim() && !EMAIL_PATTERN.test(replyTo.trim())) {
      return "回复地址格式不正确";
    }
    if (senderIds.length === 0) {
      return "请选择至少一个发件邮箱";
    }
    if (files.length > MAX_ATTACHMENTS) {
      return `附件最多 ${MAX_ATTACHMENTS} 个`;
    }
    if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      return "附件总大小超过 40MB，请减少或压缩后再提交";
    }
    if (scheduleEnabled) {
      const when = new Date(scheduledAt);
      if (Number.isNaN(when.getTime())) {
        return "请选择有效的定时发送时间";
      }
      if (when.getTime() < Date.now() + 60_000) {
        return "定时发送时间需晚于当前时间至少 1 分钟";
      }
      if (when.getTime() > Date.now() + 30 * 24 * 3600 * 1000) {
        return "定时发送时间不能超过 30 天";
      }
    }
    return "";
  }

  async function handleSubmit() {
    const error = validationError();
    if (error) {
      toast(error, "error");
      return;
    }
    const formData = new FormData();
    for (const id of senderIds) {
      formData.append("accountIds", id);
    }
    formData.set("recipients", recipients.join("\n"));
    formData.set("subject", subject.trim());
    formData.set("body", editorRef.current?.innerText ?? "");
    formData.set("bodyHtml", editorRef.current?.innerHTML ?? "");
    formData.set("replyTo", replyTo.trim());
    formData.set("intervalSeconds", String(intervalSeconds));
    formData.set("dsnRequested", dsnRequested ? "1" : "0");
    formData.set("mdnRequested", mdnRequested ? "1" : "0");
    if (signatureApplied && signatureId) {
      formData.set("signatureId", signatureId);
    }
    if (scheduleEnabled) {
      const when = new Date(scheduledAt);
      formData.set("scheduledAt", when.toISOString());
    }
    for (const file of files) {
      formData.append("attachments", file);
    }

    setSubmitting(true);
    setCreated(null);
    try {
      const result = await createMailCampaign(formData);
      if (result.ok) {
        toast(result.message, "success");
        setCreated({ id: result.campaignId ?? "", message: result.message });
      } else {
        toast(result.message, "error");
      }
    } catch (submitError) {
      toast(submitError instanceof Error ? submitError.message : "提交任务失败", "error");
    } finally {
      setSubmitting(false);
    }
  }

  if (accounts.length === 0) {
    return (
      <EmptyState className="mt-4">
        当前没有可发信的邮箱。请先在「邮件设置」中绑定账号并确认你拥有该邮箱的发信权限。
      </EmptyState>
    );
  }

  return (
    <div className="mt-4 flex flex-col gap-3">
      {/* 顶部：操作区 + 收件人 + 发件配置 */}
      <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={btnBlue} disabled={submitting} onClick={() => void handleSubmit()}>
            {submitting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                提交中
              </>
            ) : (
              "提交群发任务"
            )}
          </button>
          <button type="button" className={btnGhost} disabled={submitting} onClick={clearForm}>
            清空
          </button>
          <Link href="/crm/mail/bulk/tasks" className="text-[12px] text-apple-blue hover:underline">
            查看群发任务
          </Link>
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <span className={badge("muted")}>
              收件人 <span className="ml-1 tabular-nums">{recipients.length}</span>
            </span>
            <span className={badge("muted")}>间隔 {intervalSeconds}s</span>
            {scheduleEnabled ? <span className={badge("blue")}>定时发送</span> : null}
            {rotationEnabled && senderIds.length > 1 ? (
              <span className={badge("blue")}>{senderIds.length} 个邮箱轮流</span>
            ) : null}
          </div>
        </div>
        <p className={`${meta} mt-1.5`}>
          任务由后台异步发送，提交后可关闭当前页面；附件只在提交时上传一次，后台按批次复用。
        </p>

        {created ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-emerald-100 bg-emerald-50 px-3 py-2.5">
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
            <span className="text-[12px] text-emerald-700">{created.message}</span>
            <Link
              href="/crm/mail/bulk/tasks"
              className="ml-auto text-[12px] font-medium text-emerald-700 underline decoration-emerald-300 hover:decoration-emerald-500"
            >
              前往任务记录
            </Link>
          </div>
        ) : null}

        <div className="mt-3">
          <span className={fieldLabel}>收件人 *</span>
          <div className="flex flex-wrap items-center gap-2">
            <input
              className={`${input} min-w-0 flex-1 basis-full sm:basis-0`}
              value={recipientInput}
              onChange={(event) => setRecipientInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addRecipients(recipientInput);
                  setRecipientInput("");
                }
              }}
              onPaste={(event) => {
                // 粘贴多个地址时直接解析，单个地址仍按普通文本进入输入框
                const pasted = event.clipboardData.getData("text");
                if (/[\s,;，；、]/.test(pasted.trim())) {
                  event.preventDefault();
                  addRecipients(pasted);
                }
              }}
              placeholder="输入或粘贴邮箱，回车添加；支持批量粘贴"
            />
            <button
              type="button"
              className={btnGhost}
              onClick={() => {
                addRecipients(recipientInput);
                setRecipientInput("");
              }}
            >
              添加
            </button>
            <button type="button" className={btnGhost} onClick={() => setImportOpen(true)}>
              <Upload className="h-3.5 w-3.5" />
              文本导入
            </button>
          </div>
          {recipients.length > 0 ? (
            <>
              <div className="mt-2 flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
                {recipients.map((email) => (
                  <span
                    key={email}
                    className="inline-flex max-w-full items-center gap-1 rounded-full bg-apple-canvas px-2.5 py-1 text-[12px] text-zinc-700"
                  >
                    <span className="min-w-0 truncate">{email}</span>
                    <button
                      type="button"
                      aria-label={`移除 ${email}`}
                      className="shrink-0 rounded-full p-0.5 text-zinc-400 transition-colors hover:bg-rose-50 hover:text-rose-600"
                      onClick={() =>
                        setRecipients((current) => current.filter((item) => item !== email))
                      }
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
              <div className="mt-1.5 flex items-center justify-between gap-2">
                <span className={meta}>
                  共 <span className="tabular-nums">{recipients.length}</span> 个收件人，已自动去重与格式校验
                </span>
                <button
                  type="button"
                  className="text-[11px] text-zinc-500 transition-colors hover:text-rose-600"
                  onClick={() => setRecipients([])}
                >
                  一键清空
                </button>
              </div>
            </>
          ) : (
            <p className={`${meta} mt-1.5`}>
              后台逐封发送；单批最多 {SUGGESTED_MAX_RECIPIENTS} 个收件人，超出请分批提交。
            </p>
          )}
        </div>

        <label className="mt-3 block">
          <span className={fieldLabel}>主题 *</span>
          <input
            className={input}
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
            maxLength={500}
            placeholder="邮件主题"
          />
        </label>

        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label>
            <span className={fieldLabel}>发件邮箱 *</span>
            <Select
              field
              className="w-full"
              value={accountId}
              onValueChange={handleAccountChange}
              options={accounts.map((account) => ({
                value: account.id,
                label: account.displayName
                  ? `${account.email} · ${account.displayName}`
                  : account.email,
              }))}
            />
          </label>
          <label>
            <span className={fieldLabel}>回复地址</span>
            <input
              className={input}
              value={replyTo}
              onChange={(event) => {
                setReplyTo(event.target.value);
                setReplyToTouched(true);
              }}
              placeholder="默认与发件邮箱一致"
              maxLength={320}
            />
          </label>
          <label>
            <span className={fieldLabel}>发送间隔</span>
            <Select
              field
              className="w-full"
              value={String(intervalSeconds)}
              onValueChange={(value) => setIntervalSeconds(Number(value) || 0)}
              options={INTERVAL_OPTIONS.map((seconds) => ({
                value: String(seconds),
                label: seconds === 0 ? "连续发送（不等待）" : `${seconds} 秒 / 封`,
              }))}
            />
          </label>
          <label className="flex items-start gap-2 pt-6">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 rounded border-zinc-300"
              checked={rotationEnabled}
              onChange={(event) => {
                const checked = event.target.checked;
                setRotationEnabled(checked);
                if (checked && rotationIds.length === 0) {
                  setRotationIds(accounts.map((account) => account.id));
                }
              }}
            />
            <span className="text-[12px] leading-relaxed text-zinc-600">
              发件邮箱循环
              <span className="text-zinc-400">（多邮箱轮流发信，降低单账号频率）</span>
            </span>
          </label>
        </div>

        {rotationEnabled ? (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 rounded-xl bg-apple-canvas px-3 py-2">
            <span className="text-[11px] font-semibold text-zinc-500">参与轮流：</span>
            {accounts.map((account) => {
              const active = rotationIds.includes(account.id);
              return (
                <button
                  key={account.id}
                  type="button"
                  onClick={() => toggleRotationAccount(account.id)}
                  className={`inline-flex max-w-full items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${
                    active
                      ? "border-apple-blue/15 bg-white text-apple-blue"
                      : "border-black/[0.06] bg-transparent text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  <span className="min-w-0 truncate">{account.email}</span>
                </button>
              );
            })}
          </div>
        ) : null}

        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 rounded border-zinc-300"
              checked={dsnRequested}
              onChange={(event) => setDsnRequested(event.target.checked)}
            />
            <span className="text-[12px] leading-relaxed text-zinc-600">
              送达回执
              <span className="text-zinc-400">（需对方服务器支持 DSN）</span>
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 rounded border-zinc-300"
              checked={mdnRequested}
              onChange={(event) => setMdnRequested(event.target.checked)}
            />
            <span className="text-[12px] leading-relaxed text-zinc-600">
              已读回执
              <span className="text-zinc-400">（需收件人客户端同意）</span>
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 rounded border-zinc-300"
              checked={scheduleEnabled}
              onChange={(event) => setScheduleEnabled(event.target.checked)}
            />
            <span className="text-[12px] leading-relaxed text-zinc-600">
              定时发信
              <span className="text-zinc-400">（交由后台在指定时间开始发送）</span>
            </span>
          </label>
          <label className="flex items-start gap-2 opacity-60">
            <input type="checkbox" disabled className="mt-0.5 h-4 w-4 rounded border-zinc-300" />
            <span className="text-[12px] leading-relaxed text-zinc-500">
              阅读跟踪
              <span className="text-zinc-400">（未接入跟踪像素，未开放）</span>
            </span>
          </label>
        </div>

        {scheduleEnabled ? (
          <label className="mt-2 flex flex-wrap items-center gap-2">
            <span className={`${fieldLabel} mb-0`}>发送时间</span>
            <input
              type="datetime-local"
              className={`${input} w-auto`}
              value={scheduledAt}
              onChange={(event) => setScheduledAt(event.target.value)}
            />
            <span className={meta}>需晚于当前时间 1 分钟，最多 30 天内</span>
          </label>
        ) : null}
      </div>

      {/* 正文编辑 + 附件 */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12 lg:items-start">
        <div className="flex flex-col rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5 lg:col-span-9">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              field
              className="w-auto min-w-[150px]"
              value={templatePick}
              onValueChange={setTemplatePick}
              options={
                templates.length > 0
                  ? [
                      { value: "", label: "选择模板…" },
                      ...templates.map((item) => ({ value: item.id, label: item.name })),
                    ]
                  : [{ value: "", label: "暂无邮件模板" }]
              }
            />
            <button
              type="button"
              className={btnGhost}
              disabled={templates.length === 0 || !templatePick}
              onClick={() => {
                const picked = templates.find((item) => item.id === templatePick);
                if (!picked) {
                  toast("请先选择邮件模板", "info");
                  return;
                }
                // 插入到光标处，不覆盖已有正文；主题为空时带入模板标题
                insertHtml(toParagraphs(picked.body));
                if (!subject.trim() && picked.subject.trim()) {
                  setSubject(picked.subject);
                }
                toast(`已插入模板「${picked.name}」`, "success");
              }}
            >
              插入模板
            </button>
            {templates.length === 0 ? (
              <Link href="/crm/mail/settings" className="text-[11px] text-apple-blue hover:underline">
                去邮件设置添加模板
              </Link>
            ) : null}
            {signatures.length > 0 ? (
              <>
                <Select
                  field
                  className="w-auto min-w-[150px]"
                  value={signatureId}
                  onValueChange={(value) => {
                    setSignatureId(value);
                    setSignatureApplied(false);
                  }}
                  options={[
                    { value: "", label: "选择签名…" },
                    ...signatures.map((item) => ({
                      value: item.id,
                      label: item.accountId
                        ? `${item.name} · ${item.accountEmail || "邮箱已解绑"}`
                        : `${item.name}（通用）`,
                    })),
                  ]}
                />
                <button
                  type="button"
                  className={btnGhost}
                  disabled={!selectedSignature}
                  onClick={() => {
                    if (!selectedSignature) {
                      return;
                    }
                    if (selectedSignature.text.trim()) {
                      insertHtml(toParagraphs(selectedSignature.text));
                    }
                    if (selectedSignature.imageUrl) {
                      setSignatureApplied(true);
                    }
                  }}
                >
                  插入签名
                </button>
              </>
            ) : null}
            <Select
              field
              className="w-auto min-w-[150px]"
              value={quickPick}
              disabled={quickReplies.length === 0}
              onValueChange={(value) => {
                setQuickPick("");
                const picked = quickReplies.find((item) => item.id === value);
                if (picked) {
                  insertHtml(toParagraphs(picked.content));
                }
              }}
              options={
                quickReplies.length > 0
                  ? [
                      { value: "", label: "插入常用语…" },
                      ...quickReplies.map((item) => ({ value: item.id, label: item.title })),
                    ]
                  : [{ value: "", label: "暂无常用语" }]
              }
            />
            {quickReplies.length === 0 ? (
              <Link href="/crm/mail/settings" className="text-[11px] text-apple-blue hover:underline">
                去邮件设置添加常用语
              </Link>
            ) : null}
            <Select
              field
              className="w-auto min-w-[150px]"
              value={keywordPick}
              onValueChange={(value) => {
                setKeywordPick("");
                const picked = KEYWORDS.find((item) => item.token === value);
                if (picked) {
                  insertHtml(`<p>${escapeHtml(picked.token)}</p>`);
                }
              }}
              options={[
                { value: "", label: "插入关键字…" },
                ...KEYWORDS.map((item) => ({ value: item.token, label: item.label })),
              ]}
            />
            {signatureApplied ? (
              <span className="text-[11px] text-zinc-400">
                已附带签名图片，发送时按公网图片地址渲染
              </span>
            ) : null}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-1 rounded-xl bg-apple-canvas px-2 py-1.5">
            {[
              { command: "bold", icon: Bold, label: "加粗" },
              { command: "italic", icon: Italic, label: "斜体" },
              { command: "underline", icon: Underline, label: "下划线" },
              { command: "strikeThrough", icon: Strikethrough, label: "删除线" },
            ].map((item) => (
              <button
                key={item.command}
                type="button"
                aria-label={item.label}
                title={item.label}
                className="rounded-lg p-1.5 text-zinc-600 transition-colors hover:bg-white hover:text-zinc-900"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => exec(item.command)}
              >
                <item.icon className="h-3.5 w-3.5" />
              </button>
            ))}
            <span className="mx-1 h-4 w-px bg-black/[0.06]" />
            <button
              type="button"
              aria-label="无序列表"
              title="无序列表"
              className="rounded-lg p-1.5 text-zinc-600 transition-colors hover:bg-white hover:text-zinc-900"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => exec("insertUnorderedList")}
            >
              <List className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="有序列表"
              title="有序列表"
              className="rounded-lg p-1.5 text-zinc-600 transition-colors hover:bg-white hover:text-zinc-900"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => exec("insertOrderedList")}
            >
              <ListOrdered className="h-3.5 w-3.5" />
            </button>
            <span className="mx-1 h-4 w-px bg-black/[0.06]" />
            <button
              type="button"
              aria-label="插入链接"
              title="插入链接"
              className="rounded-lg p-1.5 text-zinc-600 transition-colors hover:bg-white hover:text-zinc-900"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setLinkUrl("https://");
                setLinkError(null);
                setLinkOpen(true);
              }}
            >
              <Link2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="清除格式"
              title="清除格式"
              className="rounded-lg p-1.5 text-zinc-600 transition-colors hover:bg-white hover:text-zinc-900"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => exec("removeFormat")}
            >
              <Eraser className="h-3.5 w-3.5" />
            </button>
            <span className="ml-auto text-[11px] text-zinc-400">富文本正文，提交时做服务端白名单清洗</span>
          </div>

          <div className="relative mt-2 flex-1">
            {bodyHtml.trim() ? null : (
              <span className="pointer-events-none absolute left-3 top-2.5 text-[13px] text-zinc-400">
                正文内容…
              </span>
            )}
            <div
              ref={editorRef}
              contentEditable
              suppressContentEditableWarning
              onInput={syncEditor}
              onBlur={syncEditor}
              className="min-h-[360px] w-full rounded-xl bg-apple-canvas px-3.5 py-2.5 text-[13px] leading-relaxed text-zinc-900 outline-none transition-all duration-200 focus:bg-white focus:ring-2 focus:ring-apple-blue/20 [&_a]:text-apple-blue [&_blockquote]:border-l-2 [&_blockquote]:border-black/10 [&_blockquote]:pl-3 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:text-[14px] [&_h3]:font-semibold [&_li]:ml-5 [&_ol]:list-decimal [&_ol]:pl-1 [&_p]:mb-2 [&_ul]:list-disc [&_ul]:pl-1"
              role="textbox"
              aria-multiline="true"
              aria-label="邮件正文"
            />
          </div>
        </div>

        <div className="flex flex-col rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5 lg:col-span-3">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-[13px] font-semibold tracking-tight text-zinc-900">附件列表</h2>
            <span className="shrink-0 text-[10px] tabular-nums text-zinc-400">
              {files.length} 个 · {formatMailSize(totalBytes)}
            </span>
          </div>
          <label className="mt-3 flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-dashed border-black/[0.08] bg-apple-canvas px-3 py-2.5 text-[12px] text-zinc-600 transition-colors hover:bg-apple-hover-tint">
            <span className="inline-flex items-center gap-1.5">
              <Paperclip className="h-3.5 w-3.5" />
              选择附件
            </span>
            <span className="shrink-0 text-[11px] text-zinc-400">单文件 25MB</span>
            <input
              type="file"
              multiple
              className="hidden"
              onChange={(event) => {
                const incoming = Array.from(event.target.files ?? []).filter((file) => {
                  if (file.size > MAX_ATTACHMENT_BYTES) {
                    toast(`附件「${file.name}」超过单文件 25MB 限制`, "error");
                    return false;
                  }
                  return true;
                });
                setFiles((current) => {
                  const merged = [...current, ...incoming];
                  if (merged.length > MAX_ATTACHMENTS) {
                    toast(`附件最多 ${MAX_ATTACHMENTS} 个`, "error");
                  }
                  return merged.slice(0, MAX_ATTACHMENTS);
                });
                event.target.value = "";
              }}
            />
          </label>
          <p className={`${meta} mt-1.5`}>
            最多 {MAX_ATTACHMENTS} 个、合计不超过 40MB；只在提交任务时上传一次，后台按批次复用。
          </p>
          {files.length > 0 ? (
            <ul className="mt-2 divide-y divide-black/[0.04] rounded-xl border border-black/[0.05]">
              {files.map((file, index) => (
                <li key={`${file.name}-${index}`} className="flex items-center gap-2 px-3 py-2">
                  <FileText className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  <span className="min-w-0 flex-1 truncate text-[12px] text-zinc-700">{file.name}</span>
                  <span className="shrink-0 text-[10px] tabular-nums text-zinc-400">
                    {formatMailSize(file.size)}
                  </span>
                  <button
                    type="button"
                    aria-label={`移除附件 ${file.name}`}
                    className="shrink-0 rounded-lg p-1 text-zinc-400 transition-colors hover:bg-rose-50 hover:text-rose-600"
                    onClick={() => setFiles((current) => current.filter((_, item) => item !== index))}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className={`${meta} mt-3`}>还没有附件。</p>
          )}
          <div className="mt-3 rounded-xl bg-apple-canvas px-3 py-2">
            <p className="flex items-center gap-1.5 text-[11px] leading-relaxed text-zinc-500">
              <Clock className="h-3 w-3 shrink-0" />
              {scheduleEnabled
                ? "到点后由后台开始发送，间隔按任务配置执行。"
                : "提交后立即进入后台队列，离开页面不影响发送。"}
            </p>
          </div>
          {recipients.length > 0 && intervalSeconds > 0 ? (
            <p className={`${meta} mt-2`}>
              按当前间隔，后台预计耗时约{" "}
              <span className="tabular-nums">
                {Math.ceil(((recipients.length - 1) * intervalSeconds) / 60)}
              </span>{" "}
              分钟。
            </p>
          ) : null}
        </div>
      </div>

      <Modal
        open={importOpen}
        title="文本导入收件人"
        description={`单批最多 ${SUGGESTED_MAX_RECIPIENTS} 个`}
        onClose={() => setImportOpen(false)}
        footer={
          <>
            <button type="button" className={btnGhost} onClick={() => setImportOpen(false)}>
              取消
            </button>
            <button
              type="button"
              className={btnBlue}
              onClick={() => {
                const added = addRecipients(importText);
                if (added > 0) {
                  setImportText("");
                  setImportOpen(false);
                }
              }}
            >
              导入
            </button>
          </>
        }
      >
        <label className="block">
          <span className={fieldLabel}>粘贴收件人</span>
          <textarea
            className={`${input} min-h-[200px] resize-y`}
            value={importText}
            onChange={(event) => setImportText(event.target.value)}
            placeholder={"每行一个邮箱，也支持逗号、分号分隔；可直接粘贴 Excel 列\nbuyer@example.com"}
          />
        </label>
        <label className="mt-3 flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-dashed border-black/[0.08] bg-apple-canvas px-3 py-2.5 text-[12px] text-zinc-600 transition-colors hover:bg-apple-hover-tint">
          <span className="inline-flex items-center gap-1.5">
            <Upload className="h-3.5 w-3.5" />
            从 .txt / .csv 文件读取
          </span>
          <span className="shrink-0 text-[11px] text-zinc-400">选择文件</span>
          <input
            type="file"
            accept=".txt,.csv,text/plain,text/csv"
            className="hidden"
            onChange={async (event) => {
              const picked = event.target.files?.[0];
              if (picked) {
                const raw = await picked.text();
                setImportText((current) => (current.trim() ? `${current}\n${raw}` : raw));
              }
              event.target.value = "";
            }}
          />
        </label>
        <p className={`${meta} mt-2`}>导入时会自动去重、去除空白并丢弃格式不正确的地址。</p>
      </Modal>

      <ConfirmDialog
        open={linkOpen}
        title="插入链接"
        description="链接会应用到正文中选中的文字；先选中文字再插入。"
        confirmLabel="插入"
        onCancel={() => setLinkOpen(false)}
        onConfirm={insertLink}
      >
        <label className="confirm-field">
          <span className="font-medium text-zinc-700">链接地址</span>
          <input
            className={input}
            value={linkUrl}
            onChange={(event) => {
              setLinkUrl(event.target.value);
              setLinkError(null);
            }}
            placeholder="https://"
            autoFocus
          />
          {linkError ? <span className="text-rose-600">{linkError}</span> : null}
        </label>
      </ConfirmDialog>
    </div>
  );
}
