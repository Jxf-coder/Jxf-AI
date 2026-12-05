"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ChangeEvent, type ReactNode } from "react";

import {
  Check,
  Copy,
  Download,
  ImageIcon,
  LayoutGrid,
  List,
  Mail,
  Pencil,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
} from "lucide-react";

import { ColumnSettingsModal } from "../accounts/ColumnSettingsModal";
import { EmptyState } from "@/components/knowledge/EmptyState";
import { ColumnResizeTable } from "@/components/ui/column-resize-table";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Drawer } from "@/components/ui/drawer";
import { Modal } from "@/components/ui/modal";
import { Pagination } from "@/components/ui/pagination";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Select } from "@/components/ui/select";
import { TableSkeleton } from "@/components/ui/table-skeleton";
import { toast } from "@/components/ui/toast";
import { fitColumnWidths, useColumnResize, useColumnViewport } from "@/components/ui/use-column-resize";
import {
  badge,
  badgeActive,
  btnBlue,
  btnGhost,
  cardDesc,
  cardHead,
  cardHover,
  cardSurface,
  cardTitle,
  fieldLabel,
  fileInput,
  input,
  pageSubtitle,
  pageTitle,
  pageWrap,
  meta,
  segmented,
  segmentedActive,
  segmentedIdle,
} from "@/components/knowledge/tokens";
import { tableStickyTd, tableStickyTh } from "@/components/knowledge/tokens";

import { CategoryTree, type CategoryNode } from "./CategoryTree";
import {
  PRODUCT_COLUMNS,
  PRODUCT_COLUMN_DEFINITIONS,
  useProductColumnSettings,
  type ProductColumnKey,
} from "./columns";
import {
  commitProductImport,
  deleteProduct,
  deleteProducts,
  extractProductImportFile,
  loadProductPricing,
  loadProductPrices,
  previewProductImport,
  saveProduct,
  type ProductImportPreview,
  type ProductInput,
  type ProductPricing,
} from "./actions";
import type { MailAccountOption } from "@/lib/mail/types";

const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** 超过该体积才做前端压缩，避免小图反复转码损失画质 */
const IMAGE_COMPRESS_THRESHOLD = 1.5 * 1024 * 1024;
const IMAGE_COMPRESS_MAX_SIDE = 2000;
const IMAGE_UPLOAD_TIMEOUT_MS = 60_000;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

/** 批量导入模板表头，须与 actions.ts 的 IMPORT_COLUMNS 中文列名保持一致 */
const IMPORT_TEMPLATE_HEADER =
  "产品代码,产品名称,规格,产品类别,计价单位,包装方式,包装单位,包装数量,参考售价,币种,产品重量,每箱毛重,体积,海关代码,描述,备注,状态";
const IMPORT_TEMPLATE_SAMPLE =
  "BD200,不锈钢保温杯,500ml,日用品,Piece,纸箱,Carton,24,12.5,USD,0.4,10.5,0.06,7323930000,,,启用";

interface StagedImage {
  key: string;
  mime: string;
  name: string;
  size: number;
}

interface ImageUploadState {
  /** preparing = 本地压缩中，uploading = 真实上传中 */
  status: "idle" | "preparing" | "uploading" | "done" | "error";
  progress: number;
  error: string;
  staging: StagedImage | null;
}

const EMPTY_IMAGE_UPLOAD: ImageUploadState = {
  status: "idle",
  progress: 0,
  error: "",
  staging: null,
};

/**
 * 大图前端压缩：最长边限制到 2000px，输出 WebP（保留透明通道）。
 * 动图（GIF）不压缩，避免破坏动画；压缩失败直接回退原文件。
 */
async function compressImage(file: File): Promise<File> {
  if (file.type === "image/gif" || file.size <= IMAGE_COMPRESS_THRESHOLD) {
    return file;
  }
  try {
    if (typeof createImageBitmap !== "function") {
      return file;
    }
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, IMAGE_COMPRESS_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      return file;
    }
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/webp", 0.86),
    );
    if (!blob || blob.size >= file.size) {
      return file;
    }
    const renamed = file.name.replace(/\.(png|jpe?g)$/i, ".webp");
    return new File([blob], renamed, { type: "image/webp" });
  } catch {
    return file;
  }
}

/**
 * 用 XHR 上传以获得真实进度与超时控制（fetch 无法监听上传进度）。
 * 新增与编辑都先上传到个人暂存目录，返回 staging 信息，保存产品时统一绑定；
 * 这样在点「保存」前上传/取消/替换都不会影响已上线的产品图片。
 */
function uploadProductImage(options: {
  file: File;
  onProgress: (percent: number) => void;
}): {
  promise: Promise<{ ok: true; staging?: StagedImage } | { ok: false; message: string }>;
  abort: () => void;
} {
  const xhr = new XMLHttpRequest();
  const body = new FormData();
  body.append("file", options.file);

  const promise = new Promise<{ ok: true; staging?: StagedImage } | { ok: false; message: string }>(
    (resolve) => {
      xhr.open("POST", "/api/crm/products/image");
      xhr.timeout = IMAGE_UPLOAD_TIMEOUT_MS;
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          // 留 1% 给服务端落库，避免进度条卡在 99% 时被误认为成功
          options.onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)));
        }
      };
      xhr.onload = () => {
        let json: { ok?: boolean; error?: string; staging?: StagedImage } = {};
        try {
          json = JSON.parse(xhr.responseText) as typeof json;
        } catch {
          json = {};
        }
        if (xhr.status >= 200 && xhr.status < 300 && json.ok) {
          resolve({ ok: true, staging: json.staging });
        } else {
          resolve({ ok: false, message: json.error || `上传失败（HTTP ${xhr.status}）` });
        }
      };
      xhr.onerror = () => resolve({ ok: false, message: "网络异常，图片上传失败" });
      xhr.ontimeout = () =>
        resolve({ ok: false, message: "上传超时（60 秒），可压缩图片后重试" });
      xhr.onabort = () => resolve({ ok: false, message: "已取消上传" });
      xhr.send(body);
    },
  );

  return { promise, abort: () => xhr.abort() };
}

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

