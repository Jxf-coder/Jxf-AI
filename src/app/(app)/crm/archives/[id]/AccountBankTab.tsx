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

import { deleteBankAccount, revealBankAccount, saveBankAccount } from "./credit-actions";
import type { BankAccountRow } from "./credit-types";

interface BankForm {
  beneficiary: string;
  bankName: string;
  bankAddress: string;
  swiftCode: string;
  accountNo: string;
  currency: string;
  isPrimary: boolean;
  remark: string;
}

const EMPTY_FORM: BankForm = {
  beneficiary: "",
  bankName: "",
  bankAddress: "",
  swiftCode: "",
  accountNo: "",
  currency: "USD",
  isPrimary: false,
  remark: "",
};

export function AccountBankTab({
  accountId,
  rows,
  canWrite,
  canReveal,
}: {
  accountId: string;
  rows: BankAccountRow[];
  canWrite: boolean;
  canReveal: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<BankForm>(EMPTY_FORM);
  const [deleteTarget, setDeleteTarget] = useState<BankAccountRow | null>(null);
  const [revealed, setRevealed] = useState<{ id: string; accountNo: string } | null>(null);

  function openEditor(row: BankAccountRow | null) {
    setEditingId(row?.id ?? null);
    setForm(
      row
        ? {
            beneficiary: row.beneficiary,
            bankName: row.bankName,
            bankAddress: row.bankAddress,
            swiftCode: row.swiftCode,
            accountNo: "",
            currency: row.currency,
            isPrimary: row.isPrimary,
            remark: row.remark,
          }
        : EMPTY_FORM,
    );
    setEditorOpen(true);
  }

  async function submit() {
    setBusy(true);
    const result = await saveBankAccount({ id: editingId ?? undefined, accountId, ...form });
    setBusy(false);
    toast(result.message, result.ok ? "info" : "error");
    if (result.ok) {
      setEditorOpen(false);
      router.refresh();
    }
  }

  async function reveal(row: BankAccountRow) {
    setBusy(true);
    const result = await revealBankAccount(row.id);
    setBusy(false);
    if (result.ok) {
      setRevealed({ id: row.id, accountNo: result.accountNo });
    } else {
      toast(result.message, "error");
    }
  }

  async function runDelete() {
    if (!deleteTarget) {
      return;
    }
    setBusy(true);
    const result = await deleteBankAccount(deleteTarget.id);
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
        <h2 className={cardTitle}>银行信息</h2>
        <div className="flex items-center gap-2">
          <span className={meta}>账号默认只显示后 4 位 · 共 {rows.length} 条</span>
          {canWrite ? (
            <button type="button" className={btnGhost} onClick={() => openEditor(null)}>
              <Plus className="h-3.5 w-3.5" />
              新增账户
            </button>
          ) : null}
        </div>
      </div>
      {!canReveal ? (
        <EmptyState>当前账号没有查看银行账户的权限。</EmptyState>
      ) : (
      <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[12px]">
            <thead>
              <tr className={`border-b border-black/[0.06] text-left ${meta}`}>
                <th className="py-2 pr-3 font-medium">收款人</th>
                <th className="py-2 pr-3 font-medium">开户行</th>
                <th className="py-2 pr-3 font-medium">账号</th>
                <th className="py-2 pr-3 font-medium">SWIFT</th>
                <th className="py-2 pr-3 font-medium">币种</th>
                <th className="py-2 pr-3 font-medium">默认</th>
                <th className="py-2 pr-3 font-medium">备注</th>
                <th className="py-2 font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-3 py-10">
                    <EmptyState>暂无银行账户。</EmptyState>
                  </td>
                </tr>
              ) : null}
              {rows.map((row) => (
                <tr key={row.id} className="border-b border-black/[0.04] last:border-0">
                  <td className="py-2 pr-3 font-medium text-zinc-900">{row.beneficiary}</td>
                  <td className="py-2 pr-3">
                    {row.bankName || "—"}
                    {row.bankAddress ? (
                      <p className="mt-0.5 max-w-[260px] text-[11px] text-zinc-500">{row.bankAddress}</p>
                    ) : null}
                  </td>
                  <td className="py-2 pr-3 tabular-nums">
                    {revealed?.id === row.id ? (
                      <span className="font-medium text-zinc-900">{revealed.accountNo}</span>
                    ) : (
                      `••••${row.accountNoLast4}`
                    )}
                    {canReveal && revealed?.id !== row.id ? (
                      <button
                        type="button"
                        className="ml-2 text-[11px] text-apple-blue hover:underline"
                        onClick={() => void reveal(row)}
                        disabled={busy}
                      >
                        查看完整
                      </button>
                    ) : null}
                    {revealed?.id === row.id ? (
                      <button
                        type="button"
                        className="ml-2 text-[11px] text-zinc-500 hover:underline"
                        onClick={() => setRevealed(null)}
                      >
                        隐藏
                      </button>
                    ) : null}
                  </td>
                  <td className="py-2 pr-3">{row.swiftCode || "—"}</td>
                  <td className="py-2 pr-3">{row.currency}</td>
                  <td className="py-2 pr-3">
                    {row.isPrimary ? <span className={badge("blue")}>默认</span> : "—"}
                  </td>
                  <td className="py-2 pr-3">{row.remark || "—"}</td>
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
        title={editingId ? "编辑银行账户" : "新增银行账户"}
        description="账号加密后入库，列表只显示后 4 位"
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
            <span className={fieldLabel}>收款人</span>
            <input
              className={input}
              value={form.beneficiary}
              maxLength={160}
              onChange={(event) =>
                setForm((current) => ({ ...current, beneficiary: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>开户行</span>
            <input
              className={input}
              value={form.bankName}
              maxLength={160}
              onChange={(event) =>
                setForm((current) => ({ ...current, bankName: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>SWIFT 代码</span>
            <input
              className={input}
              value={form.swiftCode}
              maxLength={40}
              onChange={(event) =>
                setForm((current) => ({ ...current, swiftCode: event.target.value.toUpperCase() }))
              }
            />
          </label>
          <label className="sm:col-span-2">
            <span className={fieldLabel}>银行地址</span>
            <input
              className={input}
              value={form.bankAddress}
              maxLength={300}
              onChange={(event) =>
                setForm((current) => ({ ...current, bankAddress: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>银行账号</span>
            <input
              className={input}
              value={form.accountNo}
              maxLength={80}
              placeholder={editingId ? "留空表示不修改" : "必填"}
              onChange={(event) =>
                setForm((current) => ({ ...current, accountNo: event.target.value }))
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
          <label className="flex items-center gap-2 pt-6 text-[12px] text-zinc-700">
            <input
              type="checkbox"
              className="h-4 w-4 rounded border-black/10"
              checked={form.isPrimary}
              onChange={(event) =>
                setForm((current) => ({ ...current, isPrimary: event.target.checked }))
              }
            />
            设为默认收款账户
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
        title="删除银行账户"
        description={`确定删除 ${deleteTarget?.beneficiary ?? ""} 的账户（尾号 ${deleteTarget?.accountNoLast4 ?? ""}）？`}
        danger
        pending={busy}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void runDelete()}
      />
    </section>
  );
}
