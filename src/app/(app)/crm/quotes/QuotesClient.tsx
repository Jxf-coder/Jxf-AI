"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type MouseEvent as ReactMouseEvent } from "react";

import {
  ChevronDown,
  Copy,
  Download,
  FilePlus2,
  FileSignature,
  History,
  Mail,
  Printer,
  Search,
  SlidersHorizontal,
  Stamp,
  Trash2,
  X,
} from "lucide-react";

import { ColumnResizeTable } from "@/components/ui/column-resize-table";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Pagination } from "@/components/ui/pagination";
import { RowActionMenu } from "@/components/ui/row-action-menu";
import { Select } from "@/components/ui/select";
import { TableSkeleton } from "@/components/ui/table-skeleton";
import { toast } from "@/components/ui/toast";
import { fitColumnWidths, useColumnResize, useColumnViewport } from "@/components/ui/use-column-resize";
import { EmptyState } from "@/components/knowledge/EmptyState";
import {
  actions,
  badge,
  badgeActive,
  btnBlue,
  card,
  headerRow,
  pageSubtitle,
  pageTitle,
  pageWrap,
  type Tone,
} from "@/components/knowledge/tokens";
import { tableStickyTd, tableStickyTh } from "@/components/knowledge/tokens";

import {
  convertQuoteToContract,
  duplicateQuote,
  markQuoteSent,
  updateQuoteStatus,
  type QuoteStatusAction,
} from "./actions";
import { ColumnSettingsModal } from "../accounts/ColumnSettingsModal";
import {
  QUOTE_COLUMNS,
  QUOTE_COLUMN_DEFINITIONS,
  useQuoteColumnSettings,
  type QuoteColumnKey,
} from "./columns";
import { QuoteAcceptModal } from "./QuoteAcceptModal";
import { QuoteHistoryModal } from "./QuoteHistoryModal";

export interface QuoteListFilters {
  q: string;
  status: string;
  /** 审批状态筛选：空 = 全部，pending = 待审批 */
  approval: string;
}

export interface QuoteListRow {
  id: string;
  code: string;
  quoteDate: string;
  validUntil: string;
  accountName: string;
  status: string;
  approvalStatus: string;
  confirmedOn: string;
  salesName: string;
  totalAmount: string;
  currency: string;
  revisionNo: number;
  inquiryRef: string;
  contractCode: string;
  contractId: string;
  sentTo: string;
}

const STATUS_META: { value: string; label: string; tone: Tone }[] = [
  { value: "draft", label: "草稿 / 待发送", tone: "muted" },
  { value: "sent", label: "已发送", tone: "blue" },
  { value: "accepted", label: "客户已确认", tone: "ok" },
  { value: "rejected", label: "客户拒绝", tone: "error" },
  { value: "expired", label: "已过期", tone: "warn" },
  { value: "converted", label: "已转合同", tone: "ok" },
  { value: "archived", label: "已作废", tone: "muted" },
];

const STATUS_LABEL = new Map(STATUS_META.map((item) => [item.value, item]));
const STATUS_TONE = new Map(STATUS_META.map((item) => [item.value, item.tone]));

/** 审批状态徽标：与业务状态并列展示，便于区分「未审批 / 待重审 / 已通过」 */
const APPROVAL_META: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "待提交审批", tone: "muted" },
  pending: { label: "审批中", tone: "warn" },
  approved: { label: "审批通过", tone: "ok" },
  rejected: { label: "已驳回", tone: "error" },
};

const CHECKBOX_COL_WIDTH = 44;
const ACTION_COL_WIDTH = 172;

/** 报价列最低宽度：列设置确认后按容器宽度重新铺满时使用 */
const quoteMinWidth = (key: QuoteColumnKey) =>
  QUOTE_COLUMNS.find((column) => column.key === key)?.minWidth ?? 64;
const ROW_MENU_WIDTH = 152;

const rowBtn =
  "whitespace-nowrap rounded-lg px-2.5 py-1 text-[12px] font-medium transition-all duration-150 active:scale-[0.98] disabled:opacity-40 disabled:active:scale-100";
