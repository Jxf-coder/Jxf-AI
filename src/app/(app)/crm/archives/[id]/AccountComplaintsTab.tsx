"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Plus } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Modal } from "@/components/ui/modal";
import { toast } from "@/components/ui/toast";
import { EmptyState } from "@/components/knowledge/EmptyState";
import {
  badge,
  btnBlue,
  btnGhost,
  card,
  cardHead,
  cardTitle,
  fieldLabel,
  input,
  meta,
} from "@/components/knowledge/tokens";

import { closeComplaint, deleteComplaint, saveComplaint } from "./credit-actions";
import type { ComplaintRow } from "./credit-types";

interface ComplaintForm {
  title: string;
  complaintType: string;
  description: string;
  invoiceNo: string;
  recordedAt: string;
  claimAmount: string;
  currency: string;
}

const EMPTY_FORM: ComplaintForm = {
  title: "",
  complaintType: "",
  description: "",
  invoiceNo: "",
  recordedAt: "",
  claimAmount: "",
  currency: "USD",
};

export function AccountComplaintsTab({
  accountId,
  rows,
  canWrite,
}: {
  accountId: string;
  rows: ComplaintRow[];
  canWrite: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<ComplaintForm>(EMPTY_FORM);
  const [closeTarget, setCloseTarget] = useState<ComplaintRow | null>(null);
  const [closeResult, setCloseResult] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<ComplaintRow | null>(null);

  function openEditor(row: ComplaintRow | null) {
    setEditingId(row?.id ?? null);
    setForm(
      row
        ? {
            title: row.title,
            complaintType: row.complaintType,
            description: row.description,
            invoiceNo: row.invoiceNo,
            recordedAt: row.recordedAt,
            claimAmount: row.claimAmount,
            currency: row.currency,
          }
        : EMPTY_FORM,
    );
    setEditorOpen(true);
  }

  async function submit() {
    setBusy(true);
    const result = await saveComplaint({
      id: editingId ?? undefined,
      accountId,
      ...form,
      contractId: "",
      handlerUserId: "",
    });
    setBusy(false);
    toast(result.message, result.ok ? "info" : "error");
    if (result.ok) {
      setEditorOpen(false);
      router.refresh();
    }
  }

  async function runClose() {
    if (!closeTarget) {
      return;
    }
    setBusy(true);
    const result = await closeComplaint(closeTarget.id, closeResult);
    setBusy(false);
    toast(result.message, result.ok ? "info" : "error");
    setCloseTarget(null);
    setCloseResult("");
    if (result.ok) {
      router.refresh();
    }
  }

  async function runDelete() {
    if (!deleteTarget) {
      return;
    }
    setBusy(true);
    const result = await deleteComplaint(deleteTarget.id);
    setBusy(false);
    toast(result.message, result.ok ? "info" : "error");
    setDeleteTarget(null);
    if (result.ok) {
      router.refresh();
    }
  }

  return (
    <section className={`${card} mt-4`}>
      <div className={cardHead}>
        <h2 className={cardTitle}>投诉历史</h2>
        <div className="flex items-center gap-2">
          <span className={meta}>共 {rows.length} 条</span>
          {canWrite ? (
            <button type="button" className={btnGhost} onClick={() => openEditor(null)}>
              <Plus className="h-3.5 w-3.5" />
              记录投诉
            </button>
          ) : null}
        </div>
      </div>
      <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[12px]">
            <thead>
              <tr className={`border-b border-black/[0.06] text-left ${meta}`}>
                <th className="py-2 pr-3 font-medium">记录日期</th>
                <th className="py-2 pr-3 font-medium">标题</th>
                <th className="py-2 pr-3 font-medium">类型</th>
                <th className="py-2 pr-3 font-medium">关联合同 / 发票</th>
                <th className="py-2 pr-3 font-medium">记录人</th>
                <th className="py-2 pr-3 font-medium">处理人</th>
                <th className="py-2 pr-3 text-right font-medium">索赔金额</th>
                <th className="py-2 pr-3 font-medium">状态</th>
                <th className="py-2 font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-3 py-10">
                    <EmptyState>暂无投诉记录。</EmptyState>
                  </td>
                </tr>
              ) : null}
              {rows.map((row) => (
                <tr key={row.id} className="border-b border-black/[0.04] last:border-0">
                  <td className="py-2 pr-3 tabular-nums">{row.recordedAt || "—"}</td>
                  <td className="py-2 pr-3">
                    <span className="font-medium text-zinc-900">{row.title}</span>
                    {row.description ? (
                      <p className="mt-0.5 line-clamp-2 max-w-[320px] text-[11px] text-zinc-500">
                        {row.description}
                      </p>
                    ) : null}
                    {row.status === "closed" && row.result ? (
                      <p className="mt-0.5 max-w-[320px] text-[11px] text-emerald-600">
                        处理结果：{row.result}
                      </p>
                    ) : null}
                  </td>
                  <td className="py-2 pr-3">{row.complaintType || "—"}</td>
                  <td className="py-2 pr-3">
                    {[row.contractCode, row.invoiceNo].filter(Boolean).join(" / ") || "—"}
                  </td>
                  <td className="py-2 pr-3">{row.recorderName || "—"}</td>
                  <td className="py-2 pr-3">{row.handlerName || "—"}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">
                    {row.claimAmount ? `${row.claimAmount} ${row.currency}` : "—"}
                  </td>
                  <td className="py-2 pr-3">
                    <span className={badge(row.status === "closed" ? "ok" : "warn")}>
                      {row.status === "closed" ? "已关闭" : "处理中"}
                    </span>
                  </td>
                  <td className="py-2">
                    {canWrite ? (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          className="text-[12px] text-apple-blue hover:underline"
                          onClick={() => openEditor(row)}
                        >
                          编辑
                        </button>
                        {row.status === "open" ? (
                          <button
                            type="button"
                            className="text-[12px] text-emerald-600 hover:underline"
                            onClick={() => {
                              setCloseResult("");
                              setCloseTarget(row);
                            }}
                          >
                            关闭
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="text-[12px] text-rose-600 hover:underline"
                          onClick={() => setDeleteTarget(row)}
                        >
                          删除
                        </button>
                      </div>
                    ) : (
                      <span className="text-[12px] text-zinc-400">只读</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
      </div>

      <Modal
        open={editorOpen}
        title={editingId ? "编辑投诉" : "记录投诉"}
        pending={busy}
        wide={false}
        onClose={() => setEditorOpen(false)}
        footer={
          <>
            <button
              type="button"
              className={btnGhost}
              onClick={() => setEditorOpen(false)}
              disabled={busy}
            >
              取消
            </button>
            <button type="button" className={btnBlue} onClick={submit} disabled={busy}>
              {busy ? "保存中…" : "保存"}
            </button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="sm:col-span-2">
            <span className={fieldLabel}>投诉标题</span>
            <input
              className={input}
              value={form.title}
              maxLength={160}
              onChange={(event) => setForm((current) => ({ ...current, title: event.target.value }))}
            />
          </label>
          <label>
            <span className={fieldLabel}>投诉类型</span>
            <input
              className={input}
              value={form.complaintType}
              maxLength={60}
              placeholder="如 质量 / 交期 / 包装"
              onChange={(event) =>
                setForm((current) => ({ ...current, complaintType: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>记录日期</span>
            <input
              type="date"
              className={input}
              value={form.recordedAt}
              onChange={(event) =>
                setForm((current) => ({ ...current, recordedAt: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>发票号</span>
            <input
              className={input}
              value={form.invoiceNo}
              maxLength={80}
              onChange={(event) =>
                setForm((current) => ({ ...current, invoiceNo: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>索赔金额</span>
            <input
              className={input}
              value={form.claimAmount}
              onChange={(event) =>
                setForm((current) => ({ ...current, claimAmount: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>币种</span>
            <input
              className={input}
              value={form.currency}
              maxLength={3}
              onChange={(event) =>
                setForm((current) => ({ ...current, currency: event.target.value.toUpperCase() }))
              }
            />
          </label>
          <label className="sm:col-span-2">
            <span className={fieldLabel}>详细描述</span>
            <textarea
              className={`${input} min-h-[96px]`}
              value={form.description}
              maxLength={2000}
              onChange={(event) =>
                setForm((current) => ({ ...current, description: event.target.value }))
              }
            />
          </label>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(closeTarget)}
        title="关闭投诉"
        description={`关闭 ${closeTarget?.title ?? ""} 后仍保留在历史中，可补充处理结果。`}
        pending={busy}
        confirmLabel="关闭投诉"
        onCancel={() => setCloseTarget(null)}
        onConfirm={() => void runClose()}
      >
        <textarea
          className={`${input} mt-3 min-h-[72px]`}
          value={closeResult}
          maxLength={1000}
          placeholder="处理结果（选填）"
          onChange={(event) => setCloseResult(event.target.value)}
        />
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除投诉"
        description={`确定删除投诉「${deleteTarget?.title ?? ""}」？删除后不可恢复。`}
        danger
        pending={busy}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void runDelete()}
      />
    </section>
  );
}
