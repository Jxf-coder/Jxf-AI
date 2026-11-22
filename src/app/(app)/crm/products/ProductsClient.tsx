"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

import {
  Copy,
  ImageIcon,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import {
  badge,
  btnBlue,
  btnGhost,
  cardTitle,
  emptyState,
  fieldLabel,
  input,
  pageSubtitle,
  pageTitle,
  pageWrap,
} from "@/components/knowledge/tokens";

import { CategoryTree, type CategoryNode } from "./CategoryTree";
import {
  deleteProduct,
  loadProductPricing,
  loadProductPrices,
  saveProduct,
  type ProductInput,
  type ProductPricing,
} from "./actions";

export type ProductCategoryNode = CategoryNode;

interface PriceFormRow {
  key: string;
  currency: string;
  price: string;
  minQty: string;
  validFrom: string;
  validTo: string;
}

export interface ProductRow {
  id: string;
  code: string;
  name: string;
  nameCn: string;
  specCn: string;
  categoryId: string;
  categoryName: string;
  unit: string;
  packaging: string;
  packUnit: string;
  packQty: string;
  refPrice: string;
  currency: string;
  weight: string;
  cartonGross: string;
  volume: string;
  hsCode: string;
  description: string;
  hasImage: boolean;
  imageVersion: string;
  qrPayload: string;
  remark: string;
  status: string;
  updatedAt: string;
}

export interface ProductFilters {
  q: string;
  category: string;
  status: string;
}

interface FormState {
  code: string;
  name: string;
  nameCn: string;
  specCn: string;
  categoryId: string;
  unit: string;
  packaging: string;
  packUnit: string;
  packQty: string;
  refPrice: string;
  currency: string;
  weight: string;
  cartonGross: string;
  volume: string;
  hsCode: string;
  description: string;
  qrPayload: string;
  remark: string;
  status: string;
  costPrice: string;
  purchasePrice: string;
  floorPrice: string;
  minMargin: string;
}

const EMPTY_FORM: FormState = {
  code: "",
  name: "",
  nameCn: "",
  specCn: "",
  categoryId: "",
  unit: "Piece",
  packaging: "",
  packUnit: "",
  packQty: "",
  refPrice: "",
  currency: "USD",
  weight: "",
  cartonGross: "",
  volume: "",
  hsCode: "",
  description: "",
  qrPayload: "",
  remark: "",
  status: "active",
  costPrice: "",
  purchasePrice: "",
  floorPrice: "",
  minMargin: "",
};

const CURRENCY_OPTIONS = [
  { value: "USD", label: "USD 美元" },
  { value: "CNY", label: "CNY 人民币" },
  { value: "EUR", label: "EUR 欧元" },
  { value: "GBP", label: "GBP 英镑" },
  { value: "JPY", label: "JPY 日元" },
];

const UNIT_OPTIONS = [
  { value: "Piece", label: "Piece 件" },
  { value: "Set", label: "Set 套" },
  { value: "Carton", label: "Carton 箱" },
  { value: "Drum", label: "Drum 桶" },
  { value: "Bag", label: "Bag 袋" },
  { value: "Meter", label: "Meter 米" },
  { value: "Kilogram", label: "Kilogram 千克" },
];

const STATUS_OPTIONS = [
  { value: "active", label: "启用" },
  { value: "inactive", label: "停用" },
];

const FILTER_STATUS_OPTIONS = [{ value: "", label: "全部状态" }, ...STATUS_OPTIONS];

const panel = "rounded-2xl border border-slate-200/60 bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)]";
const TH = "whitespace-nowrap px-3 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wide text-zinc-500";
const TD = "whitespace-nowrap px-3 py-2.5 text-[12px] text-zinc-700 tabular-nums";

function formatNumber(value: string): string {
  if (!value) {
    return "—";
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return value;
  }
  const [intPart, fracPart] = String(parsed).split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fracPart ? `${grouped}.${fracPart}` : grouped;
}

function buildHref(filters: ProductFilters, categoryId: string, page = 1): string {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.status) params.set("status", filters.status);
  if (categoryId) params.set("category", categoryId);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/crm/products?${query}` : "/crm/products";
}

export function ProductsClient({
  products,
  categories,
  filters,
  total,
  page,
  pageSize,
  canWrite,
  canPrice,
  canFloor,
}: {
  products: ProductRow[];
  categories: ProductCategoryNode[];
  filters: ProductFilters;
  total: number;
  page: number;
  pageSize: number;
  canWrite: boolean;
  canPrice: boolean;
  canFloor: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [pricingLoading, setPricingLoading] = useState(false);
  const [prices, setPrices] = useState<PriceFormRow[]>([]);
  const [pricesReady, setPricesReady] = useState(true);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProductRow | null>(null);
  const [keyword, setKeyword] = useState(filters.q);

  const editing = editingId ? products.find((row) => row.id === editingId) ?? null : null;

  useEffect(() => {
    setKeyword(filters.q);
  }, [filters.q]);

  useEffect(() => {
    if (!open || !editingId) {
      return;
    }
    let alive = true;
    setPricingLoading(true);
    loadProductPrices(editingId)
      .then((rows) => {
        if (!alive) return;
        setPrices(
          rows.map((row) => ({
            key: row.id,
            currency: row.currency,
            price: row.price,
            minQty: row.minQty,
            validFrom: row.validFrom,
            validTo: row.validTo,
          })),
        );
        setPricesReady(true);
      })
      .catch(() => {
        if (alive) {
          setPrices([]);
          setPricesReady(false);
        }
      });
    loadProductPricing(editingId)
      .then((pricing: ProductPricing | null) => {
        if (!alive) return;
        setForm((current) => ({
          ...current,
          costPrice: pricing?.costPrice === null || pricing?.costPrice === undefined ? "" : String(pricing.costPrice),
          purchasePrice:
            pricing?.purchasePrice === null || pricing?.purchasePrice === undefined
              ? ""
              : String(pricing.purchasePrice),
          floorPrice: pricing?.floorPrice === null || pricing?.floorPrice === undefined ? "" : String(pricing.floorPrice),
          minMargin:
            pricing?.minMargin === null || pricing?.minMargin === undefined
              ? ""
              : String(Number((pricing.minMargin * 100).toFixed(4))),
        }));
      })
      .finally(() => {
        if (alive) setPricingLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, editingId]);

  useEffect(() => {
    return () => {
      if (imagePreview) {
        URL.revokeObjectURL(imagePreview);
      }
    };
  }, [imagePreview]);

  /** 抽屉打开期间锁定页面滚动，并支持 Esc 关闭（保存中不关闭） */
  useEffect(() => {
    if (!open) {
      return;
    }
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !pending) {
        setOpen(false);
        setPrices([]);
        setImageFile(null);
        setImagePreview(null);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, pending]);

  function openCreate() {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setPrices([]);
    setPricesReady(true);
    setImageFile(null);
    setImagePreview(null);
    setOpen(true);
  }

  function openEdit(row: ProductRow) {
    setEditingId(row.id);
    setForm({
      code: row.code,
      name: row.name,
      nameCn: row.nameCn,
      specCn: row.specCn,
      categoryId: row.categoryId,
      unit: row.unit,
      packaging: row.packaging,
      packUnit: row.packUnit,
      packQty: row.packQty,
      refPrice: row.refPrice,
      currency: row.currency || "USD",
      weight: row.weight,
      cartonGross: row.cartonGross,
      volume: row.volume,
      hsCode: row.hsCode,
      description: row.description,
      qrPayload: row.qrPayload,
      remark: row.remark,
      status: row.status,
      costPrice: "",
      purchasePrice: "",
      floorPrice: "",
      minMargin: "",
    });
    setPrices([]);
    setPricesReady(false);
    setImageFile(null);
    setImagePreview(null);
    setOpen(true);
  }

  function closeDrawer() {
    if (pending) return;
    setOpen(false);
    setPrices([]);
    setImageFile(null);
    setImagePreview(null);
  }

  function patch(key: keyof FormState, value: string) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function addPrice() {
    setPrices((current) => [
      ...current,
      {
        key: `price-${Date.now()}-${current.length}`,
        currency: form.currency || "USD",
        price: "",
        minQty: "0",
        validFrom: "",
        validTo: "",
      },
    ]);
  }

  function patchPrice(index: number, key: keyof Omit<PriceFormRow, "key">, value: string) {
    setPrices((current) =>
      current.map((row, rowIndex) => (rowIndex === index ? { ...row, [key]: value } : row)),
    );
  }

  function removePrice(index: number) {
    setPrices((current) => current.filter((_, rowIndex) => rowIndex !== index));
  }

  function selectCategory(id: string) {
    router.push(buildHref(filters, id));
  }

  function submit() {
    startTransition(async () => {
      const payload: ProductInput = {
        ...form,
        id: editingId ?? undefined,
        ...(pricesReady ? { prices: prices.map(({ key, ...row }) => row) } : {}),
      };
      const result = await saveProduct(payload);
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      let message = result.message;
      if (imageFile && result.productId) {
        const body = new FormData();
        body.append("productId", result.productId);
        body.append("file", imageFile);
        const response = await fetch("/api/crm/products/image", { method: "POST", body });
        const json = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (!json.ok) {
          toast(`产品已保存，但图片上传失败：${json.error ?? "未知错误"}`, "error");
          setOpen(false);
          setPrices([]);
          router.refresh();
          return;
        }
        message = `${message}，图片已更新`;
      }
      toast(message);
      setOpen(false);
      setPrices([]);
      setImageFile(null);
      setImagePreview(null);
      router.refresh();
    });
  }

  function confirmDelete() {
    const target = deleteTarget;
    if (!target) return;
    startTransition(async () => {
      const result = await deleteProduct(target.id);
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      toast(result.message);
      setDeleteTarget(null);
      router.refresh();
    });
  }

  function removeImage() {
    if (!editingId) return;
    startTransition(async () => {
      const response = await fetch(`/api/crm/products/image?productId=${editingId}`, {
        method: "DELETE",
      });
      const json = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!json.ok) {
        toast(json.error ?? "删除图片失败", "error");
        return;
      }
      toast("产品图片已删除");
      router.refresh();
    });
  }

  function copyQr(payload: string) {
    if (!payload) return;
    const task = navigator.clipboard?.writeText(payload);
    if (!task) {
      toast("当前环境不支持自动复制，请手动选择", "error");
      return;
    }
    task.then(() => toast("二维码内容已复制")).catch(() => toast("复制失败，请手动选择", "error"));
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const imageUrl = editing?.hasImage ? `/api/crm/products/image/${editing.id}?v=${encodeURIComponent(editing.imageVersion)}` : null;

  return (
    <section className={pageWrap}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className={pageTitle}>产品档案管理</h1>
          <p className={pageSubtitle}>
            维护产品主数据、包装参数与多级类别。成本价、底价按权限单独展示，列表默认不返回敏感列。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/crm/products/categories" className={btnGhost}>
            类别设置
          </Link>
          {canWrite ? (
            <button type="button" className={btnBlue} onClick={openCreate}>
              <Plus className="h-4 w-4" />
              新增产品
            </button>
          ) : null}
        </div>
      </div>

      <div className="mt-5 grid gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
        <aside className={`${panel} h-fit`}>
          <h2 className={`${cardTitle} mb-3 text-[13px]`}>产品类别</h2>
          <CategoryTree categories={categories} selected={filters.category} onSelect={selectCategory} />
        </aside>

        <div className={panel}>
          <form method="get" action="/crm/products" className="mb-3 flex flex-wrap items-center gap-2">
            {filters.category ? <input type="hidden" name="category" value={filters.category} /> : null}
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
              <input
                name="q"
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder="搜索产品代码、名称、中文简称、规格"
                className="h-9 w-full rounded-xl border-0 bg-slate-100/80 pl-9 pr-3 text-[12px] text-zinc-900 outline-none transition-colors placeholder:text-zinc-400 focus:bg-white focus:ring-2 focus:ring-apple-blue/20"
              />
            </div>
            <Select
              name="status"
              value={filters.status}
              onValueChange={(value) => router.push(buildHref({ ...filters, status: value }, filters.category))}
              options={FILTER_STATUS_OPTIONS}
              className="w-32"
            />
            <button type="submit" className={btnGhost}>
              查询
            </button>
            <span className="ml-auto text-[11px] text-zinc-500">共 {total} 条</span>
          </form>

          {products.length === 0 ? (
            <div className={emptyState}>当前条件下没有产品，换个类别或关键字试试。</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1180px] border-collapse">
                <thead>
                  <tr className="border-b border-black/[0.06]">
                    <th className={TH}>产品代码</th>
                    <th className={TH}>产品名称</th>
                    <th className={TH}>中文简称</th>
                    <th className={TH}>类别</th>
                    <th className={TH}>产品重量</th>
                    <th className={TH}>计价单位</th>
                    <th className={TH}>参考售价</th>
                    <th className={TH}>每箱毛重</th>
                    <th className={TH}>包装数量</th>
                    <th className={TH}>体积</th>
                    <th className={TH}>产品图片</th>
                    <th className={TH}>备注</th>
                    <th className={TH}>二维码</th>
                    <th className={TH}>状态</th>
                    <th className={TH}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {products.map((row) => (
                    <tr key={row.id} className="border-b border-black/[0.04] last:border-0 hover:bg-slate-50/60">
                      <td className={TD}>{row.code}</td>
                      <td className={`${TD} max-w-[220px] truncate font-medium text-zinc-900`} title={row.name}>
                        {row.name}
                      </td>
                      <td className={`${TD} max-w-[160px] truncate`} title={row.nameCn}>
                        {row.nameCn || "—"}
                      </td>
                      <td className={TD}>{row.categoryName || "—"}</td>
                      <td className={TD}>{formatNumber(row.weight)}</td>
                      <td className={TD}>{row.unit || "—"}</td>
                      <td className={TD}>
                        {row.refPrice ? `${formatNumber(row.refPrice)} ${row.currency}` : "—"}
                      </td>
                      <td className={TD}>{formatNumber(row.cartonGross)}</td>
                      <td className={TD}>{formatNumber(row.packQty)}</td>
                      <td className={TD}>{formatNumber(row.volume)}</td>
                      <td className="px-3 py-2">
                        {row.hasImage ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={`/api/crm/products/image/${row.id}?v=${encodeURIComponent(row.imageVersion)}`}
                            alt={row.name}
                            className="h-9 w-9 rounded-lg object-cover ring-1 ring-black/[0.06]"
                          />
                        ) : (
                          <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-zinc-400">
                            <ImageIcon className="h-4 w-4" />
                          </span>
                        )}
                      </td>
                      <td className={`${TD} max-w-[180px] truncate`} title={row.remark}>
                        {row.remark || "—"}
                      </td>
                      <td className="px-3 py-2">
                        {row.qrPayload ? (
                          <button
                            type="button"
                            onClick={() => copyQr(row.qrPayload)}
                            className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2 py-1 text-[11px] text-zinc-600 hover:bg-slate-200"
                            title={row.qrPayload}
                          >
                            <Copy className="h-3 w-3" />
                            复制
                          </button>
                        ) : (
                          <span className="text-[11px] text-zinc-400">—</span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <span className={badge(row.status === "active" ? "ok" : "muted")}>
                          {row.status === "active" ? "启用" : "停用"}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openEdit(row)}
                            className="inline-flex h-7 items-center gap-1 rounded-lg bg-slate-100 px-2 text-[11px] text-zinc-700 hover:bg-slate-200"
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
          )}

          {totalPages > 1 ? (
            <div className="mt-3 flex items-center justify-end gap-2 text-[12px] text-zinc-500">
              <Link
                href={buildHref(filters, filters.category, Math.max(1, page - 1))}
                className={`${btnGhost} ${page <= 1 ? "pointer-events-none opacity-40" : ""}`}
              >
                上一页
              </Link>
              <span className="tabular-nums">
                {page} / {totalPages}
              </span>
              <Link
                href={buildHref(filters, filters.category, Math.min(totalPages, page + 1))}
                className={`${btnGhost} ${page >= totalPages ? "pointer-events-none opacity-40" : ""}`}
              >
                下一页
              </Link>
            </div>
          ) : null}
        </div>
      </div>

      {open ? (
        <div className="fixed inset-0 z-[80]">
          <button
            type="button"
            aria-label="关闭"
            className="absolute inset-0 animate-[fade-in_0.18s_ease] bg-zinc-900/25 backdrop-blur-[2px] motion-reduce:animate-none"
            onClick={closeDrawer}
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label={editingId ? "编辑产品" : "新增产品"}
            className="absolute right-0 top-0 flex h-full w-full max-w-[600px] animate-sheet-in flex-col bg-white shadow-2xl motion-reduce:animate-none sm:rounded-l-2xl"
          >
            <div className="flex items-start justify-between gap-3 border-b border-black/[0.05] px-5 py-4">
              <div>
                <h3 className="text-[15px] font-semibold tracking-tight text-zinc-900">
                  {editingId ? `编辑产品：${editing?.name ?? ""}` : "新增产品"}
                </h3>
                <p className="mt-1 text-[11px] text-zinc-500">
                  {canWrite ? "代码在租户内唯一；敏感价格按权限单独保存。" : "当前为只读视图。"}
                </p>
              </div>
              <button type="button" onClick={closeDrawer} className="rounded-lg p-1 text-zinc-400 hover:bg-slate-100">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4">
              <div className="grid gap-3.5 sm:grid-cols-2">
                <label className="block">
                  <span className={fieldLabel}>产品代码 *</span>
                  <input
                    className={input}
                    value={form.code}
                    disabled={!canWrite}
                    onChange={(event) => patch("code", event.target.value)}
                    placeholder="如 000009"
                  />
                </label>
                <label className="block">
                  <span className={fieldLabel}>产品名称 *</span>
                  <input
                    className={input}
                    value={form.name}
                    disabled={!canWrite}
                    onChange={(event) => patch("name", event.target.value)}
                  />
                </label>
                <label className="block">
                  <span className={fieldLabel}>中文简称</span>
                  <input
                    className={input}
                    value={form.nameCn}
                    disabled={!canWrite}
                    onChange={(event) => patch("nameCn", event.target.value)}
                  />
                </label>
                <label className="block">
                  <span className={fieldLabel}>中文规格</span>
                  <input
                    className={input}
                    value={form.specCn}
                    disabled={!canWrite}
                    onChange={(event) => patch("specCn", event.target.value)}
                  />
                </label>
                <label className="block">
                  <span className={fieldLabel}>产品类别</span>
                  <Select
                    field
                    value={form.categoryId}
                    disabled={!canWrite}
                    onValueChange={(value) => patch("categoryId", value)}
                    options={[
                      { value: "", label: "未分类" },
                      ...categories.map((category) => ({
                        value: category.id,
                        label: `${category.code} ${category.name}`,
                      })),
                    ]}
                  />
                </label>
                <label className="block">
                  <span className={fieldLabel}>计价单位</span>
                  <Select
                    field
                    value={form.unit}
                    disabled={!canWrite}
                    onValueChange={(value) => patch("unit", value)}
                    options={UNIT_OPTIONS}
                  />
                </label>
                <label className="block">
                  <span className={fieldLabel}>包装方式</span>
                  <input
                    className={input}
                    value={form.packaging}
                    disabled={!canWrite}
                    onChange={(event) => patch("packaging", event.target.value)}
                    placeholder="如 纸箱 / 托盘"
                  />
                </label>
                <label className="block">
                  <span className={fieldLabel}>包装单位</span>
                  <input
                    className={input}
                    value={form.packUnit}
                    disabled={!canWrite}
                    onChange={(event) => patch("packUnit", event.target.value)}
                    placeholder="如 Carton"
                  />
                </label>
                <label className="block">
                  <span className={fieldLabel}>包装数量</span>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    className={input}
                    value={form.packQty}
                    disabled={!canWrite}
                    onChange={(event) => patch("packQty", event.target.value)}
                  />
                </label>
                <label className="block">
                  <span className={fieldLabel}>参考售价</span>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    className={input}
                    value={form.refPrice}
                    disabled={!canWrite}
                    onChange={(event) => patch("refPrice", event.target.value)}
                  />
                </label>
                <label className="block">
                  <span className={fieldLabel}>币种</span>
                  <Select
                    field
                    value={form.currency}
                    disabled={!canWrite}
                    onValueChange={(value) => patch("currency", value)}
                    options={CURRENCY_OPTIONS}
                  />
                </label>
                <label className="block">
                  <span className={fieldLabel}>产品重量</span>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    className={input}
                    value={form.weight}
                    disabled={!canWrite}
                    onChange={(event) => patch("weight", event.target.value)}
                  />
                </label>
                <label className="block">
                  <span className={fieldLabel}>每箱毛重</span>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    className={input}
                    value={form.cartonGross}
                    disabled={!canWrite}
                    onChange={(event) => patch("cartonGross", event.target.value)}
                  />
                </label>
                <label className="block">
                  <span className={fieldLabel}>体积（m³）</span>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    className={input}
                    value={form.volume}
                    disabled={!canWrite}
                    onChange={(event) => patch("volume", event.target.value)}
                  />
                </label>
                <label className="block">
                  <span className={fieldLabel}>海关代码</span>
                  <input
                    className={input}
                    value={form.hsCode}
                    disabled={!canWrite}
                    onChange={(event) => patch("hsCode", event.target.value)}
                  />
                </label>
                <label className="block">
                  <span className={fieldLabel}>产品状态</span>
                  <Select
                    field
                    value={form.status}
                    disabled={!canWrite}
                    onValueChange={(value) => patch("status", value)}
                    options={STATUS_OPTIONS}
                  />
                </label>
              </div>

              <label className="mt-3.5 block">
                <span className={fieldLabel}>货描 / 产品描述</span>
                <textarea
                  className={`${input} min-h-[70px] resize-y`}
                  value={form.description}
                  disabled={!canWrite}
                  onChange={(event) => patch("description", event.target.value)}
                />
              </label>
              <label className="mt-3.5 block">
                <span className={fieldLabel}>备注</span>
                <textarea
                  className={`${input} min-h-[60px] resize-y`}
                  value={form.remark}
                  disabled={!canWrite}
                  onChange={(event) => patch("remark", event.target.value)}
                  placeholder="如 20尺柜装 20 个托"
                />
              </label>
              <label className="mt-3.5 block">
                <span className={fieldLabel}>二维码内容</span>
                <input
                  className={input}
                  value={form.qrPayload}
                  disabled={!canWrite}
                  onChange={(event) => patch("qrPayload", event.target.value)}
                  placeholder="留空则不生成；可填产品代码或外部链接"
                />
              </label>

              {canPrice || canFloor ? (
                <div className="mt-5 rounded-2xl bg-slate-50 p-3.5">
                  <h4 className="mb-2 text-[12px] font-semibold text-zinc-800">敏感价格</h4>
                  {pricingLoading ? (
                    <p className="text-[11px] text-zinc-500">正在读取价格…</p>
                  ) : (
                    <div className="grid gap-3.5 sm:grid-cols-2">
                      {canPrice ? (
                        <>
                          <label className="block">
                            <span className={fieldLabel}>成本价</span>
                            <input
                              type="number"
                              min="0"
                              step="any"
                              className={input}
                              value={form.costPrice}
                              disabled={!canWrite}
                              onChange={(event) => patch("costPrice", event.target.value)}
                            />
                          </label>
                          <label className="block">
                            <span className={fieldLabel}>采购价</span>
                            <input
                              type="number"
                              min="0"
                              step="any"
                              className={input}
                              value={form.purchasePrice}
                              disabled={!canWrite}
                              onChange={(event) => patch("purchasePrice", event.target.value)}
                            />
                          </label>
                        </>
                      ) : null}
                      {canFloor ? (
                        <>
                          <label className="block">
                            <span className={fieldLabel}>底价</span>
                            <input
                              type="number"
                              min="0"
                              step="any"
                              className={input}
                              value={form.floorPrice}
                              disabled={!canWrite}
                              onChange={(event) => patch("floorPrice", event.target.value)}
                            />
                          </label>
                          <label className="block">
                            <span className={fieldLabel}>最低毛利率（%）</span>
                            <input
                              type="number"
                              min="0"
                              max="100"
                              step="any"
                              className={input}
                              value={form.minMargin}
                              disabled={!canWrite}
                              onChange={(event) => patch("minMargin", event.target.value)}
                            />
                          </label>
                        </>
                      ) : null}
                    </div>
                  )}
                </div>
              ) : null}

              <div className="mt-5">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div>
                    <h4 className="text-[12px] font-semibold text-zinc-800">多价格表</h4>
                    <p className="mt-0.5 text-[11px] text-zinc-500">
                      按币种与起订量维护阶梯价；保存时整表替换。
                    </p>
                  </div>
                  {canWrite && pricesReady ? (
                    <button type="button" onClick={addPrice} className={btnGhost}>
                      <Plus className="h-3.5 w-3.5" />
                      添加价格
                    </button>
                  ) : null}
                </div>
                {prices.length === 0 ? (
                  <p className="rounded-xl bg-slate-50 px-3 py-2 text-[11px] text-zinc-500">
                    {pricesReady
                      ? "未配置多价格表；列表与查询仍使用上方「参考售价」。"
                      : "价格表读取失败，本次保存不会改动已有价格；请重新打开后再试。"}
                  </p>
                ) : (
                  <div className="space-y-2">
                    <div className="grid grid-cols-[76px_minmax(0,1fr)_92px_128px_128px_28px] gap-2 px-1 text-[10px] text-zinc-500">
                      <span>币种</span>
                      <span>单价</span>
                      <span>起订量</span>
                      <span>有效期起</span>
                      <span>有效期止</span>
                      <span />
                    </div>
                    {prices.map((row, index) => (
                      <div
                        key={row.key}
                        className="grid grid-cols-[76px_minmax(0,1fr)_92px_128px_128px_28px] items-center gap-2"
                      >
                        <input
                          className={`${input} h-9 text-center uppercase`}
                          value={row.currency}
                          maxLength={3}
                          disabled={!canWrite}
                          onChange={(event) => patchPrice(index, "currency", event.target.value.toUpperCase())}
                        />
                        <input
                          type="number"
                          min="0"
                          step="any"
                          className={`${input} h-9`}
                          value={row.price}
                          disabled={!canWrite}
                          onChange={(event) => patchPrice(index, "price", event.target.value)}
                        />
                        <input
                          type="number"
                          min="0"
                          step="any"
                          className={`${input} h-9`}
                          value={row.minQty}
                          disabled={!canWrite}
                          onChange={(event) => patchPrice(index, "minQty", event.target.value)}
                        />
                        <input
                          type="date"
                          className={`${input} h-9`}
                          value={row.validFrom}
                          disabled={!canWrite}
                          onChange={(event) => patchPrice(index, "validFrom", event.target.value)}
                        />
                        <input
                          type="date"
                          className={`${input} h-9`}
                          value={row.validTo}
                          disabled={!canWrite}
                          onChange={(event) => patchPrice(index, "validTo", event.target.value)}
                        />
                        {canWrite ? (
                          <button
                            type="button"
                            onClick={() => removePrice(index)}
                            className="inline-flex h-9 w-7 items-center justify-center rounded-lg text-zinc-400 hover:bg-rose-50 hover:text-rose-600"
                            title="删除这一行"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        ) : (
                          <span />
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="mt-5">
                <span className={fieldLabel}>产品图片</span>
                <div className="flex items-center gap-3">
                  {imagePreview ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={imagePreview} alt="待上传预览" className="h-16 w-16 rounded-xl object-cover ring-1 ring-black/[0.06]" />
                  ) : imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={imageUrl} alt={form.name} className="h-16 w-16 rounded-xl object-cover ring-1 ring-black/[0.06]" />
                  ) : (
                    <span className="inline-flex h-16 w-16 items-center justify-center rounded-xl bg-slate-100 text-zinc-400">
                      <ImageIcon className="h-5 w-5" />
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      disabled={!canWrite || pending}
                      className="block w-full text-[12px] text-zinc-600 file:mr-2 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:text-[11px] file:font-medium file:text-zinc-700 hover:file:bg-slate-200"
                      onChange={(event) => {
                        const file = event.target.files?.[0] ?? null;
                        setImageFile(file);
                        setImagePreview(file ? URL.createObjectURL(file) : null);
                      }}
                    />
                    <p className="mt-1 text-[11px] text-zinc-500">PNG / JPG / WEBP / GIF，建议 1:1，单张不超过 5 MB。</p>
                    {editingId && imageUrl && canWrite ? (
                      <button type="button" onClick={removeImage} className="mt-1 text-[11px] text-rose-600 hover:underline">
                        删除现有图片
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-black/[0.05] px-5 py-3.5">
              <button type="button" className={btnGhost} onClick={closeDrawer} disabled={pending}>
                取消
              </button>
              {canWrite ? (
                <button type="button" className={btnBlue} onClick={submit} disabled={pending}>
                  {pending ? "保存中…" : "保存"}
                </button>
              ) : null}
            </div>
          </aside>
        </div>
      ) : null}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除产品"
        description={
          deleteTarget
            ? `确认删除「${deleteTarget.name}（${deleteTarget.code}）」？已被客户商品引用的产品会阻止删除。`
            : undefined
        }
        confirmLabel="删除"
        danger
        pending={pending}
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </section>
  );
}
