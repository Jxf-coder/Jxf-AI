"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";

import { useCallback, useEffect, useRef, useState, useTransition, type ChangeEvent } from "react";

import { ChevronDown, Download, SlidersHorizontal } from "lucide-react";

import { Modal } from "@/components/ui/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Pagination } from "@/components/ui/pagination";
import { Select } from "@/components/ui/select";
import { Table, TableBody, TableHeader } from "@/components/ui/table";
import { TableSkeleton } from "@/components/ui/table-skeleton";
import { toast } from "@/components/ui/toast";
import { CountrySelect } from "@/components/crm/CountrySelect";
import { ProductInterestPicker } from "@/components/crm/ProductInterestPicker";
import { SocialLinksEditor } from "@/components/crm/SocialLinksEditor";
import { useColumnResize, useColumnViewport, fitColumnWidths } from "@/components/ui/use-column-resize";

import { ColumnSettingsModal, type ColumnSettingItem } from "../accounts/ColumnSettingsModal";

import {
  actions,
  badge,
  btnBlue,
  btnGhost,
  cardDesc,
  cardHead,
  fieldLabel,
  fileInput,
  formGrid,
  gradeBadge,
  headerRow,
  input,
  inputInvalid,
  meta,
  pageSubtitle,
  pageTitle,
  pageWrap,
  tableRow,
  tableStickyCell,
} from "@/components/knowledge/tokens";
import { EmptyState } from "@/components/knowledge/EmptyState";

import type { CrmDictionaryFieldOptions } from "@/lib/crm/dictionary";
import { extractEnglishName } from "@/lib/crm/outward-format";
import { normalizeSocialLinks } from "@/lib/crm/social-links";

import {
  checkAccountDedup,
  commitAccountImport,
  createAccount,
  extractAccountImportFile,
  previewAccountImport,
  type ImportPreview,
} from "../accounts/actions";
import type { DedupField, DedupWarning } from "@/lib/crm/dedup";

/** 批量导入模板表头，须与 accounts/actions.ts 的 IMPORT_COLUMNS 中文列名保持一致 */
const ACCOUNT_IMPORT_TEMPLATE_HEADER =
  "客户名称,公司名称,国家,区域,客户来源,客户等级,客户类型,邮箱,网址,备注";

export interface ArchiveRow {
  id: string;
  code: string;
  name: string;
  companyName: string;
  region: string;
  country: string;
  grade: string;
  source: string;
  contactStatus: string;
  ownerName: string;
  createdAt: string;
}

export interface ArchiveFilters {
  q: string;
  country: string;
  continent: string;
  customerType: string;
  grade: string;
  source: string;
  product: string;
  industry: string;
  owner: string;
}

export interface CountryNode {
  code: string;
  label: string;
  count: number;
}

export interface ContinentGroup {
  key: string;
  label: string;
  count: number;
  countries: CountryNode[];
}

const CONTACT_STATUS: Record<string, { label: string; tone: "ok" | "warn" | "error" | "blue" | "muted" }> = {
  untouched: { label: "未触达", tone: "muted" },
  mailed: { label: "已发邮件", tone: "blue" },
  wechat: { label: "已加微信", tone: "blue" },
  replied: { label: "有回复", tone: "ok" },
  no_reply: { label: "无二次回复", tone: "warn" },
  unreachable: { label: "无法联系", tone: "error" },
};

/** 档案管理自己的列定义；与客户查询、公共池的列配置互不影响 */
type ArchiveColumnKey =
  | "name"
  | "code"
  | "region"
  | "grade"
  | "source"
  | "status"
  | "owner"
  | "createdAt"
  | "action";

const ARCHIVE_ACTION_COLUMN_KEY: ArchiveColumnKey = "action";
/** 所有列（含操作列）统一的默认最低宽度 */
const COLUMN_MIN_WIDTH = 64;

const ARCHIVE_COLUMNS: {
  key: ArchiveColumnKey;
  label: string;
  width: number;
  minWidth: number;
  maxWidth: number;
  required?: boolean;
}[] = [
  { key: "name", label: "客户名称", width: 220, minWidth: COLUMN_MIN_WIDTH, maxWidth: 420, required: true },
  { key: "code", label: "客户编号", width: 110, minWidth: COLUMN_MIN_WIDTH, maxWidth: 240 },
  { key: "region", label: "国家 / 地区", width: 120, minWidth: COLUMN_MIN_WIDTH, maxWidth: 260 },
  { key: "grade", label: "等级", width: 76, minWidth: COLUMN_MIN_WIDTH, maxWidth: 160 },
  { key: "source", label: "来源", width: 100, minWidth: COLUMN_MIN_WIDTH, maxWidth: 240 },
  { key: "status", label: "跟进状态", width: 110, minWidth: COLUMN_MIN_WIDTH, maxWidth: 240 },
  { key: "owner", label: "跟进人", width: 90, minWidth: COLUMN_MIN_WIDTH, maxWidth: 220 },
  { key: "createdAt", label: "建档时间", width: 110, minWidth: COLUMN_MIN_WIDTH, maxWidth: 220 },
  {
    key: "action",
    label: "操作",
    width: 110,
    minWidth: COLUMN_MIN_WIDTH,
    maxWidth: 320,
    required: true,
  },
];

const ARCHIVE_COLUMN_DEFINITIONS = ARCHIVE_COLUMNS.map((column) => ({
  key: column.key,
  label: column.label,
  minWidth: column.minWidth,
  maxWidth: column.maxWidth,
  required: column.required,
}));

const ARCHIVE_COLUMN_BY_KEY = new Map(ARCHIVE_COLUMNS.map((column) => [column.key, column]));

/** 档案管理专属存储键：不与 crm_accounts_columns_config / crm_pool_columns_config 冲突 */
const COLUMNS_STORAGE_KEY = "crm_archives_columns_config";

function defaultSettings(): ColumnSettingItem<ArchiveColumnKey>[] {
  return ARCHIVE_COLUMNS.map((column) => ({
    key: column.key,
    visible: true,
    width: column.width,
  }));
}

