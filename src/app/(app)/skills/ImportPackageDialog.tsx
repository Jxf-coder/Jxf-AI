"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Field } from "@/components/knowledge/Field";
import { fileInput, input, meta } from "@/components/knowledge/tokens";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { toast } from "@/components/ui/toast";

import { importSkillPackageAction } from "./actions";

interface ImportPackageDialogProps {
  open: boolean;
  onClose: () => void;
}

export function ImportPackageDialog({ open, onClose }: ImportPackageDialogProps) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [targetKey, setTargetKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function pickFile(file: File | null) {
    if (!file) return;
    try {
      setText(await file.text());
      setError(null);
    } catch {
      setError("读取文件失败，请改为直接粘贴 JSON");
    }
  }

  async function submit() {
    if (!text.trim()) {
      setError("请先粘贴或选择技能包 JSON");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await importSkillPackageAction(
        text,
        targetKey.trim() ? { key: targetKey.trim() } : {},
      );
      if (!result.ok) {
        setError(result.message);
        return;
      }
      toast(result.message);
      setText("");
      setTargetKey("");
      onClose();
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title="导入技能包"
      description="jxf.skill.package/v1"
      onClose={onClose}
      pending={busy}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button disabled={busy || !text.trim()} onClick={submit}>
            {busy ? "导入中…" : "导入"}
          </Button>
        </>
      }
    >
      <Alert variant="inline" tone="info">
        同名技能（含内置技能）不能直接导入；遇到同名冲突时，请在下方填写新的「导入后标识符」。
      </Alert>
      {error ? (
        <Alert variant="inline" tone="error">
          {error}
        </Alert>
      ) : null}
      <div className="grid gap-3.5">
        <Field label="选择技能包文件（.json）">
          <input
            type="file"
            accept="application/json,.json"
            className={fileInput}
            onChange={(event) => {
              void pickFile(event.target.files?.[0] ?? null);
              event.target.value = "";
            }}
          />
        </Field>
        <Field label="或直接粘贴 JSON">
          <textarea
            className={`${input} min-h-[200px] font-mono text-[12px]`}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder='{"format":"jxf.skill.package/v1", …}'
          />
        </Field>
        <Field label="导入后标识符（可选，冲突时必填）">
          <input
            className={input}
            value={targetKey}
            onChange={(event) => setTargetKey(event.target.value)}
            placeholder="new-skill-key"
          />
        </Field>
        <p className={meta}>导入会生成 v1 已发布快照，包内校验失败或含密钥/绝对路径时会被拒绝。</p>
      </div>
    </Modal>
  );
}
