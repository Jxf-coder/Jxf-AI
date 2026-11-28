"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Pencil, Plus, Trash2 } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { EmptyState } from "@/components/knowledge/EmptyState";
import {
  badge,
  btnBlue,
  btnGhost,
  fieldLabel,
  input,
} from "@/components/knowledge/tokens";

import {
  deleteCustomerProduct,
  importCustomerProducts,
  saveCustomerProduct,
  type CustomerProductInput,
} from "./product-actions";

export interface CustomerProductRow {
  id: string;
  productId: string;
  productCode: string;
  productName: string;
  customerSku: string;
  customerName: string;
  price: string;
  currency: string;
  validFrom: string;
  validUntil: string;
  packaging: string;
  length: string;
  width: string;
  height: string;
  /** 立方数 CBM（m³）；录入尺寸时自动换算，也允许人工微调 */
  volume: string;
  grossWeight: string;
  netWeight: string;
  qtyPerCarton: string;
  remark: string;
}

export interface ProductOption {
  id: string;
  code: string;
  name: string;
  nameCn: string;
  unit: string;
  refPrice: string;
  packaging: string;
}

interface FormState {
  productId: string;
  customerSku: string;
  customerName: string;
  price: string;
  currency: string;
  validFrom: string;
  validUntil: string;
  packaging: string;
  length: string;
  width: string;
  height: string;
  volume: string;
  grossWeight: string;
  netWeight: string;
  qtyPerCarton: string;
  remark: string;
}

const EMPTY_FORM: FormState = {
  productId: "",
  customerSku: "",
  customerName: "",
  price: "",
  currency: "USD",
  validFrom: "",
  validUntil: "",
  packaging: "",
  length: "",
  width: "",
  height: "",
  volume: "",
  grossWeight: "",
  netWeight: "",
  qtyPerCarton: "",
  remark: "",
};

/** 尺寸单位为 cm：长×宽×高 / 1,000,000 得到 m³；保留 6 位小数并去掉多余 0 */
function cbmOf(length: string, width: string, height: string): string {
  const l = Number(length);
  const w = Number(width);
  const h = Number(height);
  if (!Number.isFinite(l) || !Number.isFinite(w) || !Number.isFinite(h) || l <= 0 || w <= 0 || h <= 0) {
    return "";
  }
  const value = Math.round(((l * w * h) / 1_000_000) * 1e6) / 1e6;
  return value > 0 ? String(value) : "";
}

const TH = "whitespace-nowrap px-3 py-2.5 text-left text-[10.5px] font-semibold uppercase tracking-[0.08em] text-zinc-400";
const TD = "whitespace-nowrap px-3 py-2.5 text-[12px] text-zinc-700 tabular-nums";

