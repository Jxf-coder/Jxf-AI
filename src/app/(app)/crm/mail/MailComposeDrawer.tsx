"use client";

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useState,
  useTransition,
} from "react";

import { FileText, Paperclip, X } from "lucide-react";

import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { btnBlue, btnGhost, fieldLabel, formGrid, input, meta } from "@/components/knowledge/tokens";
import { formatMailSize } from "@/lib/mail/format";
import type {
  MailAccountOption,
  MailComposeLibrary,
  MailComposePrefill,
  MailCrmOption,
} from "@/lib/mail/types";

import { saveMailDraft, sendMail } from "./actions";

/** 与服务端 sendMail 的限制保持一致 */
const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 40 * 1024 * 1024;

export interface MailComposeDrawerHandle {
  /** 回复/转发时把已下载的原邮件附件追加进来 */
  addFiles: (files: File[]) => void;
}

/** 收件人快捷选项：客户档案里按联系人邮箱预置 */
export interface MailRecipientOption {
  email: string;
  label: string;
}

export interface MailComposeDrawerProps {
  open: boolean;
  accounts: MailAccountOption[];
  crmOptions: MailCrmOption[];
  prefill?: MailComposePrefill | null;
  /** 优先选用的发件邮箱（如邮件中心当前筛选的账号） */
  preferredAccountId?: string;
  /** 可选收件人：提供两项以上时在收件人旁展示下拉 */
  recipientOptions?: MailRecipientOption[];
  /** 模板 / 常用语 / 签名；为空时不展示插入工具条 */
  library?: MailComposeLibrary;
  onClose: () => void;
  /** 发送或存草稿成功后触发，由父级决定是否刷新列表 */
  onCompleted?: () => void;
}

/**
 * 写邮件抽屉：邮件中心与客户档案共用同一份实现。
 * 只负责表单与提交，发信/草稿走后端同一契约。
 */