const rowGhost = `${rowBtn} bg-apple-canvas text-zinc-700 hover:bg-apple-hover-tint`;
const rowMenuBtn =
  `${rowBtn} inline-flex items-center gap-1 bg-white text-zinc-700 shadow-[0_1px_2px_rgba(0,0,0,0.06)] ring-1 ring-inset ring-black/[0.06] hover:bg-apple-canvas`;
const barBtn =
  "inline-flex h-9 items-center gap-1.5 rounded-xl bg-apple-canvas px-3 text-[12px] font-medium text-zinc-700 transition-colors hover:bg-apple-hover-tint disabled:opacity-40";

const TD = "truncate px-3 py-2.5 text-[12px] text-zinc-700 tabular-nums";
/** 右侧固定操作列：与行悬停/选中同底色，发丝内阴影分隔 */
const STICKY_HEAD = `${tableStickyTh} text-right`;
const STICKY_CELL = `${tableStickyTd} px-2 py-2`;

interface RowAction {
  key: string;
  label: string;
  onSelect: () => void;
  tone?: "danger";
}

interface ConfirmState {
  kind: "status" | "bulk-archive" | "convert" | "mark-sent";
  quote: QuoteListRow | null;
  action: QuoteStatusAction;
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  ids?: string[];
}

function formatAmount(value: string): string {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return "0.00";
  }
  return parsed.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function QuotesClient({
  quotes,
  filters,
  counts,
  total,
  page,
  pageSize,
  canWrite,
  canExport,
  isL1,
}: {
  quotes: QuoteListRow[];
  filters: QuoteListFilters;
  counts: Record<string, number>;
  total: number;
  page: number;
  pageSize: number;
  canWrite: boolean;
  canPrice: boolean;
  canFx: boolean;
  canExport: boolean;
  /** L1 可绕过审批直接发送；其他等级必须审批通过 */
  isL1: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [draft, setDraft] = useState<QuoteListFilters>(filters);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [rowMenu, setRowMenu] = useState<{
    quoteId: string;
    top: number;
    left: number;
    items: RowAction[];
  } | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [acceptTarget, setAcceptTarget] = useState<QuoteListRow | null>(null);
  const [historyTarget, setHistoryTarget] = useState<QuoteListRow | null>(null);

  const columnState = useQuoteColumnSettings();
  const shownColumns = columnState.settings
    .filter((item) => item.visible)
    .map((item) => ({
      ...item,
      label: QUOTE_COLUMNS.find((column) => column.key === item.key)?.label ?? item.key,
    }));
  const tableMinWidth =
    shownColumns.reduce((sum, column) => sum + column.width, 0) +
    (canWrite ? CHECKBOX_COL_WIDTH : 0) +
    ACTION_COL_WIDTH;
  const startResize = useColumnResize(
    columnState.settings,
    columnState.setSettings,
    columnState.clampWidth,
  );
  const tableViewport = useColumnViewport<HTMLDivElement>();
  const availableWidth = Math.max(
    0,
    tableViewport.width - (canWrite ? CHECKBOX_COL_WIDTH : 0) - ACTION_COL_WIDTH,
  );

  // 首屏与容器变化时把可见列铺满容器；列数太多、最低宽度放不下时才出现横向滚动条
  useEffect(() => {
    if (!columnState.ready || availableWidth <= 0) {
      return;
    }
    columnState.setSettings((current) => fitColumnWidths(current, availableWidth, quoteMinWidth));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columnState.ready, availableWidth]);

  useEffect(() => {
    setDraft(filters);
  }, [filters]);

  useEffect(() => {
    setSelected(new Set());
  }, [quotes]);

  // 行内菜单是 fixed 定位：滚动、缩放或点到别处即收起
  useEffect(() => {
    if (!rowMenu) {
      return;
    }
    function onPointerDown(event: MouseEvent) {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-row-menu]")) {
        return;
      }
      setRowMenu(null);
    }
    function onViewportChange() {
      setRowMenu(null);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setRowMenu(null);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
    };
  }, [rowMenu]);

  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const selectedQuotes = quotes.filter((quote) => selected.has(quote.id));
  const selectedOne = selectedQuotes.length === 1 ? selectedQuotes[0] : null;

  function exportHref(): string {
    const params = new URLSearchParams({ mode: "quotes" });
    if (filters.q.trim()) {
      params.set("q", filters.q.trim());
    }
    if (filters.status) {
      params.set("status", filters.status);
    }
    return `/api/crm/quotes/export?${params.toString()}`;
  }

  function buildHref(source: QuoteListFilters, nextPage: number): string {
    const params = new URLSearchParams();
    if (source.q.trim()) {
      params.set("q", source.q.trim());
    }
    if (source.status) {
      params.set("status", source.status);
    }
    if (source.approval) {
      params.set("approval", source.approval);
    }
    if (nextPage > 1) {
      params.set("page", String(nextPage));
    }
    const query = params.toString();
    return query ? `/crm/quotes?${query}` : "/crm/quotes";
  }

  function selectStatus(status: string) {
    router.push(buildHref({ ...filters, status }, 1));
  }

  function toggleAll() {
    setSelected((current) => {
      if (current.size === quotes.length) {
        return new Set();
      }
      return new Set(quotes.map((quote) => quote.id));
    });
  }

  function toggleOne(id: string) {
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

  function openNewQuote() {
    router.push("/crm/quotes/new");
  }

  function openQuoteEditor(quoteId: string) {
    router.push(`/crm/quotes/${quoteId}/edit`);
  }

  function openPrint(quote: QuoteListRow) {
    window.open(`/crm/quotes/${quote.id}/print`, "_blank", "noopener,noreferrer");
  }

  function askStatus(quote: QuoteListRow, action: QuoteStatusAction) {
    const copy: Record<QuoteStatusAction, { title: string; description: string; label: string; danger?: boolean }> = {
      reject: {
        title: "标记客户拒绝",
        description: `「${quote.code}」将标记为客户拒绝，可稍后复制重新报价。`,
        label: "标记拒绝",
        danger: true,
      },
      expire: {
        title: "标记过期",
        description: `「${quote.code}」将标记为已过期。`,
        label: "标记过期",
      },
      archive: {
        title: "作废报价",
        description: `「${quote.code}」作废后不再参与统计，历史版本仍保留。`,
        label: "确认作废",
        danger: true,
      },
    };
    const item = copy[action];
    setConfirmState({
      kind: "status",
      quote,
      action,
      title: item.title,
      description: item.description,
      confirmLabel: item.label,
      danger: item.danger,
    });
  }

  function askMarkSent(quote: QuoteListRow) {
    setConfirmState({
      kind: "mark-sent",
      quote,
      action: "archive",
      title: "标记为已发送",
      description: `「${quote.code}」将直接标记为已发送（不通过系统发信，不记录发件邮箱与正文）。适用于已在系统外发送的情况。`,
      confirmLabel: "标记已发送",
    });
  }

  function askConvert(quote: QuoteListRow) {
    setConfirmState({
      kind: "convert",
      quote,
      action: "archive",
      title: "转合同",
      description: `「${quote.code}」将标记为已转合同，并预占一个合同编号。合同模块上线后可据此回填正式合同。`,
      confirmLabel: "确认转合同",
    });
  }

  function askBulkArchive() {
    if (selectedQuotes.length === 0) {
      return;
    }
    setConfirmState({
      kind: "bulk-archive",
      quote: null,
      action: "archive",
      title: "批量作废报价",
      description: `将作废选中的 ${selectedQuotes.length} 张报价单，历史版本仍保留。`,
      confirmLabel: "确认作废",
      danger: true,
      ids: selectedQuotes.map((quote) => quote.id),
    });
  }

  function runConfirm() {
    const target = confirmState;
    if (!target) {
      return;
    }
    startTransition(async () => {
      if (target.kind === "bulk-archive") {
        const ids = target.ids ?? [];
        const failures: string[] = [];
        for (const id of ids) {
          const result = await updateQuoteStatus(id, "archive");
          if (!result.ok) {
            failures.push(result.message);
          }
        }
        if (failures.length > 0) {
          toast(`${failures.length} 张作废失败：${failures[0]}`, "error");
        } else {
          toast(`已作废 ${ids.length} 张报价单`);
        }
        setSelected(new Set());
      } else if (target.kind === "convert" && target.quote) {
        const result = await convertQuoteToContract(target.quote.id);
        toast(result.message, result.ok ? "success" : "error");
        if (result.ok) {
          setSelected(new Set());
        }
      } else if (target.kind === "mark-sent" && target.quote) {
        const result = await markQuoteSent(target.quote.id);
        toast(result.message, result.ok ? "success" : "error");
      } else if (target.quote) {
        const result = await updateQuoteStatus(target.quote.id, target.action);
        toast(result.message, result.ok ? "success" : "error");
      }
      setConfirmState(null);
      router.refresh();
    });
  }

  function runDuplicate(quoteId: string) {
    startTransition(async () => {
      const result = await duplicateQuote(quoteId);
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setSelected(new Set());
        router.refresh();
      }
    });
  }

  function toggleRowMenu(quote: QuoteListRow, items: RowAction[], event: ReactMouseEvent<HTMLButtonElement>) {
    if (rowMenu?.quoteId === quote.id) {
      setRowMenu(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const estimated = 12 + items.length * 30;
    const top =
      rect.bottom + 6 + estimated > window.innerHeight
        ? Math.max(8, rect.top - estimated - 6)
        : rect.bottom + 6;
    const left = Math.max(
      8,
      Math.min(rect.right - ROW_MENU_WIDTH, window.innerWidth - ROW_MENU_WIDTH - 8),
    );
    setRowMenu({ quoteId: quote.id, top, left, items });
  }

  /** 未审批报价单（L1 除外）不允许直接发送邮件；通过后与编辑页一致，跳转写邮件页 */
  function requestSend(quote: QuoteListRow) {
    if (quote.approvalStatus !== "approved" && !isL1) {
      toast("报价单尚未通过审批，请先提交审批并通过后再发送（L1 可直接发送）", "error");
      return;
    }
    window.open(`/crm/mail/compose?quoteId=${quote.id}`, "_blank", "noopener,noreferrer");
  }

  /** 未审批时也不允许通过「标记已发送」绕过审批流程 */
  function requestMarkSent(quote: QuoteListRow) {
    if (quote.approvalStatus !== "approved" && !isL1) {
      toast("报价单尚未通过审批，不能标记为已发送（L1 除外）", "error");
      return;
    }
    askMarkSent(quote);
  }

  function rowActions(quote: QuoteListRow): RowAction[] {
    if (!canWrite) {
      return [
        { key: "print", label: "预览 / 打印", onSelect: () => openPrint(quote) },
        { key: "history", label: "版本历史", onSelect: () => setHistoryTarget(quote) },
      ];
    }
    const items: RowAction[] = [];
    if (quote.status === "draft" || quote.status === "sent") {
      items.push({
        key: "send",
        label: quote.status === "draft" ? "发送报价邮件" : "重新发送邮件",
        onSelect: () => requestSend(quote),
      });
    }
    if (quote.status === "draft") {
      items.push({
        key: "mark-sent",
        label: "标记为已发送（未发邮件）",
        onSelect: () => requestMarkSent(quote),
      });
    }
    if (quote.status === "sent") {
      items.push({ key: "accept", label: "登记客户确认", onSelect: () => setAcceptTarget(quote) });
    }
    if (quote.status === "accepted") {
      items.push({ key: "convert", label: "转合同", onSelect: () => askConvert(quote) });
    }
    if (quote.status === "converted" && quote.contractCode) {
      items.push({
        key: "contract",
        label: "打开合同",
        onSelect: () =>
          window.open(`/crm/contracts?q=${encodeURIComponent(quote.contractCode)}`, "_blank", "noopener,noreferrer"),
      });
    }
    if (quote.status !== "archived") {
      items.push({ key: "edit", label: "编辑报价", onSelect: () => openQuoteEditor(quote.id) });
    }
    items.push({ key: "print", label: "预览 / 打印", onSelect: () => openPrint(quote) });
    if (quote.status === "sent") {
      items.push({ key: "reject", label: "标记拒绝", onSelect: () => askStatus(quote, "reject") });
      items.push({ key: "expire", label: "标记过期", onSelect: () => askStatus(quote, "expire") });
    }
    items.push({ key: "duplicate", label: "复制为新报价", onSelect: () => runDuplicate(quote.id) });
    items.push({ key: "history", label: "版本历史", onSelect: () => setHistoryTarget(quote) });
    if (quote.status !== "archived" && quote.status !== "converted") {
      items.push({
        key: "archive",
        label: "作废",
        tone: "danger",
        onSelect: () => askStatus(quote, "archive"),
      });
    }
    return items;
  }

  function renderCell(quote: QuoteListRow, key: QuoteColumnKey) {
    switch (key) {
      case "code":
        return (
          <div className="flex min-w-0 items-center gap-1.5">
            {canWrite && quote.status !== "archived" ? (
              <button
                type="button"
                onClick={() => openQuoteEditor(quote.id)}
                className="truncate text-left text-[13px] font-semibold text-zinc-900 transition-colors hover:text-apple-blue"
                title={quote.code}
              >
                {quote.code}
              </button>
            ) : (
              <span className="truncate text-[13px] font-semibold text-zinc-900">{quote.code}</span>
            )}
            {quote.revisionNo > 1 ? (
              <span className="shrink-0 rounded-full bg-black/[0.04] px-1.5 py-0.5 text-[10px] text-zinc-500">
                V{quote.revisionNo}
              </span>
            ) : null}
          </div>
        );
      case "quoteDate":
        return <span className="tabular-nums">{quote.quoteDate || "—"}</span>;
      case "validUntil":
        return <span className="tabular-nums">{quote.validUntil || "—"}</span>;
      case "accountName":
        return <span title={quote.accountName}>{quote.accountName || "—"}</span>;
      case "status": {
        const metaRow = STATUS_LABEL.get(quote.status);
        const approval = APPROVAL_META[quote.approvalStatus] ?? APPROVAL_META.draft;
        return (
          <span className="flex flex-wrap items-center gap-1">
            <span className={badge(STATUS_TONE.get(quote.status) ?? "muted")}>
              {metaRow?.label ?? quote.status}
            </span>
            <span className={badge(approval.tone)}>{approval.label}</span>
          </span>
        );
      }
      case "confirmedOn":
        return <span className="tabular-nums">{quote.confirmedOn || "—"}</span>;
      case "salesName":
        return quote.salesName || "—";
      case "totalAmount":
        return (
          <span className="tabular-nums text-zinc-900" title={`${quote.currency} ${quote.totalAmount}`}>
            {formatAmount(quote.totalAmount)}
          </span>
        );
      case "currency":
        return quote.currency || "—";
      case "revisionNo":
        return <span className="tabular-nums">V{quote.revisionNo}</span>;
      case "inquiryRef":
        return <span title={quote.inquiryRef}>{quote.inquiryRef || "—"}</span>;
      case "contractCode":
        return <span title={quote.contractCode}>{quote.contractCode || "—"}</span>;
      case "sentTo":
        return <span title={quote.sentTo}>{quote.sentTo || "—"}</span>;
      default:
        return null;
    }
  }

  return (
    <section className={pageWrap}>
      <div className={headerRow}>
        <div>
          <h1 className={pageTitle}>出口报价单</h1>
          <p className={pageSubtitle}>
            报价单按状态推进：草稿 → 审批 → 已发送 → 客户确认 → 转合同。未审批单据（L1 除外）不能发送邮件；审批后修改会自动重置审批。
          </p>
        </div>
        <div className={actions}>
          <span className={`${badge("muted")} tabular-nums`}>共 {total} 张</span>
          {canWrite ? (
            <button type="button" className={btnBlue} onClick={openNewQuote}>
              <FilePlus2 className="h-4 w-4" />
              新建报价
            </button>
          ) : null}
        </div>
      </div>

      <div className="mt-4 flex flex-col gap-4 lg:flex-row">
        <aside className="w-full shrink-0 lg:w-[196px]">
          <div className={`${card} !mb-0 !p-2 grid grid-cols-2 gap-1 lg:block`}>
            <button
              type="button"
              onClick={() => selectStatus("")}
              className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-[13px] transition-colors ${
                filters.status === ""
                  ? "bg-apple-blue-soft font-semibold text-apple-blue"
                  : "text-zinc-600 hover:bg-apple-canvas hover:text-zinc-900"
              }`}
            >
              <span>全部报价单</span>
              <span className="text-[11px] tabular-nums">{total}</span>
            </button>
            {STATUS_META.map((item) => (
              <button
                key={item.value}
                type="button"
                onClick={() => selectStatus(item.value)}
                className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-[13px] transition-colors ${
                  filters.status === item.value
                    ? "bg-apple-blue-soft font-semibold text-apple-blue"
                    : "text-zinc-600 hover:bg-apple-canvas hover:text-zinc-900"
                }`}
              >
                <span className="truncate">{item.label}</span>
                <span className="text-[11px] tabular-nums">{counts[item.value] ?? 0}</span>
              </button>
            ))}
          </div>
        </aside>

        <div className="min-w-0 flex-1">
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              router.push(buildHref(draft, 1));
            }}
          >
            <div className="relative">
              <input
                className="ui-control w-56 pr-7"
                value={draft.q}
                maxLength={60}
                placeholder="报价单号 / 客户 / 询价单号"
                onChange={(event) => setDraft((current) => ({ ...current, q: event.target.value }))}
              />
              {draft.q ? (
                <button
                  type="button"
                  aria-label="清空搜索内容"
                  title="清空"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-zinc-400 transition-colors hover:text-zinc-700"
                  onClick={() => setDraft((current) => ({ ...current, q: "" }))}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
            <Select
              className="w-32"
              value={draft.status}
              onValueChange={(value) => setDraft((current) => ({ ...current, status: value }))}
              options={[
                { value: "", label: "全部状态" },
                ...STATUS_META.map((item) => ({ value: item.value, label: item.label })),
              ]}
            />
            <Select
              className="w-36"
              value={draft.approval}
              onValueChange={(value) => setDraft((current) => ({ ...current, approval: value }))}
              options={[
                { value: "", label: "全部审批状态" },
                { value: "pending", label: "待审批" },
                { value: "approved", label: "审批通过" },
                { value: "rejected", label: "已驳回" },
                { value: "draft", label: "待提交审批" },
              ]}
            />
            <button
              type="submit"
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-apple-blue px-3.5 text-[12px] font-medium text-white transition-colors hover:bg-apple-blue-hover"
            >
              <Search className="h-3.5 w-3.5" />
              搜索
            </button>

            <div className="ml-auto flex flex-wrap items-center gap-2">
              {selected.size > 0 ? (
                <div className="flex flex-wrap items-center gap-2 animate-[fade-in_0.18s_ease] motion-reduce:animate-none">
                  <span className={`${badgeActive} tabular-nums`}>已选 {selected.size}</span>
                  {canWrite ? (
                    <>
                      <button
                        type="button"
                        className={barBtn}
                        disabled={pending || selected.size !== 1}
                        onClick={() => {
                          if (selectedOne) {
                            runDuplicate(selectedOne.id);
                          }
                        }}
                      >
                        <Copy className="h-3.5 w-3.5" />
                        复制
                      </button>
                      <button
                        type="button"
                        className={barBtn}
                        disabled={
                          pending ||
                          !selectedOne ||
                          (selectedOne.status !== "draft" && selectedOne.status !== "sent")
                        }
                        onClick={() => {
                          if (selectedOne) {
                            requestSend(selectedOne);
                          }
                        }}
                      >
                        <Mail className="h-3.5 w-3.5" />
                        发送邮件
                      </button>
                      <button
                        type="button"
                        className={barBtn}
                        disabled={pending || !selectedOne || selectedOne.status !== "draft"}
                        onClick={() => {
                          if (selectedOne) {
                            requestMarkSent(selectedOne);
                          }
                        }}
                        title="已在系统外发送时使用，不会发出邮件"
                      >
                        <Stamp className="h-3.5 w-3.5" />
                        标记已发送
                      </button>
                      <button
                        type="button"
                        className={barBtn}
                        disabled={pending || !selectedOne || selectedOne.status !== "sent"}
                        onClick={() => {
                          if (selectedOne) {
                            setAcceptTarget(selectedOne);
                          }
                        }}
                      >
                        <Stamp className="h-3.5 w-3.5" />
                        客户确认
                      </button>
                      <button
                        type="button"
                        className={barBtn}
                        disabled={pending || !selectedOne || selectedOne.status !== "accepted"}
                        onClick={() => {
                          if (selectedOne) {
                            askConvert(selectedOne);
                          }
                        }}
                      >
                        <FileSignature className="h-3.5 w-3.5" />
                        转合同
                      </button>
                      <button
                        type="button"
                        className={barBtn}
                        disabled={!selectedOne}
                        onClick={() => {
                          if (selectedOne) {
                            setHistoryTarget(selectedOne);
                          }
                        }}
                      >
                        <History className="h-3.5 w-3.5" />
                        版本
                      </button>
                      <button
                        type="button"
                        className={barBtn}
                        disabled={!selectedOne}
                        onClick={() => {
                          if (selectedOne) {
                            openPrint(selectedOne);
                          }
                        }}
                      >
                        <Printer className="h-3.5 w-3.5" />
                        PDF打印
                      </button>
                      <button
                        type="button"
                        className="inline-flex items-center gap-1.5 rounded-xl bg-rose-50 px-3 py-1.5 text-[12px] font-medium text-rose-600 transition-colors hover:bg-rose-100 disabled:opacity-40"
                        disabled={pending}
                        onClick={askBulkArchive}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        批量作废
                      </button>
                    </>
                  ) : null}
                </div>
              ) : null}
              {canExport ? (
                <a href={exportHref()} className={barBtn}>
                  <Download className="h-3.5 w-3.5" />
                  导出 CSV
                </a>
              ) : null}
              <button type="button" className={barBtn} onClick={() => setColumnsOpen(true)}>
                <SlidersHorizontal className="h-3.5 w-3.5" />
                列显示设置
              </button>
            </div>
          </form>

          <section className={`${card} mt-3`}>
            {!columnState.ready ? (
              <TableSkeleton rows={8} columns={6} barWidths="full" rowClassName="py-3.5" />
            ) : (
              <div className="animate-[fade-in_0.2s_ease] motion-reduce:animate-none">
                {quotes.length === 0 ? (
                  <EmptyState>
                    {filters.q || filters.status
                      ? "没有符合当前筛选条件的报价单，换个条件再试。"
                      : "还没有报价单。点右上角「新建报价」开始。"}
                  </EmptyState>
                ) : (
                <ColumnResizeTable
                  columns={shownColumns}
                  rows={quotes}
                  rowKey={(quote) => quote.id}
                  renderCell={(quote, column) => renderCell(quote, column.key)}
                  onResize={startResize}
                  viewportRef={tableViewport.ref}
                  minWidth={tableMinWidth}
                  cellClassName={TD}
                  rowClassName={(quote) =>
                    `group border-b border-black/[0.04] last:border-0 transition-colors ${
                      selected.has(quote.id) ? "bg-apple-blue-soft/40" : "hover:bg-apple-hover-tint"
                    }`
                  }
                  leading={
                    canWrite
                      ? {
                          width: CHECKBOX_COL_WIDTH,
                          headClassName: "px-2 text-center",
                          cellClassName: "px-2 py-2.5 text-center",
                          head: (
                            <input
                              type="checkbox"
                              aria-label="全选本页报价"
                              className="h-3.5 w-3.5 rounded border-zinc-300 accent-apple-blue"
                              checked={quotes.length > 0 && selected.size === quotes.length}
                              onChange={toggleAll}
                            />
                          ),
                          render: (quote) => (
                            <input
                              type="checkbox"
                              aria-label={`选择报价 ${quote.code}`}
                              className="h-3.5 w-3.5 rounded border-zinc-300 accent-apple-blue"
                              checked={selected.has(quote.id)}
                              onChange={() => toggleOne(quote.id)}
                            />
                          ),
                        }
                      : undefined
                  }
                  action={{
                    width: ACTION_COL_WIDTH,
                    headClassName: STICKY_HEAD,
                    cellClassName: (quote) =>
                      `${STICKY_CELL} ${selected.has(quote.id) ? "!bg-apple-blue-soft/40" : ""}`,
                    render: (quote) => {
                      const items = rowActions(quote);
                      const canEdit = canWrite && quote.status !== "archived";
                      return (
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            className={rowGhost}
                            disabled={!canEdit}
                            onClick={() => openQuoteEditor(quote.id)}
                          >
                            编辑
                          </button>
                          <button
                            type="button"
                            className={rowGhost}
                            onClick={() => openPrint(quote)}
                          >
                            预览
                          </button>
                          <button
                            type="button"
                            data-row-menu
                            className={rowMenuBtn}
                            onClick={(event) => toggleRowMenu(quote, items, event)}
                            aria-haspopup="menu"
                            aria-expanded={rowMenu?.quoteId === quote.id}
                          >
                            更多
                            <ChevronDown className="h-3 w-3" />
                          </button>
                        </div>
                      );
                    },
                  }}
                />
                )}

                <Pagination
                  page={page}
                  pageCount={pageCount}
                  summary={`共 ${total} 条`}
                  extra={selected.size > 0 ? `已选 ${selected.size} 条` : undefined}
                  bordered
                  pending={pending}
                  className="mt-4"
                  onPrev={() => router.push(buildHref(filters, page - 1))}
                  onNext={() => router.push(buildHref(filters, page + 1))}
                />
              </div>
            )}
          </section>
        </div>
      </div>

      {rowMenu ? (
        <RowActionMenu
          top={rowMenu.top}
          left={rowMenu.left}
          width={ROW_MENU_WIDTH}
          items={rowMenu.items}
          onClose={() => setRowMenu(null)}
        />
      ) : null}

      <ColumnSettingsModal
        open={columnsOpen}
        columns={columnState.settings}
        definitions={QUOTE_COLUMN_DEFINITIONS}
        onClose={() => setColumnsOpen(false)}
        onConfirm={(next) => {
          columnState.setSettings(fitColumnWidths(next, availableWidth, quoteMinWidth));
          setColumnsOpen(false);
        }}
      />

      <QuoteAcceptModal
        open={acceptTarget !== null}
        quoteId={acceptTarget?.id ?? ""}
        quoteCode={acceptTarget?.code ?? ""}
        onClose={() => setAcceptTarget(null)}
        onAccepted={() => {
          setAcceptTarget(null);
          setSelected(new Set());
          router.refresh();
        }}
      />

      <QuoteHistoryModal
        open={historyTarget !== null}
        quoteId={historyTarget?.id ?? ""}
        quoteCode={historyTarget?.code ?? ""}
        onClose={() => setHistoryTarget(null)}
      />

      <ConfirmDialog
        open={confirmState !== null}
        title={confirmState?.title ?? ""}
        description={confirmState?.description}
        confirmLabel={confirmState?.confirmLabel}
        danger={confirmState?.danger}
        pending={pending}
        onCancel={() => {
          if (!pending) {
            setConfirmState(null);
          }
        }}
        onConfirm={runConfirm}
      />
    </section>
  );
}
