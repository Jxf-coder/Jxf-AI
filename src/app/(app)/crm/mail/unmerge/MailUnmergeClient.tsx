"use client";

import { useState, useTransition } from "react";

import { useRouter } from "next/navigation";

import { AlertTriangle, CheckCircle2, RotateCcw, ShieldAlert } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast";
import { badge, btnBlue, btnGhost, fieldLabel, inputInline, meta } from "@/components/knowledge/tokens";

import { executeMailUnmerge, previewMailUnmerge, type UnmergePreview } from "./actions";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const NOTICE_ITEMS = [
  "清理客户详细联系记录中与该邮件地址相关的往来记录（仅限你有权管理的客户）；",
  "解除该邮件地址相关邮件的分发/分管关系；",
  "清理通过该邮件地址进行内部抄送产生的目的邮件记录（当前数据模型暂无该机制，将安全跳过并如实回显 0 条）；",
  "将该地址相关的公司总邮箱或个人邮箱邮件恢复为“陌生/未归并”状态（清空客户关联与认领信息，邮件本身不删除）。",
];

/** 展示一条统计：成功/失败/跳过用语义色，与任务页保持一致 */
function Stat({ label, value, tone }: { label: string; value: number; tone?: "ok" | "warn" | "muted" | "blue" }) {
  const color =
    tone === "ok"
      ? "text-emerald-600"
      : tone === "warn"
        ? "text-amber-600"
        : tone === "blue"
          ? "text-apple-blue"
          : "text-zinc-700";
  return (
    <div className="rounded-xl bg-apple-canvas px-3 py-2.5">
      <p className="text-[11px] text-zinc-500">{label}</p>
      <p className={`mt-0.5 text-[18px] font-semibold tabular-nums ${color}`}>{value}</p>
    </div>
  );
}

/** 邮件归并撤销：输入地址 → 预览影响范围 → 二次确认 → 执行 → 回显统计 */
export function MailUnmergeClient() {
  const router = useRouter();
  const [address, setAddress] = useState("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<UnmergePreview | null>(null);
  const [result, setResult] = useState<(UnmergePreview & { skippedCc: number }) | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function validate(): string {
    const value = address.trim();
    if (!value) {
      return "请填写邮件地址";
    }
    if (value.length > 320 || !EMAIL_PATTERN.test(value)) {
      return "邮件地址格式不正确";
    }
    return "";
  }

  function handlePreview() {
    const message = validate();
    setError(message);
    if (message) {
      return;
    }
    setResult(null);
    startTransition(async () => {
      const response = await previewMailUnmerge({ address });
      if (!response.ok) {
        toast(response.message, "error");
        return;
      }
      setPreview(response.data);
      const total =
        response.data.messages + response.data.interactions + response.data.distributions + response.data.reset;
      if (total === 0) {
        toast("该邮件地址没有可撤销的归并记录", "info");
        return;
      }
      setConfirmOpen(true);
    });
  }

  function handleExecute() {
    if (!preview) {
      return;
    }
    startTransition(async () => {
      const response = await executeMailUnmerge({ address: preview.address });
      if (!response.ok) {
        toast(response.message, "error");
        return;
      }
      setResult(response.data);
      setConfirmOpen(false);
      toast("邮件归并已撤销", "success");
      // 刷新服务端渲染的「最近撤销记录」
      router.refresh();
    });
  }

  function resetAll() {
    setAddress("");
    setError("");
    setPreview(null);
    setResult(null);
    setConfirmOpen(false);
  }

  return (
    <div className="flex min-h-0 flex-col gap-3 lg:h-full lg:overflow-y-auto">
      {/* 重要提示 */}
      <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5 lg:flex-1">
        <Alert variant="inline">
          <p className="flex items-center gap-1.5 text-[13px] font-semibold">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            重要提示
          </p>
          <p className="mt-1 text-[12px] leading-relaxed">
            注意：请在详细了解此功能后再进行操作，撤销不可恢复，执行前会先预览影响范围。
          </p>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-[12px] leading-relaxed">
            {NOTICE_ITEMS.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ol>
        </Alert>

        <div className="mt-4">
          <span className={fieldLabel}>
            <span className="text-rose-500">*</span> 邮件地址
          </span>
          <div className="flex flex-nowrap items-center gap-2">
            <input
              className={`${inputInline} min-w-0 flex-1`}
              value={address}
              onChange={(event) => {
                setAddress(event.target.value);
                if (error) {
                  setError("");
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  handlePreview();
                }
              }}
              placeholder="例如 buyer@example.com"
              maxLength={320}
              aria-invalid={Boolean(error)}
            />
            <button
              type="button"
              className={`${btnBlue} shrink-0 whitespace-nowrap`}
              disabled={pending}
              onClick={handlePreview}
            >
              {pending && !confirmOpen ? "查询中…" : "确定"}
            </button>
            {result ? (
              <button
                type="button"
                className={`${btnGhost} shrink-0 whitespace-nowrap`}
                onClick={resetAll}
                disabled={pending}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                清空重输
              </button>
            ) : null}
          </div>
          {error ? <span className="mt-1 block text-[11px] text-rose-600">{error}</span> : null}
        </div>
        <p className={`${meta} mt-2`}>
          只处理当前账号有权管理的邮箱与客户；部门管理者仅限本部门分管范围，上级管理员可处理全租户。输入会自动去除首尾空白。
        </p>
      </div>

      {/* 执行结果 */}
      {result ? (
        <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card motion-safe:animate-[fade-in_0.18s_ease] sm:p-5">
          <div className="flex flex-wrap items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
            <p className="text-[13px] font-semibold text-zinc-900">撤销完成：{result.address}</p>
            <span className={badge("ok")}>已执行</span>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label="命中邮件" value={result.messages} tone="blue" />
            <Stat label="清理联系记录" value={result.interactions} tone="warn" />
            <Stat label="解除分发关系" value={result.distributions} tone="warn" />
            <Stat label="恢复未归并" value={result.reset} tone="ok" />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className={badge("muted")}>内部抄送目的邮件 {result.ccDerived} 条</span>
            <span className="text-[11px] text-zinc-500">跳过 {result.skippedCc} 条</span>
          </div>
          <ul className="mt-2 space-y-1 text-[11px] leading-relaxed text-zinc-500">
            {result.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirmOpen}
        title="确认撤销邮件归并"
        description={
          preview ? (
            <span className="block leading-relaxed">
              <span className="flex items-center gap-1.5 text-rose-600">
                <AlertTriangle className="h-3.5 w-3.5" />
                该操作不可逆，将按以下范围执行：
              </span>
              <span className="mt-1 block text-zinc-600">
                邮件 {preview.messages} 封；删除客户联系记录 {preview.interactions} 条；
                解除分发关系 {preview.distributions} 条；恢复未归并 {preview.reset} 封。
              </span>
              <span className="mt-1 block text-[11px] text-zinc-500">
                地址：{preview.address}
                {preview.messages > 5000 ? "（本次仅处理最近 5000 封，请分批撤销）" : ""}
              </span>
            </span>
          ) : undefined
        }
        confirmLabel="确认撤销"
        cancelLabel="返回"
        danger
        pending={pending}
        onConfirm={handleExecute}
        onCancel={() => {
          if (!pending) {
            setConfirmOpen(false);
          }
        }}
      />
    </div>
  );
}
