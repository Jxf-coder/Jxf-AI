"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type DragEvent,
} from "react";
import { useRouter } from "next/navigation";

import { FileText, Loader2, Mail, Paperclip, Send, X } from "lucide-react";

import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import {
  btnBlue,
  btnGhost,
  fieldLabel,
  input,
  meta,
  pageSubtitle,
  pageTitle,
  pageWrap,
} from "@/components/knowledge/tokens";
import { UnifiedEmailEditor, type UnifiedEmailEditorHandle } from "@/components/mail/UnifiedEmailEditor";
import { buildSignatureBlock, joinBodyAndSignature } from "@/components/mail/composeHtml";
import { formatMailSize } from "@/lib/mail/format";
import type { MailAccountOption, MailComposeLibrary } from "@/lib/mail/types";
import { mailDateText, replaceMailVariables } from "@/lib/mail/variables";

import { saveMailDraft, sendMail } from "../actions";
import { ComposeContactSidebar } from "./ComposeContactSidebar";
import { searchMailRecipients, type RecipientSuggestion } from "./actions";

const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 40 * 1024 * 1024;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** 反向隧道 / 弱网下请求可能长时间不返回，超时后恢复按钮，避免一直停在「发送中」 */
const REQUEST_TIMEOUT_MS = 180_000;

function withRequestTimeout<T>(task: Promise<T>, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), REQUEST_TIMEOUT_MS);
    task.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function defaultScheduleValue(): string {
  const when = new Date(Date.now() + 10 * 60 * 1000);
  const pad = (value: number) => `${value}`.padStart(2, "0");
  return `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}T${pad(
    when.getHours(),
  )}:${pad(when.getMinutes())}`;
}

export interface ComposeInitial {
  accountId: string;
  to: string[];
  /** 收件人邮箱 → 姓名，用于「收件人名字」变量 */
  toNames: Record<string, string>;
  /** 「客户名字」变量的取值 */
  customerName: string;
  cc: string;
  bcc: string;
  subject: string;
  bodyHtml: string;
  threadKey: string;
  draftId: string;
  crmAccountId: string;
  crmContactId: string;
  forwardMessageId: string;
  dsnRequested: boolean;
  mdnRequested: boolean;
  signaturePreviewHtml: string;
  /** 需要发信服务内嵌签名图时回传的签名 ID */
  signatureId: string;
  /** 当前选中的签名记录 ID（下拉回显） */
  signatureSelectedId: string;
}

/** 已经落盘的附件引用（报价单 PDF 等）：发送时按 storageKey 交给服务端读取 */
export interface ComposeAttachment {
  name: string;
  mime: string;
  sizeBytes: number;
  storageKey: string;
}

interface Recipient {
  email: string;
  name: string;
}

/** 按 storageKey 去重，避免同一已落盘附件被重复挂载（同名不同文件应各自保留） */
function dedupeAttachments(list: ComposeAttachment[]): ComposeAttachment[] {
  const seenKeys = new Set<string>();
  const result: ComposeAttachment[] = [];
  for (const item of list) {
    if (!item?.storageKey || !item.name) {
      continue;
    }
    if (seenKeys.has(item.storageKey)) {
      continue;
    }
    seenKeys.add(item.storageKey);
    result.push(item);
  }
  return result.slice(0, MAX_ATTACHMENTS);
}

function nameFromEmail(email: string): string {
  return email.split("@")[0] ?? email;
}

/** 抄送输入框是逗号分隔文本：解析成去重后的邮箱列表（小写） */
function parseCcEmails(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[;,\s]+/)
        .map((item) => item.trim().toLowerCase())
        .filter((item) => EMAIL_PATTERN.test(item)),
    ),
  ];
}

