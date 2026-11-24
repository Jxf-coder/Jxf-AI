"use client";

import { useEffect, useState, useTransition } from "react";

import { Send } from "lucide-react";

import { btnBlue, btnGhost, fieldLabel, input, meta } from "@/components/knowledge/tokens";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";

import { sendQuoteEmail } from "./actions";
import { loadQuoteSendContext } from "./form-actions";
import type { QuoteSendContext } from "./types";

export function QuoteSendModal({
  open,
  quoteId,
  quoteCode,
  onClose,
  onSent,
}: {
  open: boolean;
  quoteId: string;
  quoteCode: string;
  onClose: () => void;
  onSent: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [loading, setLoading] = useState(false);
  const [context, setContext] = useState<QuoteSendContext | null>(null);
  const [accountId, setAccountId] = useState("");
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [subject, setSubject] = useState("");
  const [intro, setIntro] = useState("");
  const [attachDocuments, setAttachDocuments] = useState(false);

  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    setContext(null);
    (async () => {
      try {
        const loaded = await loadQuoteSendContext(quoteId);
        if (cancelled) {
          return;
        }
        if (!loaded) {
          toast("报价单不存在或你无权发送", "error");
          onClose();
          return;
        }
        setContext(loaded);
        setAccountId(loaded.accounts[0]?.id ?? "");
        setTo(loaded.defaultTo);
        setCc(loaded.defaultCc);
        setSubject(loaded.defaultSubject);
        setIntro(
          `您好${loaded.contactName ? ` ${loaded.contactName}` : ""}，附件/下方为我们的正式报价，请查收。如对价格、交期或包装有疑问，欢迎随时回复。`,
        );
      } catch (error) {
        if (!cancelled) {
          toast(error instanceof Error ? error.message : "加载发送信息失败", "error");
          onClose();
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // onClose 由父组件内联传入，不参与依赖，避免父级重渲染时重置表单
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, quoteId]);

  function submit() {
    if (!accountId) {
      toast("请选择发件邮箱", "error");
      return;
    }
    if (!to.trim()) {
      toast("请填写收件人", "error");
      return;
    }
    if (!subject.trim()) {
      toast("请填写邮件主题", "error");
      return;
    }
    startTransition(async () => {
      const result = await sendQuoteEmail({
        quoteId,
        accountId,
        to,
        cc,
        subject,
        intro,
        attachDocuments,
      });
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      toast(result.message);
      onSent();
    });
  }

  const documents = context?.documents ?? [];

  return (
    <Modal
      open={open}
      title={`发送报价邮件 · ${quoteCode}`}
      description="邮件发送成功后才把报价标记为已发送"
      onClose={onClose}
      pending={pending}
      footer={
        <>
          <button type="button" className={btnGhost} onClick={onClose} disabled={pending}>
            取消
          </button>
          <button
            type="button"
            className={btnBlue}
            onClick={submit}
            disabled={pending || loading || !context}
          >
            <Send className="h-4 w-4" />
            {pending ? "发送中…" : "发送报价邮件"}
          </button>
        </>
      }
    >
      {loading ? (
        <div className="animate-pulse space-y-3" role="status" aria-label="正在加载发送信息">
          {Array.from({ length: 5 }).map((_, index) => (
            <span key={index} className="block h-9 rounded-xl bg-black/[0.05]" />
          ))}
        </div>
      ) : !context ? (
        <p className="text-[12px] text-zinc-500">未加载到发送信息。</p>
      ) : context.accounts.length === 0 ? (
        <p className="rounded-2xl bg-amber-50 px-4 py-3 text-[12px] text-amber-700">
          当前账号没有可发件的邮箱。请先到「邮件 → 邮件设置」绑定并启用邮箱，或联系管理员授权。
        </p>
      ) : (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label>
              <span className={fieldLabel}>发件邮箱 *</span>
              <Select
                field
                className="w-full"
                value={accountId}
                onValueChange={setAccountId}
                options={context.accounts.map((account) => ({
                  value: account.id,
                  label: `${account.displayName || account.email} · ${account.email}`,
                }))}
              />
            </label>
            <div>
              <span className={fieldLabel}>报价摘要</span>
              <p className={`${input} flex items-center justify-between`}>
                <span className="truncate">
                  {context.accountName || "—"}
                  {context.contactName ? ` · ${context.contactName}` : ""}
                </span>
                <span className="shrink-0 tabular-nums text-zinc-500">
                  {context.currency} {context.totalAmount}
                </span>
              </p>
            </div>
            <label>
              <span className={fieldLabel}>收件人 *</span>
              <input
                className={input}
                value={to}
                placeholder="多个邮箱用逗号或分号分隔"
                onChange={(event) => setTo(event.target.value)}
              />
            </label>
            <label>
              <span className={fieldLabel}>抄送</span>
              <input
                className={input}
                value={cc}
                placeholder="可选"
                onChange={(event) => setCc(event.target.value)}
              />
            </label>
          </div>
          <label className="block">
            <span className={fieldLabel}>邮件主题 *</span>
            <input
              className={input}
              maxLength={500}
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>正文开场白</span>
            <textarea
              className={`${input} min-h-[110px] resize-y`}
              maxLength={5000}
              value={intro}
              onChange={(event) => setIntro(event.target.value)}
            />
          </label>
          <p className={`${meta} rounded-xl bg-apple-canvas px-3 py-2 leading-relaxed`}>
            邮件正文会自动附上报价单号、客户、有效期、产品明细、金额与价格条款，无需手工粘贴表格。
          </p>
          {documents.length > 0 ? (
            <label className="flex items-start gap-2 rounded-xl bg-apple-canvas px-3 py-2.5 text-[12px] text-zinc-700">
              <input
                type="checkbox"
                className="mt-0.5 h-3.5 w-3.5 rounded border-zinc-300 accent-apple-blue"
                checked={attachDocuments}
                onChange={(event) => setAttachDocuments(event.target.checked)}
              />
              <span>
                同时附上 {documents.length} 个相关文档
                <span className="mt-0.5 block text-[11px] text-zinc-500">
                  {documents.map((document) => document.name).join("、")}
                </span>
              </span>
            </label>
          ) : (
            <p className="text-[11px] text-zinc-400">
              可先在报价编辑抽屉的「相关文档」上传询价单、图纸或确认件，发送时可一并附上。
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}
