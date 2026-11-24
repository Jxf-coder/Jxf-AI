"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type ChangeEvent } from "react";

import { ChevronDown, SlidersHorizontal } from "lucide-react";

import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { useColumnResize, useColumnViewport, fitColumnWidths } from "@/components/ui/use-column-resize";
import { ColumnSettingsModal, type ColumnSettingItem } from "../accounts/ColumnSettingsModal";
import {
  actions,
  badge,
  btnBlue,
  btnGhost,
  cardDesc,
  cardHead,
  emptyState,
  fieldLabel,
  fileInput,
  formGrid,
  gradeBadge,
  headerRow,
  input,
  meta,
  pageSubtitle,
  pageTitle,
  pageWrap,
  tableRow,
  tableStickyCell,
} from "@/components/knowledge/tokens";
import type { CrmDictionaryFieldOptions } from "@/lib/crm/dictionary";

import {
  commitAccountImport,
  createAccount,
  previewAccountImport,
  type ImportPreview,
} from "../accounts/actions";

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
  dictOptions: CrmDictionaryFieldOptions;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [q, setQ] = useState(filters.q);
  const [notice, setNotice] = useState<{ kind: "info" | "error"; text: string } | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createError, setCreateError] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [csvText, setCsvText] = useState("");
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);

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

  function handleCreate(formData: FormData) {
    startTransition(async () => {
      const result = await createAccount({
        name: String(formData.get("name") ?? ""),
        companyName: String(formData.get("companyName") ?? ""),
        region: String(formData.get("region") ?? ""),
        country: String(formData.get("country") ?? ""),
        source: String(formData.get("source") ?? ""),
        grade: String(formData.get("grade") ?? ""),
        customerType: String(formData.get("customerType") ?? ""),
        email: String(formData.get("email") ?? ""),
        website: String(formData.get("website") ?? ""),
        phoneNote: String(formData.get("phoneNote") ?? ""),
        product: String(formData.get("product") ?? ""),
      });
      setNotice({ kind: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        setCreateError("");
        setCreateOpen(false);
        router.refresh();
      } else {
        setCreateError(result.message);
        setNotice(null);
      }
    });
  }

  function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setCsvText(String(reader.result ?? ""));
      setImportPreview(null);
    };
    reader.readAsText(file, "utf-8");
  }

  function handlePreviewImport() {
    startTransition(async () => {
      const result = await previewAccountImport({ csv: csvText });
      if (result.ok) {
        setImportPreview(result.preview);
        setNotice({
          kind: result.preview.summary.error > 0 ? "error" : "info",
          text: `校验完成：可导入 ${result.preview.summary.ok} 条，${result.preview.summary.error} 行需修正`,
        });
      } else {
        setImportPreview(null);
        setNotice({ kind: "error", text: result.message });
      }
    });
  }

  function handleCommitImport() {
    startTransition(async () => {
      const result = await commitAccountImport({ csv: csvText });
      setNotice({ kind: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        setImportPreview(result.preview);
        setCsvText("");
        router.refresh();
      }
    });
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
            <button
              type="button"
              className={btnBlue}
              onClick={() => {
                setCreateError("");
                setCreateOpen(true);
              }}
            >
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

      {notice ? (
        <p
          className={`mt-4 rounded-2xl px-4 py-3 text-[13px] ${
            notice.kind === "error" ? "bg-rose-50 text-rose-600" : "bg-emerald-50 text-emerald-600"
          }`}
        >
          {notice.text}
        </p>
      ) : null}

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
              <div role="status" aria-label="正在读取列配置" className="animate-pulse">
                <div className="grid grid-cols-6 items-center gap-4 border-b border-black/[0.05] pb-3">
                  {Array.from({ length: 6 }).map((_, index) => (
                    <span key={index} className="h-2.5 rounded-full bg-black/[0.06]" />
                  ))}
                </div>
                <ul className="divide-y divide-black/[0.04]">
                  {Array.from({ length: Math.min(Math.max(accounts.length, 6), 20) }).map((_, row) => (
                    <li key={row} className="grid grid-cols-6 items-center gap-4 py-3">
                      {Array.from({ length: 6 }).map((__, column) => (
                        <span
                          key={column}
                          className={`h-3 rounded-full bg-black/[0.05] ${
                            column === 0 ? "w-3/4" : column === 5 ? "w-1/2" : "w-2/3"
                          }`}
                        />
                      ))}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div className="min-w-0 overflow-x-auto animate-[fade-in_0.2s_ease]">
                <div style={{ minWidth: gridMinWidth }}>
                  <div
                    className="grid items-center border-b border-black/[0.06] pb-2 text-[11px] font-medium text-zinc-400"
                    style={{ gridTemplateColumns: gridTemplate }}
                  >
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
                  </div>

                  {accounts.length === 0 ? (
                    <p className={`${emptyState} mt-3`}>
                      {hasFilter
                        ? "没有符合当前条件的客户，换个条件或点「重置」再试。"
                        : "还没有客户档案，可以新增建档或批量导入。"}
                    </p>
                  ) : (
                    <ul className="divide-y divide-black/[0.04]">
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
                                    <span className={gradeBadge(account.grade)}>{account.grade} 级</span>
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
                    </ul>
                  )}
                </div>
              </div>
            )}

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-black/[0.04] pt-3">
              <span className={`${meta} tabular-nums`}>
                共 {total} 条 · 第 {page} / {pageCount} 页
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className={btnGhost}
                  disabled={page <= 1 || pending}
                  onClick={() => router.push(buildHref({}, page - 1))}
                >
                  上一页
                </button>
                <button
                  type="button"
                  className={btnGhost}
                  disabled={page >= pageCount || pending}
                  onClick={() => router.push(buildHref({}, page + 1))}
                >
                  下一页
                </button>
              </div>
            </div>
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
        description="编码自动生成 · 名称查重"
        pending={pending}
        onClose={() => {
          if (!pending) {
            setCreateError("");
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
                setCreateOpen(false);
              }}
              disabled={pending}
            >
              取消
            </button>
            <button type="submit" form="archive-create-form" className={btnBlue} disabled={pending}>
              {pending ? "保存中…" : "保存"}
            </button>
          </>
        }
      >
        <p className={`${cardDesc} mb-3`}>
          名称、邮箱、等级、类型为必填；编码由系统按「C + 年月 + 序号」自动生成，名称会做一次查重。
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
            <input name="name" required maxLength={120} className={input} />
          </label>
          <label>
            <span className={fieldLabel}>电子邮箱 *</span>
            <input name="email" type="email" required maxLength={120} className={input} />
          </label>
          <label>
            <span className={fieldLabel}>客户等级 *</span>
            <Select
              name="grade"
              required
              defaultValue=""
              className="w-full"
              options={[
                { value: "", label: "请选择" },
                { value: "A", label: "A 级" },
                { value: "B", label: "B 级" },
                { value: "C", label: "C 级" },
                { value: "D", label: "D 级" },
              ]}
            />
          </label>
          <label>
            <span className={fieldLabel}>客户类型 *</span>
            {dictOptions.customerType.length > 0 ? (
              <Select
                name="customerType"
                required
                defaultValue=""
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
            <span className={fieldLabel}>公司名称</span>
            <input name="companyName" maxLength={120} className={input} />
          </label>
          <label>
            <span className={fieldLabel}>客户来源</span>
            {dictOptions.source.length > 0 ? (
              <Select
                name="source"
                defaultValue=""
                className="w-full"
                options={[
                  { value: "", label: "未指定" },
                  ...dictOptions.source.map((item) => ({ value: item.code, label: item.label })),
                ]}
              />
            ) : (
              <input name="source" maxLength={40} className={input} placeholder="如：展会" />
            )}
          </label>
          <label>
            <span className={fieldLabel}>区域</span>
            {dictOptions.region.length > 0 ? (
              <Select
                name="region"
                defaultValue=""
                className="w-full"
                options={[
                  { value: "", label: "未指定" },
                  ...dictOptions.region.map((item) => ({ value: item.code, label: item.label })),
                ]}
              />
            ) : (
              <input name="region" maxLength={40} className={input} placeholder="如：北美" />
            )}
          </label>
          <label>
            <span className={fieldLabel}>国家 / 地区</span>
            {dictOptions.country.length > 0 ? (
              <Select
                name="country"
                defaultValue=""
                className="w-full"
                options={[
                  { value: "", label: "未指定" },
                  ...dictOptions.country.map((item) => ({ value: item.code, label: item.label })),
                ]}
              />
            ) : (
              <input name="country" maxLength={40} className={input} />
            )}
          </label>
          <label>
            <span className={fieldLabel}>公司网址</span>
            <input name="website" maxLength={200} className={input} />
          </label>
          <label>
            <span className={fieldLabel}>感兴趣产品</span>
            {dictOptions.product.length > 0 ? (
              <Select
                name="product"
                defaultValue=""
                className="w-full"
                options={[
                  { value: "", label: "未指定" },
                  // 客户档案里产品按名称存文本，选项直接写入显示名称
                  ...dictOptions.product.map((item) => ({ value: item.label, label: item.label })),
                ]}
              />
            ) : (
              <input name="product" maxLength={200} className={input} placeholder="如：涂料、油墨" />
            )}
          </label>
          <label>
            <span className={fieldLabel}>备注</span>
            <input name="phoneNote" maxLength={200} className={input} placeholder="可先记录联系方式等" />
          </label>
        </form>
      </Modal>

      <Modal
        open={importOpen && canWrite}
        title="批量导入客户"
        description="CSV 预览后确认写入 · 单次最多 500 行"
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
            {importPreview && importPreview.summary.ok > 0 && csvText.trim() ? (
              <button type="button" className={btnBlue} onClick={handleCommitImport} disabled={pending}>
                {pending ? "导入中…" : `确认导入 ${importPreview.summary.ok} 条`}
              </button>
            ) : null}
          </>
        }
      >
        <p className={`${cardDesc} mb-3`}>
          支持选择 CSV 文件或直接粘贴。必填列：客户名称、邮箱、客户等级、客户类型；可选列：公司名称、国家、区域、客户来源、网址、备注。先预览校验，确认后再写入。
        </p>
        <div className="space-y-3">
          <label className="block">
            <span className={fieldLabel}>选择 CSV 文件</span>
            <input type="file" accept=".csv,text/csv" className={fileInput} onChange={handleFile} />
          </label>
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
                共 {importPreview.summary.total} 行 · 可导入 {importPreview.summary.ok} · 异常{" "}
                {importPreview.summary.error}
              </span>
            </div>
            <ul className="mt-2 max-h-72 divide-y divide-black/[0.04] overflow-auto">
              {importPreview.rows.map((row) => (
                <li key={`${row.line}-${row.name}`} className="flex items-start gap-3 py-2 text-[12px]">
                  <span className="w-10 shrink-0 tabular-nums text-zinc-400">#{row.line}</span>
                  <span className="min-w-0 flex-1 truncate text-zinc-700">
                    {row.name || "（空名称）"}
                  </span>
                  {row.status === "ok" ? (
                    <span className="shrink-0 text-emerald-600">可导入</span>
                  ) : (
                    <span className="shrink-0 text-rose-600">{row.errors.join("；")}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