export function ComposeClient({
  accounts,
  library,
  initial,
  notice,
  quoteId = "",
  contractId = "",
  initialAttachments = [],
  noticeToast,
  allCustomers = false,
}: {
  accounts: MailAccountOption[];
  library: MailComposeLibrary;
  initial: ComposeInitial;
  notice?: string;
  /** 报价来源：发送时回传 quoteId 供服务端复核审批状态 */
  quoteId?: string;
  /** 合同来源：发送时回传 contractId 供服务端复核审批状态 */
  contractId?: string;
  /** 服务端已落盘的默认附件（报价单 PDF） */
  initialAttachments?: ComposeAttachment[];
  /** 进入页面时的一次性非阻塞提示（无绑定发件箱、PDF 生成失败等） */
  noticeToast?: { message: string; tone?: "info" | "error" };
  /** L1：客户联系方式侧边栏可检索租户全部客户 */
  allCustomers?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const editorRef = useRef<UnifiedEmailEditorHandle | null>(null);

  const [accountId, setAccountId] = useState(initial.accountId);
  const [draftId, setDraftId] = useState(initial.draftId);
  const [recipients, setRecipients] = useState<Recipient[]>(() =>
    initial.to.map((email) => ({ email, name: initial.toNames[email] ?? "" })),
  );
  const [recipientInput, setRecipientInput] = useState("");
  const [suggestions, setSuggestions] = useState<RecipientSuggestion[]>([]);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [cc, setCc] = useState(initial.cc);
  const [bcc, setBcc] = useState(initial.bcc);
  const [subject, setSubject] = useState(initial.subject);
  const [bodyHtml, setBodyHtml] = useState(initial.bodyHtml);
  const [signaturePreviewHtml, setSignaturePreviewHtml] = useState(initial.signaturePreviewHtml);
  const [signatureEmbedId, setSignatureEmbedId] = useState(initial.signatureId);
  const [signatureSelectedId, setSignatureSelectedId] = useState(initial.signatureSelectedId);
  const [files, setFiles] = useState<File[]>([]);
  const [savedAttachments, setSavedAttachments] = useState<ComposeAttachment[]>(() =>
    dedupeAttachments(initialAttachments),
  );
  const [pendingAction, setPendingAction] = useState<"draft" | "send" | null>(null);
  const actionRef = useRef(false);
  /** 请求中：按钮统一禁用并显示进度，避免重复提交与“看起来没反应” */
  const busy = pending || pendingAction !== null;
  const [dragActive, setDragActive] = useState(false);
  const [dsnRequested, setDsnRequested] = useState(initial.dsnRequested);
  const [mdnRequested, setMdnRequested] = useState(initial.mdnRequested);
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [scheduledAt, setScheduledAt] = useState(defaultScheduleValue);

  const templates = library.templates;
  const hasAccount = accounts.length > 0;

  // 进入页面时的一次性提示：无绑定发件箱回退、默认 PDF 生成失败等
  useEffect(() => {
    if (noticeToast?.message) {
      toast(noticeToast.message, noticeToast.tone ?? "info");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 收件人联想：输入 1 个字符后按姓名 / 邮箱查客户联系人与客户档案
  useEffect(() => {
    const keyword = recipientInput.trim();
    if (keyword.length < 1) {
      setSuggestions([]);
      setSuggestOpen(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const result = await searchMailRecipients({ keyword });
      if (cancelled) {
        return;
      }
      if (result.ok) {
        setSuggestions(result.items.filter((item) => !recipients.some((row) => row.email === item.email)));
        setSuggestOpen(true);
      }
    }, 240);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipientInput]);

  const nameByEmail = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of recipients) {
      if (item.name) {
        map.set(item.email, item.name);
      }
    }
    return map;
  }, [recipients]);

  function addRecipient(email: string, name = ""): void {
    const normalized = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(normalized)) {
      toast(`「${email}」不是有效邮箱`, "error");
      return;
    }
    setRecipients((current) =>
      current.some((item) => item.email === normalized)
        ? current
        : [...current, { email: normalized, name }],
    );
  }

  function commitRecipientInput(): void {
    const raw = recipientInput.trim().replace(/[;,\s]+$/, "");
    if (!raw) {
      return;
    }
    for (const item of raw.split(/[;,\s]+/).filter(Boolean)) {
      addRecipient(item);
    }
    setRecipientInput("");
    setSuggestions([]);
    setSuggestOpen(false);
  }

  function removeRecipient(email: string): void {
    setRecipients((current) => current.filter((item) => item.email !== email));
  }

  /** 抄送追加：保留已有抄送、去重，不覆盖 */
  function addCc(email: string): void {
    const normalized = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(normalized)) {
      toast(`「${email}」不是有效邮箱`, "error");
      return;
    }
    setCc((current) => {
      if (parseCcEmails(current).includes(normalized)) {
        return current;
      }
      const trimmed = current.trim().replace(/[;,\s]+$/, "");
      return trimmed ? `${trimmed}, ${normalized}` : normalized;
    });
  }

  function addFiles(incoming: File[]): void {
    const accepted: File[] = [];
    for (const file of incoming) {
      if (file.size > MAX_ATTACHMENT_BYTES) {
        toast(`附件「${file.name}」超过单文件 25MB 限制`, "error");
        continue;
      }
      accepted.push(file);
    }
    if (accepted.length === 0) {
      return;
    }
    toast(
      accepted.length === 1
        ? `已添加附件：${accepted[0].name}（发送时一并上传）`
        : `已添加 ${accepted.length} 个附件，发送时一并上传`,
    );
    setFiles((current) => {
      // 已保存的草稿/报价附件也占用附件名额
      const limit = Math.max(0, MAX_ATTACHMENTS - savedAttachments.length);
      const next = [...current, ...accepted];
      if (next.length > limit) {
        toast(`最多 ${MAX_ATTACHMENTS} 个附件，已保留前 ${limit} 个`, "error");
      }
      return next.slice(0, limit);
    });
  }

  /** 只有拖入文件时才启用拖拽反馈，避免正文拖动/选区误触 */
  function isFileDrag(event: DragEvent<HTMLElement>): boolean {
    return Array.from(event.dataTransfer?.types ?? []).includes("Files");
  }

  function handleFormDragOver(event: DragEvent<HTMLDivElement>): void {
    if (!isFileDrag(event)) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDragActive(true);
  }

  function handleFormDragLeave(event: DragEvent<HTMLDivElement>): void {
    if (!isFileDrag(event)) {
      return;
    }
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) {
      return;
    }
    setDragActive(false);
  }

  function handleFormDrop(event: DragEvent<HTMLDivElement>): void {
    if (!isFileDrag(event)) {
      return;
    }
    setDragActive(false);
    // 编辑器或附件区已经处理过的 drop 不再重复添加
    if (event.defaultPrevented) {
      return;
    }
    event.preventDefault();
    addFiles(Array.from(event.dataTransfer.files ?? []));
  }

  /** 与群发共用同一套占位符解析器：收件人名字/客户名字/邮箱/主题/日期 */
  function replaceVariables(source: string, html = false): string {
    const primary = recipients[0];
    const name = primary ? nameByEmail.get(primary.email) || nameFromEmail(primary.email) : "";
    return replaceMailVariables(
      source,
      {
        email: primary?.email ?? "",
        subject: subject.trim(),
        dateText: mailDateText(),
        recipientName: name || "客户",
        customerName: initial.customerName.trim() || "客户",
      },
      { html },
    );
  }

  /** 切换签名只更新签名区块，不动正文 */
  function selectSignature(id: string): void {
    setSignatureSelectedId(id);
    if (!id) {
      setSignaturePreviewHtml("");
      setSignatureEmbedId("");
      return;
    }
    const picked = library.signatures.find((item) => item.id === id);
    if (!picked) {
      setSignaturePreviewHtml("");
      setSignatureEmbedId("");
      return;
    }
    const built = buildSignatureBlock(picked);
    setSignaturePreviewHtml(built.previewHtml);
    setSignatureEmbedId(built.embedId);
  }

  /** 模板插入到光标处；主题为空时带出模板主题，不覆盖已写正文 */
  function handleTemplateApplied(templateId: string): void {
    const picked = templates.find((item) => item.id === templateId);
    if (picked && !subject.trim() && picked.subject.trim()) {
      setSubject(picked.subject);
    }
  }

  function buildFormData(options?: { includeSignature?: boolean }): FormData {
    const includeSignature = options?.includeSignature !== false;
    const formData = new FormData();
    formData.set("accountId", accountId);
    formData.set("to", recipients.map((item) => item.email).join(", "));
    formData.set("cc", cc);
    formData.set("bcc", bcc);
    formData.set("subject", subject);
    // 正文与签名分区编辑：发信时拼成完整 HTML（含签名图片位置），草稿只存正文
    const rawHtml = editorRef.current?.getHtml() ?? "";
    const html = replaceVariables(
      includeSignature ? joinBodyAndSignature(rawHtml, signaturePreviewHtml) : rawHtml,
      true,
    );
    const text = replaceVariables(editorRef.current?.getText() ?? "");
    formData.set("bodyHtml", html);
    formData.set("body", text);
    // 关联客户不展示给用户：由页面按来源带入，发信服务另会按收件人邮箱兜底匹配
    formData.set("crmAccountId", initial.crmAccountId);
    formData.set("crmContactId", initial.crmContactId);
    formData.set("dsnRequested", dsnRequested ? "1" : "0");
    formData.set("mdnRequested", mdnRequested ? "1" : "0");
    formData.set("signatureId", signatureEmbedId);
    if (scheduleEnabled) {
      const when = new Date(scheduledAt);
      if (!Number.isNaN(when.getTime())) {
        formData.set("scheduledAt", when.toISOString());
      }
    }
    if (draftId) {
      formData.set("draftId", draftId);
    }
    if (initial.threadKey) {
      formData.set("threadKey", initial.threadKey);
    }
    if (initial.forwardMessageId) {
      formData.set("forwardMessageId", initial.forwardMessageId);
    }
    for (const file of files) {
      formData.append("attachments", file);
    }
    // 报价来源：回传 quoteId 与已落盘的默认附件引用，服务端会复核审批状态
    if (quoteId) {
      formData.set("quoteId", quoteId);
      if (savedAttachments.length > 0) {
        formData.set(
          "quoteAttachments",
          JSON.stringify(
            savedAttachments.map((item) => ({
              name: item.name,
              mime: item.mime,
              sizeBytes: item.sizeBytes,
              storageKey: item.storageKey,
            })),
          ),
        );
      }
    } else if (draftId) {
      // 草稿附件：始终回传保留列表（可能为空），服务端只接受该草稿目录下的存储 key
      formData.set(
        "draftAttachments",
        JSON.stringify(
          savedAttachments.map((item) => ({
            name: item.name,
            mime: item.mime,
            sizeBytes: item.sizeBytes,
            storageKey: item.storageKey,
          })),
        ),
      );
    }
    if (contractId) {
      formData.set("contractId", contractId);
      if (savedAttachments.length > 0) {
        formData.set(
          "contractAttachments",
          JSON.stringify(
            savedAttachments.map((item) => ({
              name: item.name,
              mime: item.mime,
              sizeBytes: item.sizeBytes,
              storageKey: item.storageKey,
            })),
          ),
        );
      }
    }
    return formData;
  }

  function submit(saveDraft: boolean): void {
    if (actionRef.current) {
      return;
    }
    if (!accountId) {
      toast("请选择发件邮箱", "error");
      return;
    }
    if (!saveDraft) {
      if (recipients.length === 0) {
        toast("请至少填写一个收件人", "error");
        return;
      }
      if (!subject.trim()) {
        toast("请填写主题", "error");
        return;
      }
      if (!(editorRef.current?.getText() ?? "").trim()) {
        toast("请填写正文", "error");
        return;
      }
    }
    const totalBytes =
      files.reduce((sum, file) => sum + file.size, 0) +
      savedAttachments.reduce((sum, item) => sum + (Number(item.sizeBytes) || 0), 0);
    if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      toast("附件总大小超过 40MB 限制，请减少或压缩附件", "error");
      return;
    }

    if (!saveDraft && scheduleEnabled) {
      const when = new Date(scheduledAt);
      if (Number.isNaN(when.getTime())) {
        toast("请选择有效的定时发送时间", "error");
        return;
      }
      if (when.getTime() < Date.now() + 60_000) {
        toast("定时发送时间需晚于当前时间至少 1 分钟", "error");
        return;
      }
      if (when.getTime() > Date.now() + 30 * 24 * 3600 * 1000) {
        toast("定时发送时间不能超过 30 天", "error");
        return;
      }
    }

    actionRef.current = true;
    setPendingAction(saveDraft ? "draft" : "send");
    const hadDraft = Boolean(draftId);
    startTransition(async () => {
      try {
        if (saveDraft) {
          const result = await withRequestTimeout(
            saveMailDraft(buildFormData({ includeSignature: false })),
            "保存草稿超时，请刷新页面确认是否已保存",
          );
          toast(result.message, result.ok ? "success" : "error");
          if (!result.ok) {
            return;
          }
          // 新建草稿时服务端返回 ID 与附件清单：直接回显，避免再次保存时重复建草稿
          if (result.draftId) {
            setDraftId(result.draftId);
          }
          setSavedAttachments(result.attachments);
          setFiles([]);
          if (!hadDraft && result.draftId) {
            // 新草稿首次保存后把 ID 写进地址栏，刷新/再次打开都能回到同一份草稿
            router.replace(`/crm/mail/compose?draftId=${result.draftId}`);
          } else {
            router.refresh();
          }
          return;
        }
        const result = await withRequestTimeout(
          sendMail(buildFormData()),
          "发送超时，请到邮件中心确认是否已经发出",
        );
        toast(result.message, result.ok ? "success" : "error");
        if (!result.ok) {
          return;
        }
        setFiles([]);
        // 定时发信留在当前页，方便继续查看或调整
        if (scheduleEnabled) {
          router.refresh();
          return;
        }
        // 由其他页面 window.open 打开的标签页可直接关闭；否则回到邮件中心
        window.setTimeout(() => {
          if (window.opener) {
            window.close();
          } else {
            router.push("/crm/mail");
          }
        }, 600);
      } catch (error) {
        // 网络中断 / 服务端异常时给出明确反馈，避免按钮一直停在“发送中”且没有任何提示
        const prefix = saveDraft ? "保存草稿失败" : "发送失败";
        toast(
          error instanceof Error && error.message
            ? `${prefix}：${error.message}`
            : `${prefix}，请检查网络后重试`,
          "error",
        );
      } finally {
        actionRef.current = false;
        setPendingAction(null);
      }
    });
  }

  return (
    <section className={pageWrap}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className={pageTitle}>{draftId ? "编辑草稿" : "写邮件"}</h1>
          <p className={pageSubtitle}>
            发件邮箱默认为当前登录账号；收件人支持多选，抄送可手动输入或粘贴。发送成功后自动归档到匹配的客户档案。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className={btnGhost} disabled={busy} onClick={() => submit(true)}>
            {pendingAction === "draft" ? "保存中…" : draftId ? "更新草稿" : "保存草稿"}
          </button>
          <button
            type="button"
            className={btnBlue}
            disabled={busy || !hasAccount}
            onClick={() => submit(false)}
          >
            {pendingAction === "send" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            {pendingAction === "send" ? "发送中…" : "发送"}
          </button>
        </div>
      </div>

      {!hasAccount ? (
        <div className="mt-4 rounded-xl bg-amber-50 px-3 py-2.5 text-[12px] leading-relaxed text-amber-700">
          当前没有可发信的邮箱，请先在「邮件设置」中绑定并启用后再发信。
        </div>
      ) : null}
      {notice ? (
        <div className="mt-4 rounded-xl bg-apple-canvas px-3 py-2.5 text-[12px] leading-relaxed text-zinc-600">
          {notice}
        </div>
      ) : null}

      <div className="mt-4 grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_19rem]">
        <div
          className="relative rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-6"
          onDragEnter={handleFormDragOver}
          onDragOver={handleFormDragOver}
          onDragLeave={handleFormDragLeave}
          onDrop={handleFormDrop}
        >
          {dragActive ? (
            <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-apple-blue/60 bg-apple-blue-soft/70 backdrop-blur-[1px]">
              <div className="flex flex-col items-center gap-1.5 rounded-2xl bg-white/95 px-6 py-4 text-center shadow-lg">
                <Paperclip className="h-5 w-5 text-apple-blue" />
                <p className="text-[13px] font-semibold text-apple-blue">松开即可添加附件</p>
                <p className="text-[11px] text-zinc-500">单文件 25MB · 最多 10 个</p>
              </div>
            </div>
          ) : null}
        <div className="grid gap-3.5 sm:grid-cols-2">
          <label>
            <span className={fieldLabel}>发件邮箱 *</span>
            <Select
              field
              className="w-full"
              value={accountId}
              onValueChange={setAccountId}
              options={accounts.map((account) => ({
                value: account.id,
                label: account.displayName ? `${account.email} · ${account.displayName}` : account.email,
              }))}
            />
          </label>

          <div>
            <span className={fieldLabel}>收件人 *（多选）</span>
            <div className="relative">
              <div className={`${input} flex min-h-[38px] flex-wrap items-center gap-1.5 py-1.5`}>
                {recipients.map((item) => (
                  <span
                    key={item.email}
                    className="inline-flex max-w-full items-center gap-1 rounded-full bg-apple-blue-soft px-2 py-0.5 text-[11.5px] text-apple-blue"
                    title={item.name ? `${item.name} · ${item.email}` : item.email}
                  >
                    <span className="min-w-0 truncate">{item.name || item.email}</span>
                    <button
                      type="button"
                      aria-label={`移除${item.email}`}
                      className="shrink-0 rounded-full p-0.5 hover:bg-white/60"
                      onClick={() => removeRecipient(item.email)}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
                <input
                  value={recipientInput}
                  onChange={(event) => setRecipientInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === "," || event.key === ";" || event.key === "Tab") {
                      if (recipientInput.trim()) {
                        event.preventDefault();
                        commitRecipientInput();
                      }
                    }
                    if (event.key === "Backspace" && !recipientInput && recipients.length > 0) {
                      removeRecipient(recipients[recipients.length - 1].email);
                    }
                  }}
                  onBlur={() => {
                    // 失焦时延迟收起，便于点击候选项
                    window.setTimeout(() => setSuggestOpen(false), 150);
                  }}
                  placeholder={recipients.length === 0 ? "输入邮箱或姓名搜索" : "继续添加"}
                  className="min-w-[120px] flex-1 border-0 bg-transparent p-0 text-[12.5px] outline-none placeholder:text-zinc-400"
                />
              </div>
              {suggestOpen && suggestions.length > 0 ? (
                <ul className="absolute left-0 top-full z-30 mt-1 w-full overflow-hidden rounded-xl border border-black/[0.06] bg-white py-1 shadow-xl">
                  {suggestions.map((item) => (
                    <li key={item.email}>
                      <button
                        type="button"
                        className="flex w-full items-baseline gap-2 px-3 py-1.5 text-left hover:bg-apple-canvas"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => {
                          addRecipient(item.email, item.name);
                          setRecipientInput("");
                          setSuggestions([]);
                          setSuggestOpen(false);
                        }}
                      >
                        <span className="truncate text-[12.5px] text-zinc-900">{item.name || item.email}</span>
                        <span className="truncate text-[11px] text-zinc-400">{item.email}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </div>

          <label>
            <span className={fieldLabel}>抄送</span>
            <input
              className={input}
              value={cc}
              onChange={(event) => setCc(event.target.value)}
              placeholder="多个地址用逗号分隔，可直接粘贴"
            />
          </label>
          <label>
            <span className={fieldLabel}>密送</span>
            <input
              className={input}
              value={bcc}
              onChange={(event) => setBcc(event.target.value)}
              placeholder="可选"
            />
          </label>

          <label className="sm:col-span-2">
            <span className={fieldLabel}>主题 *</span>
            <input
              className={input}
              value={subject}
              maxLength={500}
              onChange={(event) => setSubject(event.target.value)}
            />
          </label>

          <div className="sm:col-span-2">
            <span className={fieldLabel}>
              正文 *（工具栏可插入表格/图片/链接、关键词、模板与签名；签名单独展示不会覆盖正文）
            </span>
            <UnifiedEmailEditor
              ref={editorRef}
              value={bodyHtml}
              onChange={setBodyHtml}
              placeholder="请输入邮件正文，支持把文件拖到这里作为附件"
              onDropFiles={addFiles}
              className="mt-1"
              autoFocus
              templates={templates.map((item) => ({ id: item.id, name: item.name, body: item.body }))}
              onTemplateApplied={handleTemplateApplied}
              quickReplies={library.quickReplies}
              signatures={library.signatures.map((item) => ({
                value: item.id,
                label: item.accountId ? `${item.name} · ${item.accountEmail || "邮箱已解绑"}` : `${item.name}（通用）`,
              }))}
              signatureId={signatureSelectedId}
              onSelectSignature={selectSignature}
              signatureHtml={signaturePreviewHtml}
            />
          </div>

          <div className="sm:col-span-2">
            <span className={fieldLabel}>
              附件
              {files.length + savedAttachments.length > 0
                ? `（${files.length + savedAttachments.length}）`
                : ""}
            </span>
            <div
              className={`mt-1 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed px-3 py-2.5 text-[12px] transition-colors ${
                dragActive
                  ? "border-apple-blue/50 bg-apple-blue-soft/40 text-apple-blue"
                  : "border-black/[0.08] bg-apple-canvas text-zinc-600"
              }`}
            >
              <span className="inline-flex items-center gap-1.5">
                <Paperclip className="h-3.5 w-3.5" />
                把文件拖到这里，或
                <label className="cursor-pointer text-apple-blue hover:underline">
                  选择附件
                  <input
                    type="file"
                    multiple
                    className="hidden"
                    onChange={(event) => {
                      addFiles(Array.from(event.target.files ?? []));
                      event.target.value = "";
                    }}
                  />
                </label>
                （单文件 25MB，最多 10 个）
              </span>
              {dragActive ? <span className="text-[11px] font-medium">松开即可添加附件</span> : null}
            </div>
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
                      className="shrink-0 rounded-lg px-1.5 py-0.5 text-[11px] text-zinc-500 hover:bg-rose-50 hover:text-rose-600"
                      onClick={() => setFiles((current) => current.filter((_, item) => item !== index))}
                    >
                      移除
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {savedAttachments.length > 0 ? (
              <ul className="mt-2 divide-y divide-black/[0.04] rounded-xl border border-black/[0.05]">
                {savedAttachments.map((item) => (
                  <li key={item.storageKey} className="flex items-center gap-2 px-3 py-2">
                    <FileText className="h-3.5 w-3.5 shrink-0 text-apple-blue" />
                    <span className="min-w-0 flex-1 truncate text-[12px] text-zinc-700">{item.name}</span>
                    <span className="shrink-0 rounded-full bg-apple-blue-soft px-1.5 py-0.5 text-[10px] text-apple-blue">
                      {quoteId ? "报价单 PDF" : contractId ? "合同附件" : "已保存附件"}
                    </span>
                    <span className="shrink-0 text-[10px] tabular-nums text-zinc-400">
                      {formatMailSize(item.sizeBytes)}
                    </span>
                    <button
                      type="button"
                      className="shrink-0 rounded-lg px-1.5 py-0.5 text-[11px] text-zinc-500 hover:bg-rose-50 hover:text-rose-600"
                      onClick={() =>
                        setSavedAttachments((current) =>
                          current.filter((entry) => entry.storageKey !== item.storageKey),
                        )
                      }
                    >
                      移除
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          <div className="flex flex-col gap-2 sm:col-span-2">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 rounded border-zinc-300"
                  checked={dsnRequested}
                  onChange={(event) => setDsnRequested(event.target.checked)}
                />
                <span className="text-[12px] leading-relaxed text-zinc-600">
                  请求送达回执
                  <span className="text-zinc-400">（默认勾选；需对方服务器支持 DSN）</span>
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
                  请求已读回执
                  <span className="text-zinc-400">（可选；需收件人客户端同意）</span>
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
                  <span className="text-zinc-400">（到点由后台发送，关闭页面不影响）</span>
                </span>
              </label>
            </div>
            {scheduleEnabled ? (
              <label className="flex flex-wrap items-center gap-2">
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
        </div>

        <p className={`${meta} mt-3 flex items-center gap-1.5`}>
          <Mail className="h-3.5 w-3.5" />
          关联客户已按来源与收件人邮箱自动匹配，无需手动选择。
        </p>
        </div>

        <ComposeContactSidebar
          initialAccountId={initial.crmAccountId}
          selectedEmails={recipients.map((item) => item.email)}
          selectedCcEmails={parseCcEmails(cc)}
          allCustomers={allCustomers}
          onAddRecipient={addRecipient}
          onAddCc={addCc}
        />
      </div>
    </section>
  );
}