export function AccountProductsTab({
  accountId,
  items,
  options,
  canWrite,
}: {
  accountId: string;
  items: CustomerProductRow[];
  options: ProductOption[];
  canWrite: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [deleteTarget, setDeleteTarget] = useState<CustomerProductRow | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [csvText, setCsvText] = useState("");
  const [importFileName, setImportFileName] = useState("");

  function openCreate() {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setOpen(true);
  }

  function openEdit(row: CustomerProductRow) {
    setEditingId(row.id);
    setForm({
      productId: row.productId,
      customerSku: row.customerSku,
      customerName: row.customerName,
      price: row.price,
      currency: row.currency || "USD",
      validFrom: row.validFrom,
      validUntil: row.validUntil,
      packaging: row.packaging,
      length: row.length,
      width: row.width,
      height: row.height,
      volume: row.volume,
      grossWeight: row.grossWeight,
      netWeight: row.netWeight,
      qtyPerCarton: row.qtyPerCarton,
      remark: row.remark,
    });
    setOpen(true);
  }

  function patch(key: keyof FormState, value: string) {
    setForm((current) => {
      const next: FormState = { ...current, [key]: value };
      // 录入长宽高时自动核算 CBM；尺寸不完整时清空自动值，避免残留旧立方数
      if (key === "length" || key === "width" || key === "height") {
        next.volume = cbmOf(next.length, next.width, next.height);
      }
      if (key === "productId") {
        const product = options.find((item) => item.id === value);
        next.currency = current.currency || "USD";
        next.price = current.price || product?.refPrice || "";
        next.packaging = current.packaging || product?.packaging || "";
      }
      return next;
    });
  }

  function submit() {
    startTransition(async () => {
      const payload: CustomerProductInput = { ...form, accountId, id: editingId ?? undefined };
      const result = await saveCustomerProduct(payload);
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      toast(result.message);
      setOpen(false);
      router.refresh();
    });
  }

  function confirmDelete() {
    const target = deleteTarget;
    if (!target) return;
    startTransition(async () => {
      const result = await deleteCustomerProduct(accountId, target.id);
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      toast(result.message);
      setDeleteTarget(null);
      router.refresh();
    });
  }

  function submitImport() {
    startTransition(async () => {
      const result = await importCustomerProducts({ accountId, csv: csvText });
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      toast(result.message);
      setImportOpen(false);
      setCsvText("");
      setImportFileName("");
      router.refresh();
    });
  }

  return (
    <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-zinc-900">商品信息</h2>
          <p className="mt-1 text-[12px] text-zinc-500">
            记录该客户的产品、货号、货价、包装与有效期；明细与产品库联动。
          </p>
        </div>
        {canWrite ? (
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={btnGhost} onClick={() => setImportOpen(true)}>
              批量导入 CSV
            </button>
            <button type="button" className={btnBlue} onClick={openCreate}>
              <Plus className="h-4 w-4" />
              新增商品
            </button>
          </div>
        ) : null}
      </div>

      <div className="overflow-x-auto">
          <table className="w-full min-w-[1180px] border-collapse">
            <thead>
              <tr className="border-b border-black/[0.06]">
                <th className={TH}>产品</th>
                <th className={TH}>客户货号</th>
                <th className={TH}>客户名称</th>
                <th className={TH}>货价</th>
                <th className={TH}>有效期</th>
                <th className={TH}>包装方式</th>
                <th className={TH}>尺寸（长×宽×高 cm）</th>
                <th className={TH}>体积（CBM）</th>
                <th className={TH}>毛重 / 净重</th>
                <th className={TH}>每箱数量</th>
                <th className={TH}>备注</th>
                <th className={TH}>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <tr>
                  <td colSpan={12} className="px-3 py-10">
                    <EmptyState>
                      还没有商品信息，{canWrite ? "点击「新增商品」开始维护。" : "联系有权限的同事补充。"}
                    </EmptyState>
                  </td>
                </tr>
              ) : null}
              {items.map((row) => (
                <tr key={row.id} className="border-b border-black/[0.04] last:border-0 transition-colors hover:bg-apple-hover-tint">
                  <td className="px-3 py-2.5 text-[12px]">
                    <span className="font-medium text-zinc-900">
                      {row.productName || row.customerName || "未关联产品"}
                    </span>
                    {row.productCode ? (
                      <span className="ml-1.5 text-[11px] text-zinc-500">{row.productCode}</span>
                    ) : null}
                  </td>
                  <td className={TD}>{row.customerSku || "—"}</td>
                  <td className={`${TD} max-w-[160px] truncate`} title={row.customerName}>
                    {row.customerName || "—"}
                  </td>
                  <td className={TD}>{row.price ? `${row.price} ${row.currency}` : "—"}</td>
                  <td className={TD}>
                    {row.validFrom || row.validUntil
                      ? `${row.validFrom || "—"} ~ ${row.validUntil || "—"}`
                      : "—"}
                  </td>
                  <td className={TD}>{row.packaging || "—"}</td>
                  <td className={TD}>
                    {row.length || row.width || row.height
                      ? `${row.length || "—"} × ${row.width || "—"} × ${row.height || "—"}`
                      : "—"}
                  </td>
                  <td className={TD}>{row.volume ? `${row.volume} m³` : "—"}</td>
                  <td className={TD}>
                    {row.grossWeight || row.netWeight
                      ? `${row.grossWeight || "—"} / ${row.netWeight || "—"}`
                      : "—"}
                  </td>
                  <td className={TD}>{row.qtyPerCarton || "—"}</td>
                  <td className={`${TD} max-w-[180px] truncate`} title={row.remark}>
                    {row.remark || "—"}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEdit(row)}
                        className="inline-flex h-7 items-center gap-1 rounded-lg bg-apple-canvas px-2 text-[11px] text-zinc-700 transition-colors hover:bg-apple-hover-tint"
                      >
                        <Pencil className="h-3 w-3" />
                        {canWrite ? "编辑" : "查看"}
                      </button>
                      {canWrite ? (
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(row)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg bg-rose-50 px-2 text-[11px] text-rose-600 hover:bg-rose-100"
                        >
                          <Trash2 className="h-3 w-3" />
                          删除
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
      </div>

      <Modal
        open={open}
        title={editingId ? "编辑商品信息" : "新增商品信息"}
        description="产品来自产品库；取消关联时保留客户侧货号与价格"
        pending={pending}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
        footer={
          <>
            <button type="button" className={btnGhost} disabled={pending} onClick={() => setOpen(false)}>
              取消
            </button>
            <button type="button" className={btnBlue} disabled={pending || !canWrite} onClick={submit}>
              {pending ? "保存中…" : "保存"}
            </button>
          </>
        }
      >
        <div className="grid gap-3.5 sm:grid-cols-2">
          <label className="block sm:col-span-2">
            <span className={fieldLabel}>产品</span>
            <Select
              field
              value={form.productId}
              disabled={!canWrite}
              onValueChange={(value) => patch("productId", value)}
              options={[
                { value: "", label: "不关联产品（手动填写）" },
                ...options.map((product) => ({
                  value: product.id,
                  label: `${product.code} ${product.name}${product.nameCn ? `（${product.nameCn}）` : ""}`,
                })),
              ]}
            />
            <span className="mt-1 block text-[11px] text-zinc-500">
              不关联产品时，请至少填写客户货号或客户方名称。
            </span>
          </label>
          <label className="block">
            <span className={fieldLabel}>客户货号</span>
            <input
              className={input}
              value={form.customerSku}
              disabled={!canWrite}
              onChange={(event) => patch("customerSku", event.target.value)}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>客户方名称</span>
            <input
              className={input}
              value={form.customerName}
              disabled={!canWrite}
              onChange={(event) => patch("customerName", event.target.value)}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>货价</span>
            <input
              type="number"
              min="0"
              step="any"
              className={input}
              value={form.price}
              disabled={!canWrite}
              onChange={(event) => patch("price", event.target.value)}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>币种</span>
            <Select
              field
              value={form.currency}
              disabled={!canWrite}
              onValueChange={(value) => patch("currency", value)}
              options={[
                { value: "USD", label: "USD" },
                { value: "CNY", label: "CNY" },
                { value: "EUR", label: "EUR" },
                { value: "GBP", label: "GBP" },
                { value: "JPY", label: "JPY" },
              ]}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>有效期起</span>
            <input
              type="date"
              className={input}
              value={form.validFrom}
              disabled={!canWrite}
              onChange={(event) => patch("validFrom", event.target.value)}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>有效期止</span>
            <input
              type="date"
              className={input}
              value={form.validUntil}
              disabled={!canWrite}
              onChange={(event) => patch("validUntil", event.target.value)}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>包装方式</span>
            <input
              className={input}
              value={form.packaging}
              disabled={!canWrite}
              onChange={(event) => patch("packaging", event.target.value)}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>每箱数量</span>
            <input
              type="number"
              min="0"
              step="any"
              className={input}
              value={form.qtyPerCarton}
              disabled={!canWrite}
              onChange={(event) => patch("qtyPerCarton", event.target.value)}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>长</span>
            <input
              type="number"
              min="0"
              step="any"
              className={input}
              value={form.length}
              disabled={!canWrite}
              onChange={(event) => patch("length", event.target.value)}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>宽</span>
            <input
              type="number"
              min="0"
              step="any"
              className={input}
              value={form.width}
              disabled={!canWrite}
              onChange={(event) => patch("width", event.target.value)}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>高（cm）</span>
            <input
              type="number"
              min="0"
              step="any"
              className={input}
              value={form.height}
              disabled={!canWrite}
              onChange={(event) => patch("height", event.target.value)}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>立方数（CBM）</span>
            <input
              type="number"
              min="0"
              step="any"
              className={input}
              value={form.volume}
              disabled={!canWrite}
              placeholder="录入长宽高后自动换算，可手动微调"
              onChange={(event) => patch("volume", event.target.value)}
            />
            <span className="mt-1 block text-[11px] text-zinc-400">
              按 cm 录入时自动按 长×宽×高 ÷ 1,000,000 换算为 m³
            </span>
          </label>
          <label className="block">
            <span className={fieldLabel}>毛重</span>
            <input
              type="number"
              min="0"
              step="any"
              className={input}
              value={form.grossWeight}
              disabled={!canWrite}
              onChange={(event) => patch("grossWeight", event.target.value)}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>净重</span>
            <input
              type="number"
              min="0"
              step="any"
              className={input}
              value={form.netWeight}
              disabled={!canWrite}
              onChange={(event) => patch("netWeight", event.target.value)}
            />
          </label>
          <label className="block sm:col-span-2">
            <span className={fieldLabel}>备注</span>
            <textarea
              className={`${input} min-h-[60px] resize-y`}
              value={form.remark}
              disabled={!canWrite}
              onChange={(event) => patch("remark", event.target.value)}
            />
          </label>
        </div>
        <p className="mt-3 text-[11px] text-zinc-500">
          {form.productId ? (
            <span className={badge("blue")}>
              {options.find((item) => item.id === form.productId)?.unit || "单位未设置"}
            </span>
          ) : (
            "不关联产品时，列表的产品列显示客户方名称；建议至少填写客户货号。"
          )}
        </p>
      </Modal>

      <Modal
        open={importOpen}
        title="批量导入客户商品信息"
        description="表头需包含「产品代码」；同产品同客户货号会更新既有行"
        pending={pending}
        onClose={() => {
          if (!pending) setImportOpen(false);
        }}
        footer={
          <>
            <button type="button" className={btnGhost} disabled={pending} onClick={() => setImportOpen(false)}>
              取消
            </button>
            <button
              type="button"
              className={btnBlue}
              disabled={pending || !csvText.trim()}
              onClick={submitImport}
            >
              {pending ? "导入中…" : "开始导入"}
            </button>
          </>
        }
      >
        <div className="grid gap-3.5">
          <label className="block">
            <span className={fieldLabel}>选择 CSV 文件</span>
            <input
              type="file"
              accept=".csv,text/csv"
              disabled={pending}
              className="block w-full text-[12px] text-zinc-600 file:mr-2 file:rounded-lg file:border-0 file:bg-apple-canvas file:px-3 file:py-1.5 file:text-[11px] file:font-medium file:text-zinc-700 hover:file:bg-apple-hover-tint"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                setImportFileName(file.name);
                file
                  .text()
                  .then((value) => setCsvText(value))
                  .catch(() => toast("读取文件失败", "error"));
              }}
            />
            {importFileName ? <span className="mt-1 block text-[11px] text-zinc-500">{importFileName}</span> : null}
          </label>
          <label className="block">
            <span className={fieldLabel}>或直接粘贴 CSV</span>
            <textarea
              className={`${input} min-h-[180px] resize-y font-mono text-[11px]`}
              value={csvText}
              disabled={pending}
              onChange={(event) => setCsvText(event.target.value)}
              placeholder={"产品代码,客户货号,客户名称,货价,币种,有效期起,有效期止,包装方式,长,宽,高,毛重,净重,每箱数量,备注\n000001,SKU-1,Buyer,12.5,USD,2026-01-01,2026-12-31,纸箱,10,10,10,1.2,1,20,备注"}
            />
          </label>
          <p className="text-[11px] leading-relaxed text-zinc-500">
            必填列：产品代码；其余列可留空。单次最多 500 行；产品代码必须已在产品库中存在且当前账号可见。
          </p>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除商品信息"
        description={
          deleteTarget
            ? `确认删除「${deleteTarget.productName || deleteTarget.customerSku || "该商品"}」？`
            : undefined
        }
        confirmLabel="删除"
        danger
        pending={pending}
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