/** 产品档案下拉项：value 为落库值，label 为展示名 */
export interface ProductDictionaryOption {
  value: string;
  label: string;
  /** 字典编码（如 pd_bd118） */
  code?: string;
  /** 去掉类型别名后的业务编号（如 bd118），产品与产品名称靠它配对 */
  pairKey?: string;
}

/** 产品档案八个字段的字典选项（CRM 设置-自定义选项-产品管理） */
export interface ProductDictionaries {
  product: ProductDictionaryOption[];
  productName: ProductDictionaryOption[];
  productSpec: ProductDictionaryOption[];
  priceUnit: ProductDictionaryOption[];
  packaging: ProductDictionaryOption[];
  packUnit: ProductDictionaryOption[];
  currency: ProductDictionaryOption[];
  hsCode: ProductDictionaryOption[];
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
  unit: "",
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

/** 字典选项超过该数量才启用可搜索下拉，少量选项用普通下拉即可 */
const SEARCHABLE_DICTIONARY_MIN = 10;

const STATUS_OPTIONS = [
  { value: "active", label: "启用" },
  { value: "inactive", label: "停用" },
];

const FILTER_STATUS_OPTIONS = [{ value: "", label: "全部状态" }, ...STATUS_OPTIONS];

const panel = "min-w-0 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5";
const TD = "whitespace-nowrap px-3 py-2.5 text-[12px] text-zinc-700 tabular-nums";
/** 右侧固定操作列：与行悬停同底色，发丝内阴影分隔，层级高于列分隔线 */
const STICKY_CELL = `${tableStickyTd} px-3 py-2`;
/** 勾选列与右侧操作列不参与列设置 */
const CHECKBOX_COL_WIDTH = 40;
const ACTION_COL_WIDTH = 156;

/** 产品列最低宽度：列设置确认与首屏铺满时使用 */
const productMinWidth = (key: string) =>
  PRODUCT_COLUMN_DEFINITIONS.find((item) => item.key === key)?.minWidth ?? 64;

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

function qrUrl(payload: string, size = 240, download = false): string {
  const params = new URLSearchParams({ payload, size: String(size) });
  if (download) params.set("download", "1");
  return `/api/crm/products/qr?${params.toString()}`;
}

/** 产品资料邮件正文：纯文本按产品逐条罗列，避免收件端渲染不可控的 HTML */
function buildProductMailBody(rows: ProductRow[]): string {
  const lines = ["您好，", "", "以下产品资料供参考：", ""];
  rows.forEach((row, index) => {
    lines.push(`${index + 1}. ${row.code} ${row.name}${row.nameCn ? `（${row.nameCn}）` : ""}`);
    if (row.specCn) lines.push(`   规格：${row.specCn}`);
    const packing = [row.packaging, row.packUnit, row.packQty ? `× ${row.packQty}` : ""]
      .filter(Boolean)
      .join(" / ");
    if (packing) lines.push(`   包装：${packing}`);
    if (row.refPrice) lines.push(`   参考价：${row.refPrice} ${row.currency}`);
    if (row.remark) lines.push(`   备注：${row.remark}`);
    lines.push("");
  });
  lines.push("如需正式报价或样品，请回复本邮件。");
  return lines.join("\n");
}

function SelectBox({
  checked,
  label,
  onToggle,
}: {
  checked: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      onClick={onToggle}
      className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors ${
        checked
          ? "border-apple-blue bg-apple-blue text-white"
          : "border-zinc-300 bg-white text-transparent hover:border-zinc-400"
      }`}
    >
      <Check className="h-3 w-3" />
    </button>
  );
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
  mailAccounts,
  dictionaries,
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
  mailAccounts: MailAccountOption[];
  /** 产品档案字段的 CRM 自定义选项 */
  dictionaries: ProductDictionaries;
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
  const [imageUpload, setImageUpload] = useState<ImageUploadState>(EMPTY_IMAGE_UPLOAD);
  const imageAbortRef = useRef<{ abort: () => void } | null>(null);
  const imageCancelRef = useRef(false);
  /** 上传轮次：快速连选/替换时，只有最新一轮的压缩与上传结果可以写入状态 */
  const imageRunRef = useRef(0);
  const stagedRef = useRef<StagedImage | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProductRow | null>(null);
  const [keyword, setKeyword] = useState(filters.q);
  const [view, setView] = useState<"list" | "grid">("list");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [qrTarget, setQrTarget] = useState<{ name: string; payload: string } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importCsv, setImportCsv] = useState("");
  const [importPreview, setImportPreview] = useState<ProductImportPreview | null>(null);
  const [importBusy, setImportBusy] = useState(false);

  const editing = editingId ? products.find((row) => row.id === editingId) ?? null : null;
  const canSendMail = mailAccounts.some((account) => account.canSend);

  /** 产品字段下拉：超过 10 项用可搜索下拉，否则普通下拉；历史值保留为可选项 */
  function renderDictionaryField({
    value,
    onChange,
    options,
    label,
    allowEmpty = false,
  }: {
    value: string;
    onChange: (value: string) => void;
    options: ProductDictionaryOption[];
    label: string;
    allowEmpty?: boolean;
  }) {
    if (options.length > SEARCHABLE_DICTIONARY_MIN) {
      return (
        <SearchableSelect
          className="w-full"
          ariaLabel={label}
          placeholder={`搜索或选择${label}`}
          searchPlaceholder={`搜索${label}`}
          emptyOptionsText={`暂无${label}，请先在 CRM 设置-自定义选项-产品管理 中维护`}
          emptyOptionLabel={allowEmpty ? "不指定" : undefined}
          value={value}
          onValueChange={onChange}
          options={options}
          disabled={!canWrite}
        />
      );
    }
    const history =
      value && !options.some((option) => option.value === value)
        ? [{ value, label: `${value}（历史值）` }]
        : [];
    return (
      <Select
        field
        className="w-full"
        disabled={!canWrite}
        value={value}
        onValueChange={onChange}
        options={[
          ...(allowEmpty ? [{ value: "", label: "不指定" }] : []),
          ...options,
          ...history,
        ]}
      />
    );
  }

  const columnState = useProductColumnSettings();
  const tableViewport = useColumnViewport<HTMLDivElement>();
  const availableWidth = Math.max(
    0,
    tableViewport.width - (canWrite ? CHECKBOX_COL_WIDTH : 0) - ACTION_COL_WIDTH,
  );

  // 首屏与容器变化时按容器宽度铺满可见列，放不下才出现横向滚动条
  useEffect(() => {
    if (!columnState.ready || availableWidth <= 0) {
      return;
    }
    columnState.setSettings((current) => fitColumnWidths(current, availableWidth, productMinWidth));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columnState.ready, availableWidth]);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const shownColumns = columnState.settings
    .filter((item) => item.visible)
    .map((item) => ({
      ...item,
      label: PRODUCT_COLUMNS.find((column) => column.key === item.key)?.label ?? item.key,
    }));
  const tableMinWidth =
    shownColumns.reduce((total, item) => total + item.width, 0) +
    (canWrite ? CHECKBOX_COL_WIDTH : 0) +
    ACTION_COL_WIDTH;
  const startResize = useColumnResize(
    columnState.settings,
    columnState.setSettings,
    columnState.clampWidth,
  );

  useEffect(() => {
    setKeyword(filters.q);
  }, [filters.q]);

  /** 列表刷新（翻页、筛选、删除）后清空勾选，避免批量操作命中不可见行 */
  useEffect(() => {
    setSelected(new Set());
  }, [products]);

  const allSelected = products.length > 0 && products.every((row) => selected.has(row.id));

  function toggleSelect(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  function toggleSelectAll() {
    setSelected((current) => (current.size === products.length ? new Set() : new Set(products.map((row) => row.id))));
  }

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

  function openCreate() {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setPrices([]);
    setPricesReady(true);
    resetImageState();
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
    resetImageState();
    setOpen(true);
  }

  function closeDrawer() {
    if (pending) return;
    setOpen(false);
    setPrices([]);
    resetImageState();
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

  /** 删除暂存图片文件（关闭/取消/替换时清理，避免留下孤儿文件） */
  function discardStagedFile() {
    const staged = stagedRef.current;
    stagedRef.current = null;
    if (!staged) {
      return;
    }
    void fetch(`/api/crm/products/image?stagingKey=${encodeURIComponent(staged.key)}`, {
      method: "DELETE",
    }).catch(() => undefined);
  }

  function abortImageUpload() {
    imageCancelRef.current = true;
    imageAbortRef.current?.abort();
    imageAbortRef.current = null;
  }

  /** 抽屉关闭/切换产品时彻底清空图片相关的本地状态与暂存文件 */
  function resetImageState() {
    imageRunRef.current += 1;
    abortImageUpload();
    discardStagedFile();
    setImageFile(null);
    setImagePreview(null);
    setImageUpload(EMPTY_IMAGE_UPLOAD);
  }

  async function startImageUpload(file: File, runId: number) {
    imageCancelRef.current = false;
    setImageUpload({ status: "uploading", progress: 0, error: "", staging: null });
    const upload = uploadProductImage({
      file,
      onProgress: (percent) => {
        if (imageRunRef.current !== runId) {
          return;
        }
        setImageUpload((current) =>
          current.status === "uploading" ? { ...current, progress: percent } : current,
        );
      },
    });
    imageAbortRef.current = upload;
    const result = await upload.promise;
    if (imageAbortRef.current === upload) {
      imageAbortRef.current = null;
    }
    // 已被新一轮选择/取消取代：丢弃过期结果，避免覆盖新图片的状态
    if (imageRunRef.current !== runId || imageCancelRef.current) {
      return;
    }
    if (!result.ok) {
      setImageUpload({ status: "error", progress: 0, error: result.message, staging: null });
      return;
    }
    stagedRef.current = result.staging ?? null;
    setImageUpload({
      status: "done",
      progress: 100,
      error: "",
      staging: result.staging ?? null,
    });
  }

  /** 选择文件：立即出预览 + 按真实进度上传（大图先压缩） */
  async function handleImageSelect(file: File | null) {
    if (!file) {
      return;
    }
    if (!IMAGE_TYPES.has(file.type)) {
      toast("仅支持 PNG / JPG / WEBP / GIF 图片", "error");
      return;
    }
    abortImageUpload();
    discardStagedFile();
    // 新一轮选择：先清掉取消标记，否则下面的取消检查会把本次选择误判为已取消
    imageCancelRef.current = false;
    const runId = (imageRunRef.current += 1);
    setImageUpload({ status: "preparing", progress: 0, error: "", staging: null });
    setImagePreview(URL.createObjectURL(file));
    setImageFile(file);

    const prepared = await compressImage(file);
    if (imageRunRef.current !== runId || imageCancelRef.current) {
      // 压缩期间用户取消或换了文件：本次结果不再生效
      return;
    }
    if (prepared.size > IMAGE_MAX_BYTES) {
      setImageFile(null);
      setImageUpload({
        status: "error",
        progress: 0,
        error: `压缩后仍约 ${(prepared.size / 1024 / 1024).toFixed(1)} MB，超过 5 MB 上限`,
        staging: null,
      });
      return;
    }
    setImageFile(prepared);
    await startImageUpload(prepared, runId);
  }

  function cancelImageUpload() {
    imageRunRef.current += 1;
    imageCancelRef.current = true;
    imageAbortRef.current?.abort();
    imageAbortRef.current = null;
    setImageUpload({ status: "error", progress: 0, error: "已取消上传", staging: null });
  }

  function selectCategory(id: string) {
    router.push(buildHref(filters, id));
  }

  function submit() {
    if (imageUpload.status === "preparing") {
      toast("图片正在压缩处理中，请稍候再保存", "error");
      return;
    }
    if (imageUpload.status === "uploading") {
      toast("图片正在上传，请等待上传完成后再保存", "error");
      return;
    }
    if (imageFile && imageUpload.status !== "done") {
      toast("图片上传未完成，请重试或移除图片后再保存", "error");
      return;
    }
    startTransition(async () => {
      const payload: ProductInput = {
        ...form,
        id: editingId ?? undefined,
        ...(pricesReady ? { prices: prices.map(({ key, ...row }) => row) } : {}),
        ...(imageUpload.staging ? { image: imageUpload.staging } : {}),
      };
      const result = await saveProduct(payload);
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      toast(imageUpload.staging ? `${result.message}，图片已更新` : result.message);
      setOpen(false);
      setPrices([]);
      // 暂存图片已绑定到产品，清掉本地引用但不再删除文件
      stagedRef.current = null;
      abortImageUpload();
      setImageFile(null);
      setImagePreview(null);
      setImageUpload(EMPTY_IMAGE_UPLOAD);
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

  function confirmBatchDelete() {
    if (selected.size === 0) return;
    startTransition(async () => {
      const result = await deleteProducts(Array.from(selected));
      toast(result.message, result.ok ? "success" : "error");
      setBatchDeleteOpen(false);
      setSelected(new Set());
      router.refresh();
    });
  }

  async function handleImportFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    // 允许重复选择同一个文件
    event.target.value = "";

    const isXlsx = /\.xlsx$/i.test(file.name);
    if (!isXlsx && !/\.csv$/i.test(file.name)) {
      toast("仅支持 .csv 或 .xlsx 文件", "error");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast(`${isXlsx ? "XLSX" : "CSV"} 文件不能超过 5 MB`, "error");
      return;
    }

    setImportPreview(null);
    if (isXlsx) {
      // XLSX 交给服务端解析成 CSV 文本，复用既有预览与确认链路
      setImportBusy(true);
      try {
        const body = new FormData();
        body.append("file", file);
        const result = await extractProductImportFile(body);
        if (!result.ok) {
          toast(result.message, "error");
          return;
        }
        setImportCsv(result.csv);
        toast(`已读取 ${result.fileName}，请预览校验`);
      } finally {
        setImportBusy(false);
      }
      return;
    }
    setImportCsv(await file.text());
  }

  /** 下载仅含表头的 CSV 模板，避免示例行被误导入；完整示例仍保留在粘贴区占位提示中 */
  function downloadImportTemplate() {
    const blob = new Blob(["\ufeff", `${IMPORT_TEMPLATE_HEADER}\r\n`], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "产品导入模板.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function handlePreviewImport() {
    if (!importCsv.trim()) return;
    setImportBusy(true);
    startTransition(async () => {
      const result = await previewProductImport({ csv: importCsv });
      setImportBusy(false);
      if (!result.ok) {
        setImportPreview(null);
        toast(result.message, "error");
        return;
      }
      setImportPreview(result.preview);
      toast(`校验完成：可导入 ${result.preview.summary.ok} 行`);
    });
  }

  function handleCommitImport() {
    if (!importCsv.trim()) return;
    setImportBusy(true);
    startTransition(async () => {
      const result = await commitProductImport({ csv: importCsv });
      setImportBusy(false);
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      toast(result.message);
      setImportOpen(false);
      setImportCsv("");
      setImportPreview(null);
      router.refresh();
    });
  }

  function copySelected() {
    const source = products.find((row) => selected.has(row.id));
    if (!source) return;
    setEditingId(null);
    setForm({
      code: `${source.code}-C`.slice(0, 40),
      name: source.name,
      nameCn: source.nameCn,
      specCn: source.specCn,
      categoryId: source.categoryId,
      unit: source.unit || "Piece",
      packaging: source.packaging,
      packUnit: source.packUnit,
      packQty: source.packQty,
      refPrice: source.refPrice,
      currency: source.currency || "USD",
      weight: source.weight,
      cartonGross: source.cartonGross,
      volume: source.volume,
      hsCode: source.hsCode,
      description: source.description,
      qrPayload: source.qrPayload,
      remark: source.remark,
      status: source.status,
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
    // 复制时沿用原产品的多价格表；敏感价格与图片不复制，由用户按权限重填
    startTransition(async () => {
      try {
        const rows = await loadProductPrices(source.id);
        setPrices(
          rows.map((row) => ({
            key: `price-${row.id}`,
            currency: row.currency,
            price: row.price,
            minQty: row.minQty,
            validFrom: row.validFrom,
            validTo: row.validTo,
          })),
        );
        setPricesReady(true);
      } catch {
        // 读取失败保持 pricesReady=false，本次保存不提交价格表
      }
    });
  }

  function sendSelectedMail() {
    const rows = products.filter((row) => selected.has(row.id));
    if (rows.length === 0) return;
    // 写邮件统一在新标签页打开，关联客户由写邮件页自动匹配
    const params = new URLSearchParams({
      subject: `产品资料：${rows.length} 个产品`,
      body: buildProductMailBody(rows),
    });
    window.open(`/crm/mail/compose?${params.toString()}`, "_blank", "noopener,noreferrer");
  }

  function discardSelectedImage() {
    abortImageUpload();
    discardStagedFile();
    setImageFile(null);
    setImagePreview(null);
    setImageUpload(EMPTY_IMAGE_UPLOAD);
  }

  function removeStoredImage() {
    if (!editingId) {
      discardSelectedImage();
      return;
    }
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
      discardSelectedImage();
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

  function renderCell(row: ProductRow, key: ProductColumnKey): ReactNode {
    switch (key) {
      case "code":
        return <span className="block truncate tabular-nums">{row.code}</span>;
      case "name":
        return (
          <span className="block truncate font-medium text-zinc-900" title={row.name}>
            {row.name}
          </span>
        );
      case "nameCn":
        return (
          <span className="block truncate" title={row.nameCn}>
            {row.nameCn || "—"}
          </span>
        );
      case "category":
        return <span className="block truncate">{row.categoryName || "—"}</span>;
      case "weight":
        return <span className="block truncate tabular-nums">{formatNumber(row.weight)}</span>;
      case "unit":
        return <span className="block truncate">{row.unit || "—"}</span>;
      case "refPrice":
        return (
          <span className="block truncate tabular-nums">
            {row.refPrice ? `${formatNumber(row.refPrice)} ${row.currency}` : "—"}
          </span>
        );
      case "cartonGross":
        return <span className="block truncate tabular-nums">{formatNumber(row.cartonGross)}</span>;
      case "packQty":
        return <span className="block truncate tabular-nums">{formatNumber(row.packQty)}</span>;
      case "volume":
        return <span className="block truncate tabular-nums">{formatNumber(row.volume)}</span>;
      case "image":
        return row.hasImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={`/api/crm/products/image/${row.id}?v=${encodeURIComponent(row.imageVersion)}`}
            alt={row.name}
            className="h-9 w-9 rounded-lg object-cover ring-1 ring-black/[0.06]"
          />
        ) : (
          <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-apple-canvas text-zinc-400">
            <ImageIcon className="h-4 w-4" />
          </span>
        );
      case "remark":
        return (
          <span className="block truncate" title={row.remark}>
            {row.remark || "—"}
          </span>
        );
      case "qr":
        return row.qrPayload ? (
          <button
            type="button"
            onClick={() => setQrTarget({ name: row.name, payload: row.qrPayload })}
            className="inline-flex h-9 w-9 items-center justify-center overflow-hidden rounded-lg bg-white ring-1 ring-black/[0.06] transition-shadow hover:ring-apple-blue/30"
            title={`查看二维码：${row.qrPayload}`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qrUrl(row.qrPayload, 120)} alt={`${row.name} 二维码`} className="h-8 w-8" />
          </button>
        ) : (
          <span className="text-[11px] text-zinc-400">—</span>
        );
      case "status":
        return (
          <span className={badge(row.status === "active" ? "ok" : "muted")}>
            {row.status === "active" ? "启用" : "停用"}
          </span>
        );
      default:
        return null;
    }
  }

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
            <button type="button" className={btnGhost} onClick={() => setImportOpen(true)}>
              <Upload className="h-4 w-4" />
              批量上传
            </button>
          ) : null}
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
                className="ui-control ui-search w-full pr-3"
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
            <span className="ml-auto text-[11px] tabular-nums text-zinc-500">共 {total} 条</span>
          </form>

          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className={segmented} role="group" aria-label="视图切换">
              <button
                type="button"
                aria-pressed={view === "list"}
                className={view === "list" ? segmentedActive : segmentedIdle}
                onClick={() => setView("list")}
              >
                <List className="mr-1 inline h-3.5 w-3.5 align-[-2px]" />
                列表
              </button>
              <button
                type="button"
                aria-pressed={view === "grid"}
                className={view === "grid" ? segmentedActive : segmentedIdle}
                onClick={() => setView("grid")}
              >
                <LayoutGrid className="mr-1 inline h-3.5 w-3.5 align-[-2px]" />
                缩略图
              </button>
            </div>
            <button type="button" className={btnGhost} onClick={() => setColumnsOpen(true)}>
              <SlidersHorizontal className="h-3.5 w-3.5" />
              列显示设置
            </button>
            {canWrite && selected.size > 0 ? (
              <div className="ml-auto flex flex-wrap items-center gap-2 animate-[fade-in_0.18s_ease] motion-reduce:animate-none">
                <span className={badgeActive}>已选 {selected.size}</span>
                <button
                  type="button"
                  className={btnGhost}
                  disabled={pending}
                  onClick={() => setSelected(new Set())}
                >
                  清除
                </button>
                <button
                  type="button"
                  className={btnGhost}
                  disabled={selected.size !== 1 || pending}
                  onClick={copySelected}
                  title="复制选中的一个产品"
                >
                  <Copy className="h-3.5 w-3.5" />
                  复制
                </button>
                {canSendMail ? (
                  <button
                    type="button"
                    className={btnGhost}
                    disabled={pending}
                    onClick={sendSelectedMail}
                    title="把选中产品资料带入写邮件"
                  >
                    <Mail className="h-3.5 w-3.5" />
                    邮件发送
                  </button>
                ) : null}
                <button
                  type="button"
                  className="inline-flex h-8 items-center gap-1 rounded-xl bg-rose-50 px-3 text-[12px] font-medium text-rose-600 transition-colors hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-40"
                  disabled={pending}
                  onClick={() => setBatchDeleteOpen(true)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  批量删除
                </button>
              </div>
            ) : null}
          </div>

          {products.length === 0 && view === "grid" ? (
            <EmptyState>当前条件下没有产品，换个类别或关键字试试。</EmptyState>
          ) : view === "grid" ? (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {products.map((row) => (
                <article
                  key={row.id}
                  className={`group flex min-w-0 flex-col overflow-hidden ${cardSurface} ${cardHover} ${
                    selected.has(row.id) ? "ring-2 ring-apple-blue/20" : ""
                  }`}
                >
                  <div className="relative">
                    {row.hasImage ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={`/api/crm/products/image/${row.id}?v=${encodeURIComponent(row.imageVersion)}`}
                        alt={row.name}
                        className="h-40 w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-40 w-full items-center justify-center bg-apple-canvas text-zinc-300">
                        <ImageIcon className="h-8 w-8" />
                      </div>
                    )}
                    {canWrite ? (
                      <span className="absolute left-2 top-2 rounded-lg bg-white/90 p-1 ring-1 ring-black/[0.06]">
                        <SelectBox
                          checked={selected.has(row.id)}
                          label={`选择 ${row.name}`}
                          onToggle={() => toggleSelect(row.id)}
                        />
                      </span>
                    ) : null}
                    {row.qrPayload ? (
                      <button
                        type="button"
                        onClick={() => setQrTarget({ name: row.name, payload: row.qrPayload })}
                        className="absolute right-2 top-2 inline-flex h-8 w-8 items-center justify-center rounded-lg bg-white/90 text-zinc-600 ring-1 ring-black/[0.06] transition-colors hover:text-apple-blue"
                        title="查看二维码"
                      >
                        <QrCode className="h-4 w-4" />
                      </button>
                    ) : null}
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-[11px] tabular-nums text-zinc-500">{row.code}</p>
                        <h3 className="truncate text-[13px] font-semibold text-zinc-900" title={row.name}>
                          {row.name}
                        </h3>
                      </div>
                      <span className={badge(row.status === "active" ? "ok" : "muted")}>
                        {row.status === "active" ? "启用" : "停用"}
                      </span>
                    </div>
                    <p className="mt-1.5 truncate text-[11px] text-zinc-500">
                      {row.categoryName || "未分类"}
                      {row.specCn ? ` · ${row.specCn}` : ""}
                    </p>
                    <div className="mt-auto flex items-center justify-between gap-2 pt-3">
                      <span className="text-[12px] tabular-nums text-zinc-700">
                        {row.refPrice ? `${formatNumber(row.refPrice)} ${row.currency}` : "—"}
                      </span>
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
                    </div>
                  </div>
                </article>
              ))}
            </div>
          ) : !columnState.ready ? (
            <TableSkeleton rows={8} columns={6} barWidths="full" rowClassName="py-3.5" />
          ) : (
            <ColumnResizeTable
              columns={shownColumns}
              rows={products}
              rowKey={(row) => row.id}
              renderCell={(row, column) => renderCell(row, column.key)}
              onResize={startResize}
              viewportRef={tableViewport.ref}
              minWidth={tableMinWidth}
              cellClassName={TD}
              empty={<EmptyState>当前条件下没有产品，换个类别或关键字试试。</EmptyState>}
              leading={{
                width: canWrite ? CHECKBOX_COL_WIDTH : undefined,
                headClassName: "w-10",
                cellClassName: "px-3 py-2",
                head: canWrite ? (
                  <SelectBox checked={allSelected} label="全选当前页" onToggle={toggleSelectAll} />
                ) : null,
                render: (row) =>
                  canWrite ? (
                    <SelectBox
                      checked={selected.has(row.id)}
                      label={`选择 ${row.name}`}
                      onToggle={() => toggleSelect(row.id)}
                    />
                  ) : null,
              }}
              action={{
                width: ACTION_COL_WIDTH,
                headClassName: tableStickyTh,
                cellClassName: STICKY_CELL,
                render: (row) => (
                  <div className="flex items-center justify-end gap-1">
                    {row.qrPayload ? (
                      <button
                        type="button"
                        onClick={() => setQrTarget({ name: row.name, payload: row.qrPayload })}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-apple-canvas text-zinc-600 transition-colors hover:bg-apple-hover-tint"
                        title="二维码"
                      >
                        <QrCode className="h-3 w-3" />
                      </button>
                    ) : null}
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
                ),
              }}
            />
          )}

          {totalPages > 1 ? (
            <Pagination
              variant="compact"
              page={page}
              pageCount={totalPages}
              className="mt-3"
              prevHref={buildHref(filters, filters.category, Math.max(1, page - 1))}
              nextHref={buildHref(filters, filters.category, Math.min(totalPages, page + 1))}
            />
          ) : null}
        </div>
      </div>

      {open ? (
        <Drawer
          title={editingId ? `编辑产品：${editing?.name ?? ""}` : "新增产品"}
          description={canWrite ? "代码在租户内唯一；敏感价格按权限单独保存。" : "当前为只读视图。"}
          onClose={closeDrawer}
          pending={pending}
          size="lg"
          zClassName="z-drawer"
          animated
          footer={
            <>
              <button type="button" className={btnGhost} onClick={closeDrawer} disabled={pending}>
                取消
              </button>
              {canWrite ? (
                <button type="button" className={btnBlue} onClick={submit} disabled={pending}>
                  {pending ? "保存中…" : "保存"}
                </button>
              ) : null}
            </>
          }
        >
              <div className="grid gap-3.5 sm:grid-cols-2">
                <label className="block">
                  <span className={fieldLabel}>产品代码 *</span>
                  {renderDictionaryField({
                    value: form.code,
                    onChange: (value) => {
                      // 产品与产品名称按同一业务编号配对：选中产品后自动带出对应名称
                      const pairKey = dictionaries.product.find(
                        (option) => option.value === value,
                      )?.pairKey;
                      const matchedName = pairKey
                        ? dictionaries.productName.find((option) => option.pairKey === pairKey)
                        : undefined;
                      setForm((current) => ({
                        ...current,
                        code: value,
                        ...(matchedName ? { name: matchedName.value } : {}),
                      }));
                    },
                    options: dictionaries.product,
                    label: "产品",
                  })}
                  <span className="mt-1 block text-[11px] leading-4 text-zinc-400">
                    选择后自动带出同编号的产品名称；新增选项时两者编码后缀一致即可关联
                  </span>
                </label>
                <label className="block">
                  <span className={fieldLabel}>产品名称 *</span>
                  {renderDictionaryField({
                    value: form.name,
                    onChange: (value) => patch("name", value),
                    options: dictionaries.productName,
                    label: "产品名称",
                  })}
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
                  <span className={fieldLabel}>规格</span>
                  {renderDictionaryField({
                    value: form.specCn,
                    onChange: (value) => patch("specCn", value),
                    options: dictionaries.productSpec,
                    label: "规格",
                    allowEmpty: true,
                  })}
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
                  {renderDictionaryField({
                    value: form.unit,
                    onChange: (value) => patch("unit", value),
                    options: dictionaries.priceUnit,
                    label: "计价单位",
                    allowEmpty: true,
                  })}
                </label>
                <label className="block">
                  <span className={fieldLabel}>包装方式</span>
                  {renderDictionaryField({
                    value: form.packaging,
                    onChange: (value) => patch("packaging", value),
                    options: dictionaries.packaging,
                    label: "包装方式",
                    allowEmpty: true,
                  })}
                </label>
                <label className="block">
                  <span className={fieldLabel}>包装单位</span>
                  {renderDictionaryField({
                    value: form.packUnit,
                    onChange: (value) => patch("packUnit", value),
                    options: dictionaries.packUnit,
                    label: "包装单位",
                    allowEmpty: true,
                  })}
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
                  {renderDictionaryField({
                    value: form.currency,
                    onChange: (value) => patch("currency", value),
                    options: dictionaries.currency,
                    label: "币种",
                  })}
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
                  {renderDictionaryField({
                    value: form.hsCode,
                    onChange: (value) => patch("hsCode", value),
                    options: dictionaries.hsCode,
                    label: "海关代码",
                    allowEmpty: true,
                  })}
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
              {form.qrPayload ? (
                <div className="mt-3 flex items-center gap-3 rounded-2xl bg-apple-canvas p-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={qrUrl(form.qrPayload, 120)}
                    alt="二维码预览"
                    className="h-24 w-24 shrink-0 rounded-xl bg-white ring-1 ring-black/[0.06]"
                  />
                  <div className="min-w-0 text-[11px] text-zinc-500">
                    <p className="font-medium text-zinc-700">扫码预览</p>
                    <p className="mt-0.5 break-all">{form.qrPayload}</p>
                  </div>
                </div>
              ) : null}

              {canPrice || canFloor ? (
                <div className="mt-5 rounded-2xl bg-apple-canvas p-3.5">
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
                  <p className="rounded-xl bg-apple-canvas px-3 py-2 text-[11px] text-zinc-500">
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
                <div className="flex items-start gap-3">
                  <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-xl bg-apple-canvas ring-1 ring-black/[0.06]">
                    {imagePreview ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={imagePreview} alt="待上传预览" className="h-full w-full object-cover" />
                    ) : imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={imageUrl} alt={form.name} className="h-full w-full object-cover" />
                    ) : (
                      <span className="flex h-full w-full items-center justify-center text-zinc-400">
                        <ImageIcon className="h-6 w-6" />
                      </span>
                    )}
                    {imageUpload.status === "uploading" || imageUpload.status === "preparing" ? (
                      <span className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-zinc-900/60 px-2 text-white">
                        <span className="text-[12px] font-semibold tabular-nums">
                          {imageUpload.status === "uploading" ? `${imageUpload.progress}%` : "压缩中"}
                        </span>
                        <span className="h-1 w-16 overflow-hidden rounded-full bg-white/30">
                          <span
                            className={`block h-full rounded-full bg-white transition-[width] duration-200 ${
                              imageUpload.status === "preparing" ? "w-1/2 animate-pulse" : ""
                            }`}
                            style={
                              imageUpload.status === "uploading"
                                ? { width: `${Math.max(4, imageUpload.progress)}%` }
                                : undefined
                            }
                          />
                        </span>
                      </span>
                    ) : null}
                    {imageUpload.status === "error" ? (
                      <span className="absolute inset-0 flex items-center justify-center bg-rose-600/85 px-1 text-center text-[10.5px] font-medium leading-tight text-white">
                        上传失败
                      </span>
                    ) : null}
                    {imageUpload.status === "done" ? (
                      <span className="absolute right-1 top-1 rounded-full bg-emerald-500 px-1.5 py-0.5 text-[9px] font-medium text-white">
                        已上传
                      </span>
                    ) : null}
                  </div>
                  <div className="min-w-0 flex-1">
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      disabled={!canWrite || pending}
                      className="block w-full text-[12px] text-zinc-600 file:mr-2 file:rounded-lg file:border-0 file:bg-apple-canvas file:px-3 file:py-1.5 file:text-[11px] file:font-medium file:text-zinc-700 hover:file:bg-apple-hover-tint"
                      onChange={(event) => {
                        const file = event.target.files?.[0] ?? null;
                        event.target.value = "";
                        void handleImageSelect(file);
                      }}
                    />
                    {imageUpload.status === "preparing" ? (
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-zinc-600">
                        <span>正在压缩图片…</span>
                        <button
                          type="button"
                          onClick={cancelImageUpload}
                          className="text-rose-600 hover:underline"
                        >
                          取消上传
                        </button>
                      </div>
                    ) : imageUpload.status === "uploading" ? (
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-zinc-600">
                        <span className="tabular-nums">上传中 {imageUpload.progress}%</span>
                        <button
                          type="button"
                          onClick={cancelImageUpload}
                          className="text-rose-600 hover:underline"
                        >
                          取消上传
                        </button>
                        <span className="text-zinc-400">或重新选择文件替换</span>
                      </div>
                    ) : imageUpload.status === "error" ? (
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-rose-600">
                        <span className="min-w-0 break-words">
                          {imageUpload.error || "上传失败，请重试"}
                        </span>
                        {imageFile ? (
                          <button
                            type="button"
                            onClick={() => void handleImageSelect(imageFile)}
                            className="inline-flex items-center gap-1 text-apple-blue hover:underline"
                          >
                            <RefreshCw className="h-3 w-3" />
                            重试
                          </button>
                        ) : null}
                      </div>
                    ) : imageUpload.status === "done" ? (
                      <p className="mt-1 text-[11px] text-emerald-600">图片已上传，保存后绑定到产品。</p>
                    ) : (
                      <p className="mt-1 text-[11px] text-zinc-500">
                        PNG / JPG / WEBP / GIF，单张不超过 5 MB；超过 1.5 MB 自动压缩后再上传。
                      </p>
                    )}
                    {imageFile || (editingId && imageUrl) ? (
                      <div className="mt-1 flex flex-wrap items-center gap-3">
                        {imageFile ? (
                          <button
                            type="button"
                            onClick={discardSelectedImage}
                            className="text-[11px] text-zinc-500 hover:text-rose-600 hover:underline"
                          >
                            移除所选图片
                          </button>
                        ) : null}
                        {editingId && imageUrl && canWrite ? (
                          <button
                            type="button"
                            onClick={removeStoredImage}
                            className="text-[11px] text-rose-600 hover:underline"
                          >
                            删除现有图片
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
        </Drawer>
      ) : null}

      <ColumnSettingsModal
        open={columnsOpen}
        columns={columnState.settings}
        definitions={PRODUCT_COLUMN_DEFINITIONS}
        onClose={() => setColumnsOpen(false)}
        onConfirm={(next) => {
          columnState.setSettings(fitColumnWidths(next, availableWidth, productMinWidth));
          setColumnsOpen(false);
        }}
      />

      <Modal
        open={Boolean(qrTarget)}
        title={qrTarget ? `产品二维码：${qrTarget.name}` : "产品二维码"}
        description="扫码内容与「二维码内容」字段一致"
        wide={false}
        onClose={() => setQrTarget(null)}
        footer={
          <>
            <button
              type="button"
              className={btnGhost}
              onClick={() => {
                if (qrTarget) copyQr(qrTarget.payload);
              }}
            >
              <Copy className="h-3.5 w-3.5" />
              复制内容
            </button>
            <a
              href={qrTarget ? qrUrl(qrTarget.payload, 480, true) : "#"}
              className={btnBlue}
              download
            >
              <Download className="h-3.5 w-3.5" />
              下载 SVG
            </a>
          </>
        }
      >
        {qrTarget ? (
          <div className="flex flex-col items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={qrUrl(qrTarget.payload, 260)}
              alt={`${qrTarget.name} 二维码`}
              className="h-[260px] w-[260px] rounded-2xl bg-white ring-1 ring-black/[0.06]"
            />
            <p className="max-w-full break-all rounded-xl bg-apple-canvas px-3 py-2 text-[11px] text-zinc-600">
              {qrTarget.payload}
            </p>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={importOpen && canWrite}
        title="批量导入产品"
        description="CSV 预览后确认写入 · 单次最多 500 行"
        pending={importBusy}
        onClose={() => {
          if (!importBusy) {
            setImportOpen(false);
          }
        }}
        footer={
          <>
            <button
              type="button"
              className={btnGhost}
              onClick={() => setImportOpen(false)}
              disabled={importBusy}
            >
              关闭
            </button>
            <button
              type="button"
              className={btnGhost}
              onClick={handlePreviewImport}
              disabled={importBusy || !importCsv.trim()}
            >
              {importBusy ? "校验中…" : "预览校验"}
            </button>
            {importPreview && importPreview.summary.ok > 0 && importCsv.trim() ? (
              <button type="button" className={btnBlue} onClick={handleCommitImport} disabled={importBusy}>
                {importBusy ? "导入中…" : `确认导入 ${importPreview.summary.ok} 条`}
              </button>
            ) : null}
          </>
        }
      >
        <p className={`${cardDesc} mb-3`}>
          支持选择 CSV / XLSX 文件或直接粘贴。必填列：产品代码、产品名称；可选列：规格、产品类别、计价单位、包装方式、包装单位、包装数量、参考售价、币种、产品重量、每箱毛重、体积、海关代码、描述、备注、状态。产品类别按类别编码或名称匹配，已是库内编码的行会被标记为重复跳过。下载的 CSV 模板可用 Excel 填写后另存为 XLSX 再上传。
        </p>
        <div className="space-y-3">
          <div>
            <div className="flex items-baseline justify-between gap-2">
              <span className={`${fieldLabel} mb-0`}>选择 CSV / XLSX 文件</span>
              <button
                type="button"
                className="inline-flex items-center gap-1 text-[11px] text-apple-blue hover:underline"
                onClick={downloadImportTemplate}
              >
                <Download className="h-3.5 w-3.5" />
                下载 CSV 模板
              </button>
            </div>
            <label className="mt-1.5 block">
              <input
                type="file"
                accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className={fileInput}
                onChange={handleImportFile}
              />
            </label>
          </div>
          <label className="block">
            <span className={fieldLabel}>或直接粘贴 CSV</span>
            <textarea
              className={`${input} !min-h-[168px] font-mono text-[12px]`}
              value={importCsv}
              onChange={(event) => {
                setImportCsv(event.target.value);
                setImportPreview(null);
              }}
              placeholder={`${IMPORT_TEMPLATE_HEADER}\n${IMPORT_TEMPLATE_SAMPLE}`}
            />
          </label>
        </div>

        {importPreview ? (
          <div className="mt-4">
            <div className={cardHead}>
              <h3 className="text-[13px] font-semibold text-zinc-900">逐行回执</h3>
              <span className={meta}>
                共 {importPreview.summary.total} 行 · 可导入 {importPreview.summary.ok} · 重复跳过{" "}
                {importPreview.summary.conflict} · 异常 {importPreview.summary.error}
              </span>
            </div>
            <ul className="mt-2 max-h-72 divide-y divide-black/[0.04] overflow-auto">
              {importPreview.rows.map((row) => (
                <li
                  key={`${row.line}-${row.code}`}
                  className={`flex items-start gap-3 py-2 text-[12px] ${
                    row.status === "conflict" ? "bg-amber-50/40" : ""
                  }`}
                >
                  <span className="w-10 shrink-0 tabular-nums text-zinc-400">#{row.line}</span>
                  <span className="min-w-0 flex-1 truncate text-zinc-700">
                    {row.code || "（空代码）"}
                    {row.name ? ` · ${row.name}` : ""}
                  </span>
                  {row.status === "conflict" ? (
                    <span className="shrink-0 text-amber-600">重复跳过 · 产品代码已存在</span>
                  ) : row.status === "ok" ? (
                    <span className="shrink-0 text-emerald-600">可导入</span>
                  ) : (
                    <span className="max-w-[48%] shrink-0 text-right text-rose-600">
                      {row.errors.join("；")}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Modal>

      <ConfirmDialog
        open={batchDeleteOpen}
        title="批量删除产品"
        description={
          selected.size > 0
            ? `确认删除已选中的 ${selected.size} 个产品？被客户商品信息引用的产品会自动跳过。`
            : undefined
        }
        confirmLabel="删除"
        danger
        pending={pending}
        onConfirm={confirmBatchDelete}
        onCancel={() => setBatchDeleteOpen(false)}
      />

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