export const MailComposeDrawer = forwardRef<MailComposeDrawerHandle, MailComposeDrawerProps>(
  function MailComposeDrawer(
    { open, accounts, crmOptions, prefill, preferredAccountId = "", recipientOptions = [], library, onClose, onCompleted },
    ref,
  ) {
    const [pending, startTransition] = useTransition();
    const [draftId, setDraftId] = useState("");
    const [threadKey, setThreadKey] = useState("");
    const [from, setFrom] = useState("");
    const [to, setTo] = useState("");
    const [cc, setCc] = useState("");
    const [bcc, setBcc] = useState("");
    const [subject, setSubject] = useState("");
    const [body, setBody] = useState("");
    const [crmAccountId, setCrmAccountId] = useState("");
    const [dsnRequested, setDsnRequested] = useState(true);
    const [mdnRequested, setMdnRequested] = useState(false);
    const [files, setFiles] = useState<File[]>([]);
    const [templatePick, setTemplatePick] = useState("");
    const [quickPick, setQuickPick] = useState("");
    const [signatureId, setSignatureId] = useState("");
    const [signatureApplied, setSignatureApplied] = useState(false);

    const templates = library?.templates ?? [];
    const quickReplies = library?.quickReplies ?? [];
    const signatures = library?.signatures ?? [];
    const selectedSignature = signatures.find((item) => item.id === signatureId) ?? null;
    const hasInsertTools =
      templates.length > 0 || quickReplies.length > 0 || signatures.length > 0;

    // 发件邮箱对应的默认签名：优先该邮箱绑定的默认签名，其次通用默认签名
    function defaultSignatureFor(accountId: string): string {
      const boundDefault =
        signatures.find((item) => item.accountId === accountId && item.isDefault) ??
        signatures.find((item) => item.accountId === accountId);
      const globalDefault =
        signatures.find((item) => !item.accountId && item.isDefault) ??
        signatures.find((item) => !item.accountId);
      return (boundDefault ?? globalDefault)?.id ?? "";
    }

    const sendAccounts = useMemo(() => accounts.filter((account) => account.canSend), [accounts]);

    // 每次打开都按 prefill 重置，关闭后不保留上一封的输入
    useEffect(() => {
      if (!open) {
        return;
      }
      const preferred =
        sendAccounts.find((account) => account.id === preferredAccountId) ?? sendAccounts[0];
      setDraftId(prefill?.draftId ?? "");
      setThreadKey(prefill?.threadKey ?? "");
      setFrom(preferred?.id ?? "");
      setTo(prefill?.to ?? "");
      setCc(prefill?.cc ?? "");
      setBcc(prefill?.bcc ?? "");
      setSubject(prefill?.subject ?? "");
      setBody(prefill?.body ?? "");
      setCrmAccountId(prefill?.crmAccountId ?? "");
      setDsnRequested(prefill?.dsnRequested ?? true);
      setMdnRequested(prefill?.mdnRequested ?? false);
      setFiles([]);
      setTemplatePick("");
      setQuickPick("");
      setSignatureApplied(false);
      // 按当前发件邮箱带出默认签名，用户仍可在插入工具条里切换或选择「不使用签名」
      setSignatureId(defaultSignatureFor(preferred?.id ?? ""));
      // prefill 只在打开瞬间生效，避免编辑过程中被外部覆盖
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    useEffect(() => {
      if (!open) {
        return;
      }
      const previous = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      function onKeyDown(event: KeyboardEvent) {
        if (event.key === "Escape" && !pending) {
          onClose();
        }
      }
      document.addEventListener("keydown", onKeyDown);
      return () => {
        document.body.style.overflow = previous;
        document.removeEventListener("keydown", onKeyDown);
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, pending]);

    useImperativeHandle(ref, () => ({
      addFiles(next: File[]) {
        if (next.length === 0) {
          return;
        }
        setFiles((current) => [...current, ...next].slice(0, MAX_ATTACHMENTS));
      },
    }), []);

    function buildFormData(): FormData {
      const formData = new FormData();
      formData.set("accountId", from);
      formData.set("to", to);
      formData.set("cc", cc);
      formData.set("bcc", bcc);
      formData.set("subject", subject);
      formData.set("body", body);
      formData.set("crmAccountId", crmAccountId);
      formData.set("dsnRequested", dsnRequested ? "1" : "0");
      formData.set("mdnRequested", mdnRequested ? "1" : "0");
      // 只有真正插入过带图片的签名，才让服务端内嵌签名图片
      formData.set("signatureId", signatureApplied ? signatureId : "");
      if (draftId) {
        formData.set("draftId", draftId);
      }
      if (threadKey) {
        formData.set("threadKey", threadKey);
      }
      for (const file of files) {
        formData.append("attachments", file);
      }
      return formData;
    }

    function submit(saveDraft: boolean) {
      const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
      if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
        toast("附件总大小超过 40MB 限制，请减少或压缩附件后再发送", "error");
        return;
      }
      startTransition(async () => {
        const result = saveDraft ? await saveMailDraft(buildFormData()) : await sendMail(buildFormData());
        toast(result.message, result.ok ? "success" : "error");
        if (result.ok) {
          setFiles([]);
          onCompleted?.();
          onClose();
        }
      });
    }

    /** 在正文末尾追加片段：已有内容时用空行分隔 */
    function appendToBody(extra: string) {
      const text = extra.trim();
      if (!text) {
        return;
      }
      setBody((current) => (current.trim() ? `${current.replace(/\s+$/, "")}\n\n${text}` : text));
    }

    if (!open) {
      return null;
    }

    return (
      <div className="fixed inset-0 z-editor" role="dialog" aria-modal="true" aria-label="写邮件">
        <button
          type="button"
          aria-label="关闭写邮件"
          className="absolute inset-0 animate-[fade-in_0.18s_ease] bg-zinc-900/25 backdrop-blur-[2px]"
          onClick={() => {
            if (!pending) onClose();
          }}
        />
        <aside className="absolute inset-y-0 right-0 flex w-full max-w-3xl animate-sheet-in flex-col bg-white shadow-[-24px_0_60px_-24px_rgba(0,0,0,0.35)] sm:rounded-l-2xl">
          <div className="flex items-start justify-between gap-3 border-b border-black/[0.05] px-5 py-4">
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight text-zinc-900">
                {draftId ? "编辑草稿" : "写邮件"}
              </h2>
              <p className="mt-0.5 text-[11px] text-zinc-500">
                {draftId
                  ? "发送后草稿会转为已发送记录；附件仍受单文件 25MB、最多 10 个限制"
                  : "发信在数据库事务外执行；成功后自动留档 mail_messages 与客户联系记录"}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (!pending) onClose();
              }}
              aria-label="关闭"
              className="-mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 hover:bg-apple-canvas hover:text-zinc-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-4">
            {sendAccounts.length === 0 ? (
              <p className="rounded-xl bg-amber-50 px-3 py-2.5 text-[12px] leading-relaxed text-amber-700">
                当前没有可发信的邮箱，请先在「邮件设置」中绑定并启用后再发信。
              </p>
            ) : (
              <div className={formGrid}>
                <label className="sm:col-span-2">
                  <span className={fieldLabel}>发件邮箱 *</span>
                  <Select
                    field
                    className="w-full"
                    value={from}
                    onValueChange={(value) => {
                      setFrom(value);
                      setSignatureId(defaultSignatureFor(value));
                      setSignatureApplied(false);
                    }}
                    options={sendAccounts.map((account) => ({
                      value: account.id,
                      label: account.displayName
                        ? `${account.email} · ${account.displayName}`
                        : account.email,
                    }))}
                  />
                </label>
                <div>
                  <span className={fieldLabel}>收件人 *</span>
                  {recipientOptions.length > 0 ? (
                    <Select
                      field
                      className="w-full"
                      value={to.trim()}
                      onValueChange={setTo}
                      options={recipientOptions.map((option) => ({
                        value: option.email,
                        label: option.label,
                      }))}
                    />
                  ) : (
                    <input
                      className={input}
                      value={to}
                      onChange={(event) => setTo(event.target.value)}
                      placeholder="多个地址用逗号分隔"
                    />
                  )}
                </div>
                <label>
                  <span className={fieldLabel}>抄送</span>
                  <input
                    className={input}
                    value={cc}
                    onChange={(event) => setCc(event.target.value)}
                    placeholder="可选"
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
                <label>
                  <span className={fieldLabel}>关联客户（用于归档）</span>
                  <Select
                    field
                    className="w-full"
                    value={crmAccountId}
                    onValueChange={setCrmAccountId}
                    options={[
                      { value: "", label: "不关联，自动按收件人匹配" },
                      ...crmOptions.map((option) => ({
                        value: option.id,
                        label: `${option.code} · ${option.name}`,
                      })),
                    ]}
                  />
                </label>
                <div className="flex flex-col gap-2 sm:col-span-2">
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-0.5 h-4 w-4 rounded border-zinc-300"
                      checked={dsnRequested}
                      onChange={(event) => setDsnRequested(event.target.checked)}
                    />
                    <span className="text-[12px] leading-relaxed text-zinc-600">
                      请求送达回执
                      <span className="text-zinc-400">
                        （默认勾选；需对方服务器支持 DSN，回执不会出现在收件箱）
                      </span>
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
                      <span className="text-zinc-400">
                        （可选；需收件人客户端同意，不一定返回，回执同样不会进入收件箱）
                      </span>
                    </span>
                  </label>
                </div>
                {templates.length > 0 ? (
                  <div className="sm:col-span-2">
                    <span className={fieldLabel}>使用模板</span>
                    <Select
                      field
                      className="w-full"
                      value={templatePick}
                      onValueChange={(value) => {
                        setTemplatePick(value);
                        const picked = templates.find((template) => template.id === value);
                        if (picked) {
                          setSubject(picked.subject);
                          setBody(picked.body);
                        }
                      }}
                      options={[
                        { value: "", label: "选择模板，一键带入主题与正文" },
                        ...templates.map((template) => ({
                          value: template.id,
                          label: template.name,
                        })),
                      ]}
                    />
                  </div>
                ) : null}
                <label className="sm:col-span-2">
                  <span className={fieldLabel}>主题 *</span>
                  <input
                    className={input}
                    value={subject}
                    onChange={(event) => setSubject(event.target.value)}
                    maxLength={500}
                  />
                </label>
                <label className="sm:col-span-2">
                  <span className={fieldLabel}>正文 *</span>
                  <textarea
                    className={`${input} min-h-[220px] resize-y`}
                    value={body}
                    onChange={(event) => setBody(event.target.value)}
                    placeholder="纯文本正文，避免直接粘贴不可信 HTML"
                  />
                </label>
                {hasInsertTools ? (
                  <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
                    {signatures.length > 0 ? (
                      <Select
                        field
                        className="w-full sm:w-auto sm:min-w-[200px] sm:flex-1"
                        value={signatureId}
                        onValueChange={(value) => {
                          setSignatureId(value);
                          setSignatureApplied(false);
                        }}
                        options={[
                          { value: "", label: "不使用签名" },
                          ...signatures.map((item) => ({
                            value: item.id,
                            label: item.accountId
                              ? `${item.name} · ${item.accountEmail || "邮箱已解绑"}`
                              : `${item.name}（通用）`,
                          })),
                        ]}
                      />
                    ) : null}
                    {selectedSignature ? (
                      <button
                        type="button"
                        className={`${btnGhost} shrink-0`}
                        onClick={() => {
                          if (selectedSignature.text.trim()) {
                            appendToBody(selectedSignature.text);
                          }
                          if (selectedSignature.imageUrl) {
                            setSignatureApplied(true);
                          }
                        }}
                      >
                        插入签名{selectedSignature.imageUrl ? "（含图片）" : ""}
                      </button>
                    ) : null}
                    {quickReplies.length > 0 ? (
                      <Select
                        field
                        className="w-full sm:w-auto sm:min-w-[200px] sm:flex-1"
                        value={quickPick}
                        onValueChange={(value) => {
                          setQuickPick(value);
                          const picked = quickReplies.find((item) => item.id === value);
                          if (picked) {
                            appendToBody(picked.content);
                          }
                        }}
                        options={[
                          { value: "", label: "插入常用语…" },
                          ...quickReplies.map((item) => ({ value: item.id, label: item.title })),
                        ]}
                      />
                    ) : null}
                    {signatureApplied ? (
                      <span className="text-[11px] text-zinc-400">
                        已附带签名图片，发送时内嵌在正文末尾
                      </span>
                    ) : null}
                  </div>
                ) : null}
                <div className="sm:col-span-2">
                  <span className={fieldLabel}>附件</span>
                  <label className="mt-1 flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-dashed border-black/[0.08] bg-apple-canvas px-3 py-2.5 text-[12px] text-zinc-600 hover:bg-apple-hover-tint">
                    <span className="inline-flex items-center gap-1.5">
                      <Paperclip className="h-3.5 w-3.5" />
                      选择附件（单文件 25MB，最多 10 个）
                    </span>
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
                        setFiles((current) => [...current, ...incoming].slice(0, MAX_ATTACHMENTS));
                        event.target.value = "";
                      }}
                    />
                  </label>
                  {files.length > 0 ? (
                    <ul className="mt-2 divide-y divide-black/[0.04] rounded-xl border border-black/[0.05]">
                      {files.map((file, index) => (
                        <li key={`${file.name}-${index}`} className="flex items-center gap-2 px-3 py-2">
                          <FileText className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                          <span className="min-w-0 flex-1 truncate text-[12px] text-zinc-700">
                            {file.name}
                          </span>
                          <span className="shrink-0 text-[10px] tabular-nums text-zinc-400">
                            {formatMailSize(file.size)}
                          </span>
                          <button
                            type="button"
                            className="shrink-0 rounded-lg px-1.5 py-0.5 text-[11px] text-zinc-500 hover:bg-rose-50 hover:text-rose-600"
                            onClick={() =>
                              setFiles((current) => current.filter((_, item) => item !== index))
                            }
                          >
                            移除
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <p className={`${meta} mt-1`}>附件只存 storage_key 与元数据；下载会再次校验权限与路径。</p>
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-black/[0.05] px-5 py-3.5">
            <button type="button" className={btnGhost} onClick={onClose} disabled={pending}>
              取消
            </button>
            <button
              type="button"
              className={btnGhost}
              onClick={() => submit(true)}
              disabled={pending || sendAccounts.length === 0}
            >
              {pending ? "保存中…" : draftId ? "更新草稿" : "保存草稿"}
            </button>
            <button
              type="button"
              className={btnBlue}
              onClick={() => submit(false)}
              disabled={
                pending ||
                sendAccounts.length === 0 ||
                !from ||
                !to.trim() ||
                !subject.trim() ||
                !body.trim()
              }
            >
              {pending ? "发送中…" : "发送"}
            </button>
          </div>
        </aside>
      </div>
    );
  },
);