/** 旧配置兼容：缺宽度字段或非数字时回落默认值，只保底最低宽度 */
function clampWidth(key: ArchiveColumnKey, width: number): number {
  const column = ARCHIVE_COLUMN_BY_KEY.get(key);
  if (!column) {
    return width;
  }
  const numeric = typeof width === "number" ? width : Number(width);
  const value = Number.isFinite(numeric) ? numeric : column.width;
  return Math.max(column.minWidth, Math.min(4000, Math.round(value)));
}

function archiveColumnMinWidth(key: ArchiveColumnKey): number {
  return ARCHIVE_COLUMN_BY_KEY.get(key)?.minWidth ?? COLUMN_MIN_WIDTH;
}

function formatDay(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  return date.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });
}

export function ArchivesClient({
  accounts,
  continents,
  owners,
  productOptions,
  industryOptions,
  filters,
  total,
  page,
  pageSize,
  canWrite,
  autoCreate = false,
  dictOptions,
}: {
  accounts: ArchiveRow[];
  continents: ContinentGroup[];
  owners: { id: string; name: string }[];
  productOptions: string[];
  industryOptions: string[];
  filters: ArchiveFilters;
  total: number;
  page: number;
  pageSize: number;
  canWrite: boolean;
  /** 工作台「新增客户」入口带来：挂载后自动打开新增客户弹窗 */
  autoCreate?: boolean;
  dictOptions: CrmDictionaryFieldOptions;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [q, setQ] = useState(filters.q);
  const [createOpen, setCreateOpen] = useState(false);
  const [createError, setCreateError] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [csvText, setCsvText] = useState("");
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  /** 查重硬拦截：命中的字段与文案，字段描边转红并阻断保存 */
  const [createBlocked, setCreateBlocked] = useState<{ field: DedupField; message: string } | null>(
    null,
  );
  /** 强提醒：确认后带 confirmWarnings 重新提交 */
  const [createWarning, setCreateWarning] = useState<{
    input: Parameters<typeof createAccount>[0];
    warnings: DedupWarning[];
  } | null>(null);
  /** 失焦早检：正在校验的字段与已校验值，避免同值重复请求 */
  const [createChecking, setCreateChecking] = useState<"email" | "phone" | null>(null);
  const createCheckSeq = useRef(0);
  const createCheckedRef = useRef<{ email: string; phone: string }>({ email: "", phone: "" });
  /** 客户名字：随客户名称自动提取英文部分，人工改过之后不再自动覆盖 */
  const [createCompanyNameEn, setCreateCompanyNameEn] = useState("");
  const createCompanyNameEnEdited = useRef(false);
  /** 导入前确认：列出将被跳过的重复行 */
  const [importConfirm, setImportConfirm] = useState<ImportPreview | null>(null);

  const openCreateModal = useCallback(() => {
    setCreateError("");
    setCreateChecking(null);
    createCheckedRef.current = { email: "", phone: "" };
    createCompanyNameEnEdited.current = false;
    setCreateCompanyNameEn("");
    setCreateOpen(true);
  }, []);
  /** 从快捷入口带 ?new=1 进入时自动打开弹窗，只触发一次 */
  const autoCreateHandled = useRef(false);

  useEffect(() => {
    if (!autoCreate || !canWrite || autoCreateHandled.current) {
      return;
    }
    autoCreateHandled.current = true;
    openCreateModal();
    // 清掉 new 参数，避免刷新后重复弹出
    const url = new URL(window.location.href);
    url.searchParams.delete("new");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }, [autoCreate, canWrite, openCreateModal]);

  // 列配置：显示、顺序、宽度与客户查询页一致，先读 localStorage 再渲染表格，避免闪跳
  const [settings, setSettings] = useState<ColumnSettingItem<ArchiveColumnKey>[]>(defaultSettings);
  const [columnsReady, setColumnsReady] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  // 表格可用宽度：驱动列宽动态上限、拖动级联与「确认列设置后铺满」
  const { ref: tableAreaRef, width: tableViewportWidth } = useColumnViewport<HTMLDivElement>();
  const [layoutReady, setLayoutReady] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(
    () =>
      Boolean(filters.customerType || filters.grade || filters.source || filters.product || filters.industry),
  );

  // 列配置就绪且拿到容器宽度后，把可见列铺满表格；首帧完成前展示骨架屏
  useEffect(() => {
    if (!columnsReady || tableViewportWidth <= 0) {
      return;
    }
    setSettings((current) => fitColumnWidths(current, tableViewportWidth, archiveColumnMinWidth));
    setLayoutReady(true);
  }, [columnsReady, tableViewportWidth]);

  useEffect(() => {
    let next = defaultSettings();
    try {
      const raw = window.localStorage.getItem(COLUMNS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          order?: string[];
          visible?: Partial<Record<ArchiveColumnKey, boolean>>;
          widths?: Partial<Record<ArchiveColumnKey, number>>;
        };
        const base = new Map(next.map((item) => [item.key, item]));
        const ordered: ColumnSettingItem<ArchiveColumnKey>[] = [];
        for (const key of parsed.order ?? []) {
          const item = base.get(key as ArchiveColumnKey);
          if (item && !ordered.some((entry) => entry.key === item.key)) {
            ordered.push(item);
          }
        }
        for (const item of base.values()) {
          if (!ordered.some((entry) => entry.key === item.key)) {
            ordered.push(item);
          }
        }
        next = ordered.map((item) => ({
          key: item.key,
          // 客户名称与操作列保持显示，旧配置缺失时自动补齐
          visible:
            item.key === "name" || item.key === ARCHIVE_ACTION_COLUMN_KEY
              ? true
              : (parsed.visible?.[item.key] ?? true),
          width: clampWidth(item.key, parsed.widths?.[item.key] ?? item.width),
        }));
      }
    } catch {
      // 本地配置损坏时回落默认
    }
    setSettings(next);
    setColumnsReady(true);
  }, []);

  useEffect(() => {
    if (!columnsReady) {
      return;
    }
    try {
      window.localStorage.setItem(
        COLUMNS_STORAGE_KEY,
        JSON.stringify({
          order: settings.map((item) => item.key),
          visible: Object.fromEntries(settings.map((item) => [item.key, item.visible])),
          widths: Object.fromEntries(settings.map((item) => [item.key, item.width])),
        }),
      );
    } catch {
      // 隐私模式下写入失败不影响使用
    }
  }, [columnsReady, settings]);

  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const hasFilter = Object.values(filters).some((value) => value !== "");
  const allCountriesTotal = continents.reduce((sum, group) => sum + group.count, 0);

  const selectedGroupKey =
    continents.find(
      (group) =>
        group.key === filters.continent ||
        group.countries.some((country) => country.code === filters.country),
    )?.key ?? "";

  // 默认全部收起；选中某个国家/大洲时自动展开对应大洲
  const [expanded, setExpanded] = useState<string[]>(selectedGroupKey ? [selectedGroupKey] : []);
  useEffect(() => {
    if (!selectedGroupKey) {
      return;
    }
    setExpanded((current) =>
      current.includes(selectedGroupKey) ? current : [...current, selectedGroupKey],
    );
  }, [selectedGroupKey]);

  const visibleColumns = settings
    .filter((item) => item.visible)
    .map((item) => ({
      ...(ARCHIVE_COLUMN_BY_KEY.get(item.key) ?? ARCHIVE_COLUMNS[0]),
      width: item.width,
    }));
  const dataColumns = visibleColumns.filter(
    (column) => column.key !== ARCHIVE_ACTION_COLUMN_KEY,
  );
  const actionColumn =
    visibleColumns.find((column) => column.key === ARCHIVE_ACTION_COLUMN_KEY) ??
    (ARCHIVE_COLUMN_BY_KEY.get(ARCHIVE_ACTION_COLUMN_KEY) ?? ARCHIVE_COLUMNS[0]);
  const gridTemplate = `${dataColumns
    .map((column) => `${column.width}px`)
    .join(" ")} ${actionColumn.width}px`;
  const gridMinWidth = visibleColumns.reduce((sum, column) => sum + column.width, 0);

  // 列设置弹窗的宽度上限按可用宽度换算，操作列与普通列一致可调
  const archiveDefinitions = ARCHIVE_COLUMN_DEFINITIONS.map((definition) => ({
    ...definition,
    maxWidth: Math.max(
      definition.minWidth,
      tableViewportWidth > 0
        ? tableViewportWidth - COLUMN_MIN_WIDTH * Math.max(0, visibleColumns.length - 1)
        : 4000,
    ),
  }));

  /** 列表展示时把字典编码翻回中文，未收录的历史值原样显示 */
  function dictLabel(key: keyof CrmDictionaryFieldOptions, value: string): string {
    if (!value) {
      return "";
    }
    const hit = dictOptions[key].find((item) => item.code === value);
    return hit ? hit.label : value;
  }

  /** 导入重复行的归属人：无负责人时掩码为 *，展示为「未分配」 */
  function ownerMaskText(mask?: string | null): string {
    return !mask || mask === "*" ? "未分配" : mask;
  }

  function buildHref(next: Partial<ArchiveFilters>, nextPage = 1): string {
    const merged = { ...filters, ...next };
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(merged)) {
      if (value) {
        params.set(key, key === "q" ? value.trim() : value);
      }
    }
    if (nextPage > 1) {
      params.set("page", String(nextPage));
    }
    const query = params.toString();
    return query ? `/crm/archives?${query}` : "/crm/archives";
  }

  function toggleGroup(key: string) {
    setExpanded((current) =>
      current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
    );
  }

  /**
   * 列宽夹取：所有列（含操作列）下限统一 64px；上限按
   * 「可用宽度 - 其余可见列最小宽度」动态计算，隐藏列不再占用空间。
   */
  function clampColumnWidth(key: ArchiveColumnKey, width: number): number {
    const column = ARCHIVE_COLUMN_BY_KEY.get(key);
    if (!column) {
      return width;
    }
    let upper = 4000;
    if (tableViewportWidth > 0) {
      const otherMin = settings.reduce(
        (total, item) => (item.visible && item.key !== key ? total + archiveColumnMinWidth(item.key) : total),
        0,
      );
      upper = Math.max(column.minWidth, tableViewportWidth - otherMin);
    }
    return Math.max(column.minWidth, Math.min(upper, Math.round(width)));
  }

  /** 拖动时级联转移列宽，保持总宽不变；操作列同样可拖动 */
  const startResize = useColumnResize(settings, setSettings, clampColumnWidth, {
    cascade: true,
    minWidthFor: archiveColumnMinWidth,
  });

  /** 硬拦截后把焦点与滚动定位到命中的输入框 */
  function focusCreateField(field: DedupField) {
    const id =
      field === "phone"
        ? "archive-create-phone"
        : field === "email"
          ? "archive-create-email"
          : field === "region"
            ? "archive-create-region"
            : "archive-create-name";
    const element = document.getElementById(id);
    element?.scrollIntoView({ block: "center", behavior: "smooth" });
    (element as HTMLElement | null)?.focus();
  }

  function clearCreateBlock(field: DedupField) {
    if (createBlocked?.field === field) {
      setCreateBlocked(null);
      setCreateError("");
    }
  }

  /** 失焦早检：只提前发现硬拦截，保存时仍会走完整查重 */
  function checkCreateField(field: "email" | "phone", value: string, valid: boolean) {
    const trimmed = value.trim();
    if (!valid || !trimmed || createCheckedRef.current[field] === trimmed) {
      return;
    }
    if (field === "phone" && trimmed.replace(/[^0-9]/g, "").length < 5) {
      return;
    }
    const seq = ++createCheckSeq.current;
    setCreateChecking(field);
    void (async () => {
      const result = await checkAccountDedup(
        field === "email" ? { email: trimmed } : { phone: trimmed },
      );
      if (seq !== createCheckSeq.current) {
        return;
      }
      setCreateChecking(null);
      // 值在请求返回前已改掉时丢弃结果，避免旧值命中覆盖新输入
      const inputElement = document.getElementById(`archive-create-${field}`);
      if (inputElement instanceof HTMLInputElement && inputElement.value.trim() !== trimmed) {
        return;
      }
      if (!result.ok) {
        return;
      }
      createCheckedRef.current[field] = trimmed;
      if (result.block) {
        setCreateBlocked({ field: result.block.field, message: result.block.message });
        setCreateError(result.block.message);
      }
    })();
  }

  function submitCreate(payload: Parameters<typeof createAccount>[0], confirmWarnings: boolean) {
    startTransition(async () => {
      const result = await createAccount({ ...payload, confirmWarnings });
      if (result.ok) {
        toast(result.message);
        setCreateError("");
        setCreateBlocked(null);
        setCreateOpen(false);
        router.refresh();
        return;
      }
      if (result.code === "dedup_warning" && result.warnings?.length) {
        setCreateError("");
        setCreateBlocked(null);
        setCreateWarning({ input: payload, warnings: result.warnings });
        return;
      }
      setCreateWarning(null);
      if (result.code === "dedup_block") {
        const field = result.field ?? "email";
        setCreateBlocked({ field, message: result.message });
        setCreateError(result.message);
        focusCreateField(field);
        return;
      }
      setCreateBlocked(null);
      setCreateError(result.message);
    });
  }

  function handleCreate(formData: FormData) {
    // 国家 / 地区必填：先做前端拦截，错误直接显示在弹窗底部
    const region = String(formData.get("region") ?? "");
    if (!region.trim()) {
      setCreateBlocked(null);
      setCreateError("请选择「国家 / 地区」");
      return;
    }
    submitCreate(
      {
        name: String(formData.get("name") ?? ""),
        companyName: String(formData.get("companyName") ?? ""),
        companyNameEn: String(formData.get("companyNameEn") ?? ""),
        // 国家 / 地区：customer_region 字典编码，服务端同时写 region 与 country
        region,
        source: String(formData.get("source") ?? ""),
        grade: String(formData.get("grade") ?? ""),
        customerType: String(formData.get("customerType") ?? ""),
        email: String(formData.get("email") ?? ""),
        website: String(formData.get("website") ?? ""),
        phone: String(formData.get("phone") ?? ""),
        analysis: String(formData.get("analysis") ?? ""),
        inquiryContent: String(formData.get("inquiryContent") ?? ""),
        product: String(formData.get("product") ?? ""),
        socialLinks: normalizeSocialLinks(formData.get("socialLinks")),
      },
      false,
    );
  }

  /** 下载仅含表头的 CSV 模板，避免示例行被误导入 */
  function downloadImportTemplate() {
    const blob = new Blob(["\ufeff", `${ACCOUNT_IMPORT_TEMPLATE_HEADER}\r\n`], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "客户导入模板.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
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
      startTransition(async () => {
        const body = new FormData();
        body.append("file", file);
        const result = await extractAccountImportFile(body);
        if (!result.ok) {
          toast(result.message, "error");
          return;
        }
        setCsvText(result.csv);
        toast(`已读取 ${result.fileName}，请预览校验`);
      });
      return;
    }
    setCsvText(await file.text());
  }

  function handlePreviewImport() {
    startTransition(async () => {
      const result = await previewAccountImport({ csv: csvText });
      if (result.ok) {
        setImportPreview(result.preview);
        const { ok, error, conflict } = result.preview.summary;
        if (error > 0) {
          toast(`当前未导入任何数据，${error} 行需修正`, "error");
        } else {
          toast(`校验完成：可导入 ${ok} 条${conflict > 0 ? `，重复跳过 ${conflict} 条` : ""}`);
        }
      } else {
        setImportPreview(null);
        toast(result.message, "error");
      }
    });
  }

  function runCommitImport() {
    startTransition(async () => {
      const result = await commitAccountImport({ csv: csvText });
      if (!result.ok) {
        toast(`当前未导入任何数据：${result.message}`, "error");
        return;
      }
      // 导入计数走轻提示：成功导入 X 条；全部为重复时明确提示未导入
      if (result.imported === 0) {
        // 全部重复：保留弹窗与逐行回执，便于核对被跳过的行
        setImportPreview(result.preview);
        setCsvText("");
        router.refresh();
        toast(`当前未导入任何数据：${result.skipped} 条重复已跳过`, "error");
        return;
      }
      // 成功：关闭弹窗，结果只通过 toast 与刷新后的列表呈现
      setImportOpen(false);
      setImportPreview(null);
      setCsvText("");
      router.refresh();
      toast(`已导入 ${result.imported} 条${result.skipped > 0 ? `，重复跳过 ${result.skipped} 条` : ""}`);
    });
  }

  function handleCommitImport() {
    // 有重复行时先弹确认框，逐行列出将被跳过的重复项
    if (importPreview && importPreview.summary.conflict > 0) {
      setImportConfirm(importPreview);
      return;
    }
    runCommitImport();
  }

  return (
    <div className={pageWrap}>
      <div className={headerRow}>
        <div>
          <h1 className={pageTitle}>客户档案管理</h1>
          <p className={pageSubtitle}>
            客户资料的建档与维护入口；左侧按大洲浏览国家 / 地区，点客户名称进入档案详情。列显示配置仅作用于本页。
          </p>
        </div>
        <div className={actions}>
          {canWrite ? (
            <button type="button" className={btnBlue} onClick={openCreateModal}>
              新增客户
            </button>
          ) : null}
          {canWrite ? (
            <button type="button" className={btnGhost} onClick={() => setImportOpen(true)}>
              批量导入
            </button>
          ) : null}
          <button
            type="button"
            className={`${btnGhost} inline-flex items-center gap-1.5`}
            onClick={() => setColumnsOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={columnsOpen}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            列显示
          </button>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
        <aside className="min-w-0 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
          <div className={cardHead}>
            <h2 className="text-[13px] font-semibold text-zinc-900">国家 / 地区</h2>
            <span className={`${meta} shrink-0`}>按大洲</span>
          </div>
          <div>
            <button
              type="button"
              onClick={() => router.push(buildHref({ country: "", continent: "" }))}
              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors ${
                !filters.country && !filters.continent
                  ? "bg-apple-canvas font-semibold text-zinc-900"
                  : "text-zinc-600 hover:bg-apple-canvas hover:text-zinc-900"
              }`}
            >
              <span className="min-w-0 truncate">全部国家</span>
              <span className="shrink-0 tabular-nums text-[11px] text-zinc-400">{allCountriesTotal}</span>
            </button>
          </div>
          <ul className="mt-1 max-h-[30rem] overflow-auto">
            {continents.map((group) => {
              const isOpen = expanded.includes(group.key);
              const continentActive = filters.continent === group.key;
              return (
                <li key={group.key}>
                  <div
                    className={`flex items-center gap-1 rounded-lg pr-1 transition-colors ${
                      continentActive ? "bg-apple-canvas" : "hover:bg-apple-canvas"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => toggleGroup(group.key)}
                      aria-expanded={isOpen}
                      aria-label={`${isOpen ? "收起" : "展开"}${group.label}`}
                      className="flex h-7 w-6 shrink-0 items-center justify-center rounded-md text-zinc-400 transition-colors hover:text-zinc-700"
                    >
                      <ChevronDown
                        className={`h-3 w-3 transition-transform duration-150 ${isOpen ? "" : "-rotate-90"}`}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => router.push(buildHref({ continent: group.key, country: "" }))}
                      className={`min-w-0 flex-1 truncate py-1.5 text-left text-[13px] transition-colors ${
                        continentActive ? "font-semibold text-zinc-900" : "text-zinc-700 hover:text-zinc-900"
                      }`}
                    >
                      {group.label}
                    </button>
                    <span className="shrink-0 tabular-nums text-[11px] text-zinc-400">{group.count}</span>
                  </div>
                  {isOpen ? (
                    <ul className="mb-1 ml-4 min-w-0 border-l border-black/[0.04] pl-1.5">
                      {group.countries.map((country) => {
                        const active = filters.country === country.code;
                        return (
                          <li key={country.code}>
                            <button
                              type="button"
                              onClick={() => router.push(buildHref({ country: country.code, continent: "" }))}
                              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-[12px] transition-colors ${
                                active
                                  ? "bg-apple-canvas font-semibold text-zinc-900"
                                  : "text-zinc-500 hover:bg-apple-canvas hover:text-zinc-900"
                              }`}
                            >
                              <span className="min-w-0 truncate" title={country.label}>
                                {country.label}
                              </span>
                              <span className="shrink-0 tabular-nums text-[11px] text-zinc-400">
                                {country.count}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                </li>
              );
            })}
            {continents.length === 0 ? (
              <li className="px-2.5 py-2 text-[12px] text-zinc-400">暂无国家分布</li>
            ) : null}
          </ul>
        </aside>

        <section className="min-w-0 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Select
                className="w-32"
                value={filters.owner}
                onValueChange={(value) => router.push(buildHref({ owner: value }))}
                options={[
                  { value: "", label: "跟进人：全部" },
                  ...owners.map((owner) => ({ value: owner.id, label: owner.name })),
                ]}
              />
              {hasFilter ? (
                <button
                  type="button"
                  className={btnGhost}
                  onClick={() => {
                    setQ("");
                    router.push("/crm/archives");
                  }}
                >
                  重置
                </button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <form
                className="flex items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  router.push(buildHref({ q }));
                }}
              >
                <input
                  className={`${input} w-56`}
                  value={q}
                  onChange={(event) => setQ(event.target.value)}
                  placeholder="客户编号 / 名称 / 邮箱"
                  maxLength={120}
                />
                <button
                  type="submit"
                  className={`${btnBlue} shrink-0 whitespace-nowrap`}
                  disabled={pending}
                >
                  搜索
                </button>
              </form>

              <button
                type="button"
                className={`${btnGhost} inline-flex items-center gap-1.5`}
                onClick={() => setAdvancedOpen((current) => !current)}
                aria-expanded={advancedOpen}
              >
                高级查询
                <ChevronDown
                  className={`h-3 w-3 transition-transform duration-150 ${advancedOpen ? "rotate-180" : ""}`}
                />
              </button>
            </div>
          </div>

          {advancedOpen ? (
            <div className="mt-2 grid grid-cols-1 gap-2 animate-[fade-in_0.18s_ease] sm:grid-cols-2 xl:grid-cols-5">
              <Select
                className="w-full"
                value={filters.customerType}
                onValueChange={(value) => router.push(buildHref({ customerType: value }))}
                options={[
                  { value: "", label: "客户类型：全部" },
                  ...dictOptions.customerType.map((item) => ({ value: item.code, label: item.label })),
                ]}
              />
              <Select
                className="w-full"
                value={filters.grade}
                onValueChange={(value) => router.push(buildHref({ grade: value }))}
                options={[
                  { value: "", label: "客户等级：全部" },
                  ...dictOptions.grade.map((item) => ({ value: item.code, label: item.label })),
                ]}
              />
              <Select
                className="w-full"
                value={filters.source}
                onValueChange={(value) => router.push(buildHref({ source: value }))}
                options={[
                  { value: "", label: "客户来源：全部" },
                  ...dictOptions.source.map((item) => ({ value: item.code, label: item.label })),
                ]}
              />
              <Select
                className="w-full"
                value={filters.product}
                onValueChange={(value) => router.push(buildHref({ product: value }))}
                options={[
                  { value: "", label: "产品：全部" },
                  ...productOptions.map((item) => ({ value: item, label: item })),
                ]}
              />
              <Select
                className="w-full"
                value={filters.industry}
                onValueChange={(value) => router.push(buildHref({ industry: value }))}
                options={[
                  { value: "", label: "客户行业：全部" },
                  ...industryOptions.map((item) => ({ value: item, label: item })),
                ]}
              />
            </div>
          ) : null}

          <div ref={tableAreaRef} className="mt-4 min-w-0 border-t border-black/[0.04] pt-3">
            {!layoutReady ? (
              <TableSkeleton
                rows={accounts.length}
                columns={6}
                maxRows={20}
                headerPaddingClassName="pb-3"
              />
            ) : (
              <Table minWidth={gridMinWidth} className="animate-[fade-in_0.2s_ease]">
                <TableHeader columns={gridTemplate}>
                    {dataColumns.map((column, index) => (
                      <div
                        key={column.key}
                        className={`relative flex min-w-0 items-center pr-3 ${index === 0 ? "" : "pl-3"}`}
                      >
                        <span className="truncate">{column.label}</span>
                        {index < dataColumns.length - 1 ? (
                          <span
                            role="separator"
                            aria-label={`调整${column.label}列宽`}
                            title="拖动调整列宽"
                            onMouseDown={(event) => startResize(column.key, event)}
                            className="group absolute right-0 top-1/2 z-10 flex h-5 w-3 -translate-y-1/2 translate-x-1/2 cursor-col-resize items-center justify-center"
                          >
                            <span className="h-2.5 w-px bg-black/10 transition-colors group-hover:bg-apple-blue" />
                          </span>
                        ) : null}
                      </div>
                    ))}
                    <div className={tableStickyCell}>
                      <span
                        role="separator"
                        aria-label="调整操作列列宽"
                        title="拖动调整操作列宽"
                        onMouseDown={(event) => startResize(ARCHIVE_ACTION_COLUMN_KEY, event, -1)}
                        className="group absolute left-0 top-1/2 z-10 flex h-5 w-3 -translate-x-1/2 -translate-y-1/2 cursor-col-resize items-center justify-center"
                      >
                        <span className="h-2.5 w-px bg-black/10 transition-colors group-hover:bg-apple-blue" />
                      </span>
                      操作
                    </div>
                </TableHeader>

                  {accounts.length === 0 ? (
                    <EmptyState className="mt-3">
                      {hasFilter
                        ? "没有符合当前条件的客户，换个条件或点「重置」再试。"
                        : "还没有客户档案，可以新增建档或批量导入。"}
                    </EmptyState>
                  ) : (
                    <TableBody>
                      {accounts.map((account) => {
                        const status = CONTACT_STATUS[account.contactStatus] ?? {
                          label: account.contactStatus || "—",
                          tone: "muted" as const,
                        };
                        return (
                          <li
                            key={account.id}
                            className={tableRow}
                            style={{ gridTemplateColumns: gridTemplate }}
                          >
                            {dataColumns.map((column, index) => (
                              <div
                                key={column.key}
                                className={`min-w-0 overflow-hidden pr-3 ${index === 0 ? "" : "pl-3"}`}
                              >
                                {column.key === "name" ? (
                                  <Link
                                    href={`/crm/archives/${account.id}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    prefetch={false}
                                    className="block truncate text-[13.5px] font-semibold text-zinc-900 transition-colors hover:text-apple-blue"
                                    title={`${account.companyName || account.name}（在新标签页打开客户档案）`}
                                  >
                                    {account.name}
                                  </Link>
                                ) : column.key === "code" ? (
                                  <span
                                    className="truncate text-[11px] tabular-nums text-zinc-400"
                                    title={account.code}
                                  >
                                    {account.code}
                                  </span>
                                ) : column.key === "region" ? (
                                  <span
                                    className="truncate text-[12px] text-zinc-500"
                                    title={dictLabel("region", account.region)}
                                  >
                                    {dictLabel("region", account.region) || "—"}
                                  </span>
                                ) : column.key === "grade" ? (
                                  account.grade ? (
                                    // 导入历史行落库为字典编码（如 gr_a），展示时统一翻回「A 级」
                                    <span className={gradeBadge(dictLabel("grade", account.grade))}>
                                      {dictLabel("grade", account.grade)} 级
                                    </span>
                                  ) : (
                                    <span className="text-[11px] text-zinc-300">—</span>
                                  )
                                ) : column.key === "source" ? (
                                  <span
                                    className="truncate text-[12px] text-zinc-500"
                                    title={dictLabel("source", account.source)}
                                  >
                                    {dictLabel("source", account.source) || "—"}
                                  </span>
                                ) : column.key === "status" ? (
                                  <span className={`${badge(status.tone)} whitespace-nowrap shrink-0`}>
                                    {status.label}
                                  </span>
                                ) : column.key === "owner" ? (
                                  <span
                                    className="truncate text-[12px] text-zinc-500"
                                    title={account.ownerName}
                                  >
                                    {account.ownerName}
                                  </span>
                                ) : (
                                  <span className="whitespace-nowrap text-[11px] tabular-nums text-zinc-400">
                                    {formatDay(account.createdAt)}
                                  </span>
                                )}
                              </div>
                            ))}
                            <div className={tableStickyCell}>
                              <Link
                                href={`/crm/archives/${account.id}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                prefetch={false}
                                className="whitespace-nowrap text-[12px] font-medium text-apple-blue transition-colors hover:underline"
                              >
                                查看档案
                              </Link>
                            </div>
                          </li>
                        );
                      })}
                    </TableBody>
                  )}
              </Table>
            )}

            <Pagination
              page={page}
              pageCount={pageCount}
              summary={`共 ${total} 条`}
              bordered
              pending={pending}
              className="mt-4"
              onPrev={() => router.push(buildHref({}, page - 1))}
              onNext={() => router.push(buildHref({}, page + 1))}
            />
          </div>
        </section>
      </div>

      <ColumnSettingsModal
        open={columnsOpen}
        columns={settings}
        definitions={archiveDefinitions}
        onClose={() => setColumnsOpen(false)}
        onConfirm={(next) => {
          setSettings(fitColumnWidths(next, tableViewportWidth, archiveColumnMinWidth));
          setColumnsOpen(false);
        }}
      />

      <Modal
        open={createOpen && canWrite}
        title="新增客户"
        description="编码自动生成 · 邮箱 / 电话查重"
        pending={pending}
        onClose={() => {
          if (!pending) {
            setCreateError("");
            setCreateBlocked(null);
            setCreateWarning(null);
            setCreateOpen(false);
          }
        }}
        footer={
          <>
            {createError ? (
              <p className="mr-auto max-w-[70%] text-[12px] leading-relaxed text-rose-600">{createError}</p>
            ) : null}
            <button
              type="button"
              className={btnGhost}
              onClick={() => {
                setCreateError("");
                setCreateBlocked(null);
                setCreateOpen(false);
              }}
              disabled={pending}
            >
              取消
            </button>
            <button
              type="submit"
              form="archive-create-form"
              className={btnBlue}
              disabled={pending || Boolean(createBlocked)}
            >
              {pending ? "保存中…" : "保存"}
            </button>
          </>
        }
      >
        <p className={`${cardDesc} mb-3`}>
          名称、邮箱、国家 / 地区、客户来源、客户类型、客户等级与询盘内容为必填；编码由系统按「C + 年月 + 序号」自动生成。邮箱与电话会跨客户查重，名称 + 国家相同会二次确认。国家 / 地区可搜索，电话会同时记入客户档案与默认联系人。
        </p>
        <form
          id="archive-create-form"
          className={formGrid}
          onSubmit={(event) => {
            event.preventDefault();
            handleCreate(new FormData(event.currentTarget));
          }}
        >
          <label>
            <span className={fieldLabel}>客户名称 *</span>
            <input
              id="archive-create-name"
              name="name"
              required
              maxLength={120}
              className={createBlocked?.field === "name" ? `${input} ${inputInvalid}` : input}
              aria-invalid={createBlocked?.field === "name" || undefined}
              onInput={(event) => {
                clearCreateBlock("name");
                // 客户名字跟随客户名称自动提取；人工改过之后保持用户输入，清空后恢复自动
                if (!createCompanyNameEnEdited.current) {
                  setCreateCompanyNameEn(extractEnglishName(event.currentTarget.value));
                }
              }}
            />
          </label>
          <label>
            <span className={fieldLabel}>客户名字</span>
            <input
              id="archive-create-company-name-en"
              name="companyNameEn"
              maxLength={120}
              className={input}
              placeholder="用于报价单与合同，默认自动提取客户名称中的英文"
              value={createCompanyNameEn}
              onChange={(event) => {
                createCompanyNameEnEdited.current = event.target.value.trim().length > 0;
                setCreateCompanyNameEn(event.target.value);
              }}
            />
          </label>
          <label>
            <span className={fieldLabel}>客户来源 *</span>
            {dictOptions.source.length > 0 ? (
              <Select
                name="source"
                required
                defaultValue=""
                field
                className="w-full"
                options={[
                  { value: "", label: "请选择" },
                  ...dictOptions.source.map((item) => ({ value: item.code, label: item.label })),
                ]}
              />
            ) : (
              <input name="source" required maxLength={40} className={input} placeholder="如：展会" />
            )}
          </label>
          <label>
            <span className={fieldLabel}>
              电子邮箱 *
              {createChecking === "email" ? (
                <span className="ml-1 font-normal text-zinc-400">校验中…</span>
              ) : null}
            </span>
            <input
              id="archive-create-email"
              name="email"
              type="email"
              required
              maxLength={120}
              className={createBlocked?.field === "email" ? `${input} ${inputInvalid}` : input}
              aria-invalid={createBlocked?.field === "email" || undefined}
              onInput={() => {
                clearCreateBlock("email");
                createCheckedRef.current.email = "";
              }}
              onBlur={(event) =>
                checkCreateField("email", event.currentTarget.value, event.currentTarget.checkValidity())
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>客户类型 *</span>
            {dictOptions.customerType.length > 0 ? (
              <Select
                name="customerType"
                required
                defaultValue=""
                field
                className="w-full"
                options={[
                  { value: "", label: "请选择" },
                  ...dictOptions.customerType.map((item) => ({
                    value: item.code,
                    label: item.label,
                  })),
                ]}
              />
            ) : (
              <input name="customerType" required maxLength={40} className={input} />
            )}
          </label>
          <label>
            <span className={fieldLabel}>客户等级 *</span>
            <Select
              name="grade"
              required
              defaultValue=""
              field
              className="w-full"
              options={[
                { value: "", label: "请选择" },
                ...(dictOptions.grade.length > 0
                  ? dictOptions.grade.map((item) => ({ value: item.code, label: item.label }))
                  : [
                      { value: "A", label: "A 级" },
                      { value: "B", label: "B 级" },
                      { value: "C", label: "C 级" },
                      { value: "D", label: "D 级" },
                    ]),
              ]}
            />
          </label>
          <div>
            <span className={fieldLabel}>国家 / 地区 *</span>
            <CountrySelect
              name="region"
              defaultValue=""
              variant="field"
              className="w-full"
              options={dictOptions.region}
              placeholder="可搜索中英文或代码"
              emptyOptionLabel="未指定"
            />
          </div>
          <label>
            <span className={fieldLabel}>
              电话
              {createChecking === "phone" ? (
                <span className="ml-1 font-normal text-zinc-400">校验中…</span>
              ) : null}
            </span>
            <input
              id="archive-create-phone"
              name="phone"
              type="tel"
              maxLength={60}
              className={createBlocked?.field === "phone" ? `${input} ${inputInvalid}` : input}
              aria-invalid={createBlocked?.field === "phone" || undefined}
              onInput={() => {
                clearCreateBlock("phone");
                createCheckedRef.current.phone = "";
              }}
              onBlur={(event) => checkCreateField("phone", event.currentTarget.value, true)}
              placeholder="座机 / 手机，可含区号、分机、空格或短横线"
            />
          </label>
          <label>
            <span className={fieldLabel}>公司名称</span>
            <input name="companyName" maxLength={120} className={input} />
          </label>
          <label>
            <span className={fieldLabel}>公司网址</span>
            <input name="website" maxLength={200} className={input} />
          </label>
          <label className="sm:col-span-2">
            <span className={fieldLabel}>客户分析与备注</span>
            <textarea
              name="analysis"
              maxLength={2000}
              className={`${input} min-h-[84px] resize-y`}
              placeholder="客户背景、关注点、跟进提醒等"
            />
          </label>
          <label className="sm:col-span-2">
            <span className={fieldLabel}>询盘内容 *</span>
            <textarea
              name="inquiryContent"
              required
              maxLength={4000}
              className={`${input} min-h-[96px] resize-y`}
              placeholder="客户询问的产品、规格、数量、目标价、交期等"
            />
          </label>
          <div className="sm:col-span-2">
            <SocialLinksEditor name="socialLinks" />
          </div>
          <div className="sm:col-span-2">
            {/* 候选来自「产品类别设置」，支持多选；历史文本值保留为可移除标签 */}
            <ProductInterestPicker name="product" options={productOptions} defaultValue="" variant="field" />
          </div>
        </form>
      </Modal>

      <Modal
        open={importOpen && canWrite}
        title="批量导入客户"
        description="CSV/XLSX 预览后确认写入 · 单次最多 500 行"
        pending={pending}
        onClose={() => {
          if (!pending) {
            setImportOpen(false);
          }
        }}
        footer={
          <>
            <button type="button" className={btnGhost} onClick={() => setImportOpen(false)} disabled={pending}>
              关闭
            </button>
            <button
              type="button"
              className={btnGhost}
              onClick={handlePreviewImport}
              disabled={pending || !csvText.trim()}
            >
              {pending ? "校验中…" : "预览校验"}
            </button>
            {importPreview &&
            (importPreview.summary.ok > 0 || importPreview.summary.conflict > 0) &&
            csvText.trim() ? (
              <button type="button" className={btnBlue} onClick={handleCommitImport} disabled={pending}>
                {pending ? "导入中…" : `确认导入 ${importPreview.summary.ok} 条`}
              </button>
            ) : null}
          </>
        }
      >
        <p className={`${cardDesc} mb-3`}>
          支持选择 CSV / XLSX 文件或直接粘贴。必填列：客户名称、邮箱、客户等级、客户类型；可选列：公司名称、国家、区域、客户来源、网址、备注。先预览校验，确认后再写入。下载的 CSV 模板可用 Excel 填写后另存为 XLSX 再上传。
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
                onChange={handleFile}
              />
            </label>
          </div>
          <label className="block">
            <span className={fieldLabel}>或直接粘贴 CSV</span>
            <textarea
              className={`${input} min-h-[120px] font-mono text-[12px]`}
              value={csvText}
              onChange={(event) => {
                setCsvText(event.target.value);
                setImportPreview(null);
              }}
              placeholder={"客户名称,公司名称,国家,邮箱\nAcme Trading,Acme LLC,美国,buyer@acme.com"}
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
                  key={`${row.line}-${row.name}`}
                  className={`flex items-start gap-3 py-2 text-[12px] ${
                    row.status === "conflict" ? "bg-amber-50/40" : ""
                  }`}
                >
                  <span className="w-10 shrink-0 tabular-nums text-zinc-400">#{row.line}</span>
                  <span className="min-w-0 flex-1 truncate text-zinc-700">
                    {row.name || "（空名称）"}
                  </span>
                  {row.status === "conflict" ? (
                    <span className="shrink-0 text-amber-600">
                      重复跳过 · {row.conflict?.field === "email" ? "电子邮箱" : "电话"} · 归属人{" "}
                      {ownerMaskText(row.conflict?.ownerMasked)}
                    </span>
                  ) : row.status === "ok" ? (
                    row.warnings.length > 0 ? (
                      <span className="max-w-[48%] shrink-0 text-right text-amber-600">
                        {row.warnings.join("；")}
                      </span>
                    ) : (
                      <span className="shrink-0 text-emerald-600">可导入</span>
                    )
                  ) : (
                    <span className="shrink-0 text-rose-600">{row.errors.join("；")}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Modal>

      {/* 强提醒：确认后带 confirmWarnings 重新提交，同一次提交只弹一次 */}
      <ConfirmDialog
        open={createWarning !== null}
        title="发现疑似重复"
        description="以下为提醒信号，确认后仍会建档；如确为同一客户，请取消并改用客户合并。"
        confirmLabel="确认继续"
        pending={pending}
        onCancel={() => setCreateWarning(null)}
        onConfirm={() => {
          const pendingCreate = createWarning;
          setCreateWarning(null);
          if (pendingCreate) {
            submitCreate(pendingCreate.input, true);
          }
        }}
      >
        {createWarning ? (
          <ul className="mt-2 space-y-1 text-[12px] leading-relaxed text-zinc-600">
            {createWarning.warnings.map((item, index) => (
              <li key={`${item.reason}-${index}`}>{item.message}</li>
            ))}
          </ul>
        ) : null}
      </ConfirmDialog>

      {/* 导入前确认：列出将被跳过的重复行（只显示行号、字段与脱敏归属人） */}
      <ConfirmDialog
        open={importConfirm !== null}
        title={`发现 ${importConfirm?.summary.conflict ?? 0} 行重复，是否继续导入？`}
        description={`以上重复客户不会新建；继续后将导入剩余 ${
          importConfirm?.summary.ok ?? 0
        } 行，异常行仍会被跳过。`}
        confirmLabel="继续导入"
        pending={pending}
        onCancel={() => setImportConfirm(null)}
        onConfirm={() => {
          setImportConfirm(null);
          runCommitImport();
        }}
      >
        {importConfirm ? (
          <ul className="mt-2 max-h-48 space-y-1 overflow-auto text-[12px] leading-relaxed text-zinc-600">
            {importConfirm.rows
              .filter((row) => row.status === "conflict")
              .map((row) => (
                <li key={`${row.line}-${row.name}`}>
                  第 {row.line} 行 · {row.conflict?.field === "email" ? "电子邮箱" : "电话"} · 归属人{" "}
                  {ownerMaskText(row.conflict?.ownerMasked)}
                </li>
              ))}
          </ul>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
