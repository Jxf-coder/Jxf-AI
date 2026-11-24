"use client";

import { useEffect, useState, useTransition } from "react";

import { CheckCircle2, Paperclip } from "lucide-react";

import { btnBlue, btnGhost, fieldLabel, input, meta } from "@/components/knowledge/tokens";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";

export const EVIDENCE_TYPE_OPTIONS = [
  { value: "email", label: "客户邮件回复" },
  { value: "signed", label: "客户签字 / 盖章回传" },
  { value: "chat", label: "聊天记录 / 即时通讯确认" },
  { value: "file", label: "其他附件证据" },
  { value: "note", label: "仅文字说明" },
];

export function QuoteAcceptModal({
  open,
  quoteId,
  quoteCode,
  onClose,
  onAccepted,
}: {
  open: boolean;
  quoteId: string;
  quoteCode: string;
  onClose: () => void;
  onAccepted: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [evidenceType, setEvidenceType] = useState("email");
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) {
      return;
    }
    setEvidenceType("email");
    setNote("");
    setFile(null);
    setError("");
  }, [open]);

  function submit() {
    if (!note.trim() && !file) {
      setError("请填写确认说明或上传客户确认证据");
      return;
    }
    setError("");
    startTransition(async () => {
      const form = new FormData();
      form.set("evidenceType", evidenceType);
      form.set("note", note);
      if (file) {
        form.set("file", file);
      }
      try {
        const response = await fetch(`/api/crm/quotes/${quoteId}/confirm`, {
          method: "POST",
          body: form,
        });
        const payload = (await response.json()) as { ok?: boolean; message?: string; error?: string };
        if (!response.ok || !payload.ok) {
          const message = payload.error || payload.message || "登记客户确认失败";
          setError(message);
          toast(message, "error");
          return;
        }
        toast(payload.message || "已登记客户确认");
        onAccepted();
      } catch (fetchError) {
        const message = fetchError instanceof Error ? fetchError.message : "登记客户确认失败";
        setError(message);
        toast(message, "error");
      }
    });
  }

  return (
    <Modal
      open={open}
      title={`客户确认 · ${quoteCode}`}
      description="确认后报价进入「客户已确认」，证据会留档"
      onClose={onClose}
      pending={pending}
      footer={
        <>
          <button type="button" className={btnGhost} onClick={onClose} disabled={pending}>
            取消
          </button>
          <button type="button" className={btnBlue} onClick={submit} disabled={pending}>
            <CheckCircle2 className="h-4 w-4" />
            {pending ? "登记中…" : "确认客户接受"}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <label className="block">
          <span className={fieldLabel}>证据类型</span>
          <Select
            field
            className="w-full"
            value={evidenceType}
            onValueChange={setEvidenceType}
            options={EVIDENCE_TYPE_OPTIONS}
          />
        </label>
        <label className="block">
          <span className={fieldLabel}>确认说明</span>
          <textarea
            className={`${input} min-h-[96px] resize-y`}
            maxLength={2000}
            placeholder="例如：客户于 2026-11-20 邮件回复确认价格与交期，订单数量 1000 PCS。"
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
        <label className="block">
          <span className={fieldLabel}>证据文件</span>
          <span className={`${btnGhost} inline-flex cursor-pointer items-center gap-1.5`}>
            <Paperclip className="h-4 w-4" />
            选择文件
            <input
              type="file"
              className="hidden"
              onChange={(event) => {
                setFile(event.target.files?.[0] ?? null);
                event.target.value = "";
              }}
            />
          </span>
          {file ? (
            <span className="ml-2 text-[12px] text-zinc-600">{file.name}</span>
          ) : (
            <span className="ml-2 text-[11px] text-zinc-400">可选，20 MB 以内</span>
          )}
        </label>
        <p className={`${meta} rounded-xl bg-apple-canvas px-3 py-2 leading-relaxed`}>
          证据会与报价单一起留档，客户确认日期自动记为今天；没有证据时不能强行标记接受。
        </p>
        {error ? <p className="text-[12px] text-rose-600">{error}</p> : null}
      </div>
    </Modal>
  );
}
