"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Plus } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Modal } from "@/components/ui/modal";
import { toast } from "@/components/ui/toast";
import { EmptyState } from "@/components/knowledge/EmptyState";
import {
  btnBlue,
  btnGhost,
  card,
  cardHead,
  cardTitle,
  fieldLabel,
  input,
  meta,
} from "@/components/knowledge/tokens";

import { deleteCreditInsurance, saveCreditInsurance } from "./credit-actions";
import type { CreditInsuranceRow } from "./credit-types";

interface InsuranceForm {
  buyerCode: string;
  buyerName: string;
  buyerCountry: string;
  buyerAddress: string;
  limitAmount: string;
  limitUnused: string;
  usedPercent: string;
  currency: string;
  effectiveOn: string;
  specialTerms: string;
  remark: string;
}

const EMPTY_FORM: InsuranceForm = {
  buyerCode: "",
  buyerName: "",
  buyerCountry: "",
  buyerAddress: "",
  limitAmount: "",
  limitUnused: "",
  usedPercent: "",
  currency: "USD",
  effectiveOn: "",
  specialTerms: "",
  remark: "",
};

export function AccountInsuranceTab({
  accountId,
  rows,
  canWrite,
  canReveal,
}: {
  accountId: string;
  rows: CreditInsuranceRow[];
  canWrite: boolean;
  /** 中信保限额属于 trade:credit_read 敏感数据，无权限时不下发也不渲染 */
  canReveal: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<InsuranceForm>(EMPTY_FORM);
  const [deleteTarget, setDeleteTarget] = useState<CreditInsuranceRow | null>(null);

  function openEditor(row: CreditInsuranceRow | null) {
    setEditingId(row?.id ?? null);
    setForm(
      row
        ? {
            buyerCode: row.buyerCode,
            buyerName: row.buyerName,
            buyerCountry: row.buyerCountry,
            buyerAddress: row.buyerAddress,
            limitAmount: row.limitAmount,
            limitUnused: row.limitUnused,
            usedPercent: row.usedPercent,
            currency: row.currency,
            effectiveOn: row.effectiveOn,
            specialTerms: row.specialTerms,
            remark: row.remark,
          }
        : EMPTY_FORM,
    );
    setEditorOpen(true);
  }

  async function submit() {
    setBusy(true);
    const result = await saveCreditInsurance({ id: editingId ?? undefined, accountId, ...form });
    setBusy(false);
    toast(result.message, result.ok ? "info" : "error");
    if (result.ok) {
      setEditorOpen(false);
      router.refresh();
    }
  }

  async function runDelete() {
    if (!deleteTarget) {
      return;
    }
    setBusy(true);
    const result = await deleteCreditInsurance(deleteTarget.id);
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
        <h2 className={cardTitle}>中信保</h2>
        <div className="flex items-center gap-2">
          <span className={meta}>共 {rows.length} 条 · 金额单位以币种为准</span>
          {canWrite ? (
            <button type="button" className={btnGhost} onClick={() => openEditor(null)}>
              <Plus className="h-3.5 w-3.5" />
              新增限额
            </button>
          ) : null}
        </div>
      </div>
      {!canReveal ? (
        <EmptyState>当前账号没有查看信用额度的权限。</EmptyState>
      ) : (
      <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[12px]">
            <thead>
              <tr className={`border-b border-black/[0.06] text-left ${meta}`}>
                <th className="py-2 pr-3 font-medium">买方代码</th>
                <th className="py-2 pr-3 font-medium">买方名称</th>
                <th className="py-2 pr-3 font-medium">国家 / 地址</th>
                <th className="py-2 pr-3 text-right font-medium">限额金额</th>
                <th className="py-2 pr-3 text-right font-medium">限额未用</th>
                <th className="py-2 pr-3 text-right font-medium">使用比例</th>
                <th className="py-2 pr-3 font-medium">生效日</th>
                <th className="py-2 pr-3 font-medium">特别条件</th>
                <th className="py-2 font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-3 py-10">
                    <EmptyState>暂无中信保限额记录。</EmptyState>
                  </td>
                </tr>
              ) : null}
              {rows.map((row) => (
                <tr key={row.id} className="border-b border-black/[0.04] last:border-0">
                  <td className="py-2 pr-3">{row.buyerCode || "—"}</td>
                  <td className="py-2 pr-3 font-medium text-zinc-900">{row.buyerName}</td>
                  <td className="py-2 pr-3">
                    {row.buyerCountry || "—"}
                    {row.buyerAddress ? (
                      <p className="mt-0.5 max-w-[240px] text-[11px] text-zinc-500">
                        {row.buyerAddress}
                      </p>
                    ) : null}
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums">
                    {row.limitAmount ? `${row.limitAmount} ${row.currency}` : "—"}
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums">{row.limitUnused || "—"}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">
                    {row.usedPercent ? `${row.usedPercent}%` : "—"}
                  </td>
                  <td className="py-2 pr-3 tabular-nums">{row.effectiveOn || "—"}</td>
                  <td className="py-2 pr-3">
                    <span className="line-clamp-2 max-w-[220px] text-[11px] text-zinc-500">
                      {row.specialTerms || "—"}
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
      )}

      <Modal
        open={editorOpen}
        title={editingId ? "编辑中信保记录" : "新增中信保记录"}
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
          <label>
            <span className={fieldLabel}>买方代码</span>
            <input
              className={input}
              value={form.buyerCode}
              maxLength={60}
              onChange={(event) => setForm((current) => ({ ...current, buyerCode: event.target.value }))}
            />
          </label>
          <label>
            <span className={fieldLabel}>买方名称</span>
            <input
              className={input}
              value={form.buyerName}
              maxLength={160}
              onChange={(event) => setForm((current) => ({ ...current, buyerName: event.target.value }))}
            />
          </label>
          <label>
            <span className={fieldLabel}>买方国家</span>
            <input
              className={input}
              value={form.buyerCountry}
              maxLength={80}
              onChange={(event) =>
                setForm((current) => ({ ...current, buyerCountry: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>生效日期</span>
            <input
              type="date"
              className={input}
              value={form.effectiveOn}
              onChange={(event) =>
                setForm((current) => ({ ...current, effectiveOn: event.target.value }))
              }
            />
          </label>
          <label className="sm:col-span-2">
            <span className={fieldLabel}>买方地址</span>
            <input
              className={input}
              value={form.buyerAddress}
              maxLength={300}
              onChange={(event) =>
                setForm((current) => ({ ...current, buyerAddress: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>限额金额</span>
            <input
              className={input}
              value={form.limitAmount}
              onChange={(event) =>
                setForm((current) => ({ ...current, limitAmount: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>限额未用</span>
            <input
              className={input}
              value={form.limitUnused}
              onChange={(event) =>
                setForm((current) => ({ ...current, limitUnused: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>使用比例（%）</span>
            <input
              className={input}
              value={form.usedPercent}
              onChange={(event) =>
                setForm((current) => ({ ...current, usedPercent: event.target.value }))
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
            <span className={fieldLabel}>特别生效条件</span>
            <textarea
              className={`${input} min-h-[72px]`}
              value={form.specialTerms}
              maxLength={1000}
              onChange={(event) =>
                setForm((current) => ({ ...current, specialTerms: event.target.value }))
              }
            />
          </label>
          <label className="sm:col-span-2">
            <span className={fieldLabel}>备注</span>
            <input
              className={input}
              value={form.remark}
              maxLength={300}
              onChange={(event) => setForm((current) => ({ ...current, remark: event.target.value }))}
            />
          </label>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除中信保记录"
        description={`确定删除买方「${deleteTarget?.buyerName ?? ""}」的限额记录？`}
        danger
        pending={busy}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void runDelete()}
      />
    </section>
  );
}
