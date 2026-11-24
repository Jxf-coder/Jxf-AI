"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type MouseEvent as ReactMouseEvent } from "react";

import {
  CheckCircle2,
  ChevronDown,
  Download,
  FilePlus2,
  PackageCheck,
  Paperclip,
  PencilLine,
  Printer,
  Search,
  Send,
  Ship,
  Trash2,
  X,
} from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import {
  actions,
  badge,
  badgeActive,
  btnBlue,
  btnGhost,
  card,
  emptyState,
  headerRow,
  input,
  meta,
  pageSubtitle,
  pageTitle,
  pageWrap,
  type Tone,
} from "@/components/knowledge/tokens";
import { tableStickyTd, tableStickyTh } from "@/components/knowledge/tokens";

import { deleteContract, duplicateContract, updateContractStatus, type ContractStatusAction } from "./actions";
import { ColumnSettingsModal } from "../accounts/ColumnSettingsModal";
import { fitColumnWidths, useColumnResize, useColumnViewport } from "@/components/ui/use-column-resize";
import { CONTRACT_COLUMN_DEFINITIONS, useContractColumnSettings } from "./columns";
import { ContractEditorDrawer } from "./ContractEditorDrawer";
import { ContractShipmentModal } from "./ContractShipmentModal";

export interface ContractListFilters {
  q: string;
  status: string;
  execution: string;
  dateFrom: string;
  dateTo: string;
  account: string;
  contractCode: string;
  exporter: string;
  product: string;
  hsCode: string;
}

export interface ContractListRow {
  id: string;
  code: string;
  contractDate: string;
  accountName: string;
  quoteCode: string;
  status: string;
  executionStatus: string;
  salesName: string;
  totalAmount: string;
  currency: string;
  latestShipDate: string;
  approvedAt: string;
  exporter: string;
  shippingDeadline: string;
  portDestination: string;
  attachmentCount: number;
  approvalInfo: string;
}

const STATUS_META: { value: string; label: string; tone: Tone }[] = [
  { value: "draft", label: "草稿", tone: "muted" },
  { value: "revising", label: "修改中", tone: "warn" },
  { value: "pending_approval", label: "待审批", tone: "warn" },
  { value: "approved", label: "已审批", tone: "blue" },
  { value: "rejected", label: "审批退回", tone: "error" },
  { value: "shipping", label: "出货中", tone: "blue" },
  { value: "completed", label: "已完成", tone: "ok" },
  { value: "cancelled", label: "作废", tone: "error" },
  { value: "archived", label: "已归档", tone: "muted" },
];

const FILTER_STATUSES: { value: string; label: string }[] = [
  { value: "draft", label: "草稿" },
  { value: "revising", label: "修改中" },
  { value: "pending_approval", label: "待审批" },
  { value: "approved_group", label: "已审批或无需审核" },
  { value: "rejected", label: "审批退回" },
  { value: "cancelled", label: "作废" },
  { value: "archived", label: "已归档" },
];

const STATUS_LABEL = new Map(STATUS_META.map((item) => [item.value, item]));
const STATUS_TONE = new Map(STATUS_META.map((item) => [item.value, item.tone]));

const EXECUTION_META: { value: string; label: string; tone: Tone }[] = [
  { value: "not_started", label: "未执行", tone: "muted" },
  { value: "partial", label: "部分出运", tone: "warn" },
  { value: "completed", label: "出运完成", tone: "ok" },
];
const EXECUTION_LABEL = new Map(EXECUTION_META.map((item) => [item.value, item]));
const EXECUTION_TONE = new Map(EXECUTION_META.map((item) => [item.value, item.tone]));

const CHECKBOX_COL_WIDTH = 44;
const ACTION_COL_WIDTH = 172;

/** 合同列最低宽度：列设置确认与首屏铺满时使用 */
const contractMinWidth = (key: string) =>
  CONTRACT_COLUMN_DEFINITIONS.find((item) => item.key === key)?.minWidth ?? 64;
const ROW_MENU_WIDTH = 156;

const rowBtn =
  "whitespace-nowrap rounded-lg px-2.5 py-1 text-[12px] font-medium transition-all duration-150 active:scale-[0.98] disabled:opacity-40 disabled:active:scale-100";
const rowGhost = `${rowBtn} bg-apple-canvas text-zinc-700 hover:bg-apple-hover-tint`;
const rowGhostActive = `${rowBtn} bg-apple-blue-soft text-apple-blue`;
const rowMenuBtn =
  `${rowBtn} inline-flex items-center gap-1 bg-white text-zinc-700 shadow-[0_1px_2px_rgba(0,0,0,0.06)] ring-1 ring-inset ring-black/[0.06] hover:bg-apple-canvas`;

const TH =
  "whitespace-nowrap px-3 py-2.5 text-left text-[10.5px] font-semibold uppercase tracking-[0.08em] text-zinc-400";
const TD = "truncate px-3 py-2.5 text-[12px] text-zinc-700 tabular-nums";
/** 右侧固定操作列：与行悬停/选中同底色，发丝内阴影分隔 */
const STICKY_HEAD = `${TH} ${tableStickyTh} text-right`;
const STICKY_CELL = `${tableStickyTd} px-2 py-2`;

interface RowAction {
  key: string;
  label: string;
  onSelect: () => void;
  tone?: "danger";
}

interface ConfirmState {
  contract: ContractListRow;
  action: ContractStatusAction;
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
}

function formatAmount(value: string): string {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return "0.00";
  }
  return parsed.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function ContractsClient({
  contracts,
  filters,
  counts,
  executionCounts,
  total,
  page,
  pageSize,
  canWrite,
  canApprove,
  canExport,
}: {
  contracts: ContractListRow[];
  filters: ContractListFilters;
  counts: Record<string, number>;
  executionCounts: Record<string, number>;
  total: number;
  page: number;
  pageSize: number;
  canWrite: boolean;
  canApprove: boolean;
  canExport: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [draft, setDraft] = useState<ContractListFilters>(filters);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editor, setEditor] = useState<{ open: boolean; contractId: string | null }>({
    open: false,
    contractId: null,
  });
  const [rowMenu, setRowMenu] = useState<{
    contractId: string;
    top: number;
    left: number;
    items: RowAction[];
  } | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [shipmentTarget, setShipmentTarget] = useState<ContractListRow | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const columnState = useContractColumnSettings();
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

  // 首屏与容器变化时按容器宽度铺满可见列，放不下才出现横向滚动条
  useEffect(() => {
    if (!columnState.ready || availableWidth <= 0) {
      return;
    }
    columnState.setSettings((current) => fitColumnWidths(current, availableWidth, contractMinWidth));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columnState.ready, availableWidth]);

  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const selectedOne = contracts.filter((item) => selected.has(item.id));
  const selectedContract = selectedOne.length === 1 ? selectedOne[0] : null;

  useEffect(() => {
    setDraft(filters);
  }, [filters]);

  useEffect(() => {
    setSelected(new Set());
  }, [contracts]);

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

  function buildHref(source: ContractListFilters, nextPage: number): string {
    const params = new URLSearchParams();
    if (source.q.trim()) {
      params.set("q", source.q.trim());
    }
    if (source.status) {
      params.set("status", source.status);
    }
    if (source.execution) {
      params.set("execution", source.execution);
    }
    if (source.dateFrom) {
      params.set("dateFrom", source.dateFrom);
    }
    if (source.dateTo) {
      params.set("dateTo", source.dateTo);
    }
    if (source.account.trim()) {
      params.set("account", source.account.trim());
    }
    if (source.contractCode.trim()) {
      params.set("contractCode", source.contractCode.trim());
    }
    if (source.exporter.trim()) {
      params.set("exporter", source.exporter.trim());
    }
    if (source.product.trim()) {
      params.set("product", source.product.trim());
    }
    if (source.hsCode.trim()) {
      params.set("hsCode", source.hsCode.trim());
    }
    if (nextPage > 1) {
      params.set("page", String(nextPage));
    }
    const query = params.toString();
    return query ? `/crm/contracts?${query}` : "/crm/contracts";
  }

  function openEditor(contractId: string | null) {
    setEditor({ open: true, contractId });
  }

  function openPrint(contract: ContractListRow) {
    window.open(`/crm/contracts/${contract.id}/print`, "_blank", "noopener,noreferrer");
  }

  function askStatus(contract: ContractListRow, action: ContractStatusAction) {
    setRejectReason("");
    const copy: Record<ContractStatusAction, { title: string; description: string; label: string; danger?: boolean }> = {
      submit: {
        title: "提交合同审批",
        description: `「${contract.code}」提交后进入待审批，审批通过前不能出货。`,
        label: "确认提交",
      },
      approve: {
        title: "审批通过",
        description: `审批通过后「${contract.code}」进入已审批，可登记出货。`,
        label: "确认通过",
      },
      reject: {
        title: "审批退回",
        description: `「${contract.code}」将退回修改中，业务员可修改后重新提交。请填写退回原因，业务员会在合同里看到。`,
        label: "确认退回",
        danger: true,
      },
      reopen: {
        title: "进入修改",
        description: `「${contract.code}」将回到修改中，修改后需要重新提交审批。`,
        label: "确认修改",
      },
      ship: {
        title: "进入出货",
        description: `「${contract.code}」将进入出货中，后续可登记出货与应收。`,
        label: "确认出货",
      },
      complete: {
        title: "完成合同",
        description: `「${contract.code}」将标记为已完成。`,
        label: "确认完成",
      },
      cancel: {
        title: "取消合同",
        description: `「${contract.code}」将标记为已取消，历史数据保留。`,
        label: "确认取消",
        danger: true,
      },
      archive: {
        title: "归档合同",
        description: `「${contract.code}」归档后不再参与列表统计。`,
        label: "确认归档",
      },
    };
    const item = copy[action];
    setConfirmState({
      contract,
      action,
      title: item.title,
      description: item.description,
      confirmLabel: item.label,
      danger: item.danger,
    });
  }

  function runConfirm() {
    const target = confirmState;
    if (!target) {
      return;
    }
    const reason = target.action === "reject" ? rejectReason.trim() : "";
    if (target.action === "reject" && !reason) {
      toast("请填写退回原因", "error");
      return;
    }
    startTransition(async () => {
      const result = await updateContractStatus(target.contract.id, target.action, reason);
      toast(result.message, result.ok ? "success" : "error");
      setConfirmState(null);
      router.refresh();
    });
  }

  function runDuplicate(contract: ContractListRow) {
    startTransition(async () => {
      const result = await duplicateContract(contract.id);
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    });
  }

  function runDelete(contract: ContractListRow) {
    startTransition(async () => {
      const result = await deleteContract(contract.id);
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    });
  }

  function rowActions(contract: ContractListRow): RowAction[] {
    const items: RowAction[] = [];
    items.push({ key: "view", label: "查看详情", onSelect: () => openEditor(contract.id) });
    const editable = ["draft", "rejected", "revising"].includes(contract.status);
    if (canWrite && editable) {
      items.push({ key: "edit", label: "编辑合同", onSelect: () => openEditor(contract.id) });
    }
    items.push({ key: "print", label: "预览 / 打印", onSelect: () => openPrint(contract) });
    if (canWrite && (contract.status === "approved" || contract.status === "shipping")) {
      items.push({ key: "shipment", label: "登记出货", onSelect: () => setShipmentTarget(contract) });
    }
    if (canWrite && editable) {
      items.push({ key: "submit", label: "提交审批", onSelect: () => askStatus(contract, "submit") });
    }
    if (canApprove && contract.status === "pending_approval") {
      items.push({ key: "approve", label: "审批通过", onSelect: () => askStatus(contract, "approve") });
      items.push({ key: "reject", label: "审批退回", tone: "danger", onSelect: () => askStatus(contract, "reject") });
    }
    if (canWrite && contract.status === "approved") {
      items.push({ key: "ship", label: "进入出货", onSelect: () => askStatus(contract, "ship") });
    }
    if (canWrite && (contract.status === "approved" || contract.status === "shipping")) {
      items.push({ key: "reopen", label: "进入修改", onSelect: () => askStatus(contract, "reopen") });
    }
    if (canWrite && contract.status === "shipping") {
      items.push({ key: "complete", label: "完成合同", onSelect: () => askStatus(contract, "complete") });
    }
    if (canWrite && contract.status !== "archived") {
      items.push({ key: "duplicate", label: "复制合同", onSelect: () => runDuplicate(contract) });
    }
    if (canWrite && ["draft", "revising", "rejected", "pending_approval", "approved"].includes(contract.status)) {
      items.push({ key: "cancel", label: "作废合同", tone: "danger", onSelect: () => askStatus(contract, "cancel") });
    }
    if (canWrite && editable) {
      items.push({ key: "delete", label: "删除合同", tone: "danger", onSelect: () => runDelete(contract) });
    }
    if (canWrite && ["draft", "rejected", "cancelled", "completed"].includes(contract.status)) {
      items.push({ key: "archive", label: "归档", onSelect: () => askStatus(contract, "archive") });
    }
    return items;
  }

  function renderCell(contract: ContractListRow, key: string, index: number) {
    switch (key) {
      case "serial":
        return <span className="tabular-nums text-zinc-400">{(page - 1) * pageSize + index + 1}</span>;
      case "code":
        return (
          <button
            type="button"
            onClick={() => openPrint(contract)}
            className="truncate text-left text-[13px] font-semibold text-zinc-900 transition-colors hover:text-apple-blue"
            title={contract.code}
          >
            {contract.code}
          </button>
        );
      case "contractDate":
        return <span className="tabular-nums">{contract.contractDate || "—"}</span>;
      case "accountName":
        return <span title={contract.accountName}>{contract.accountName || "—"}</span>;
      case "quoteCode":
        return <span title={contract.quoteCode}>{contract.quoteCode || "—"}</span>;
      case "status": {
        const item = STATUS_LABEL.get(contract.status);
        return <span className={badge(STATUS_TONE.get(contract.status) ?? "muted")}>{item?.label ?? contract.status}</span>;
      }
      case "executionStatus": {
        const item = EXECUTION_LABEL.get(contract.executionStatus);
        return (
          <span className={badge(EXECUTION_TONE.get(contract.executionStatus) ?? "muted")}>
            {item?.label ?? contract.executionStatus}
          </span>
        );
      }
      case "salesName":
        return contract.salesName || "—";
      case "totalAmount":
        return (
          <span className="tabular-nums text-zinc-900" title={`${contract.currency} ${contract.totalAmount}`}>
            {formatAmount(contract.totalAmount)}
          </span>
        );
      case "currency":
        return contract.currency || "—";
      case "latestShipDate":
        return <span className="tabular-nums">{contract.latestShipDate || "—"}</span>;
      case "shippingDeadline":
        return <span className="truncate" title={contract.shippingDeadline}>{contract.shippingDeadline || "—"}</span>;
      case "exporter":
        return <span className="truncate" title={contract.exporter}>{contract.exporter || "—"}</span>;
      case "portDestination":
        return <span className="truncate" title={contract.portDestination}>{contract.portDestination || "—"}</span>;
      case "attachmentCount":
        return (
          <span className="inline-flex items-center gap-1 text-[12px] text-zinc-500">
            <Paperclip className="h-3 w-3" />
            {contract.attachmentCount > 0 ? contract.attachmentCount : "—"}
          </span>
        );
      case "approvalInfo":
        return <span className="block truncate text-[11px] text-zinc-500" title={contract.approvalInfo}>{contract.approvalInfo || "—"}</span>;
      case "approvedAt":
        return <span className="tabular-nums">{contract.approvedAt || "—"}</span>;
      default:
        return null;
    }
  }

  function toggleAll() {
    setSelected((current) => (current.size === contracts.length ? new Set() : new Set(contracts.map((item) => item.id))));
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

  function toggleRowMenu(contract: ContractListRow, items: RowAction[], event: ReactMouseEvent<HTMLButtonElement>) {
    if (rowMenu?.contractId === contract.id) {
      setRowMenu(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const estimated = 12 + items.length * 30;
    const top =
      rect.bottom + 6 + estimated > window.innerHeight ? Math.max(8, rect.top - estimated - 6) : rect.bottom + 6;
    const left = Math.max(8, Math.min(rect.right - ROW_MENU_WIDTH, window.innerWidth - ROW_MENU_WIDTH - 8));
    setRowMenu({ contractId: contract.id, top, left, items });
  }

  const columns = columnState.settings.filter((column) => column.visible);
  const columnLabels = new Map(CONTRACT_COLUMN_DEFINITIONS.map((item) => [item.key, item.label]));
  const tableMinWidth =
    columns.reduce((sum, column) => sum + column.width, 0) + (canWrite ? CHECKBOX_COL_WIDTH : 0) + ACTION_COL_WIDTH;

  return (
    <section className={pageWrap}>
      <div className={headerRow}>
        <div>
          <h1 className={pageTitle}>出口合同</h1>
          <p className={pageSubtitle}>
            合同由客户确认的报价转入：草稿 → 待审批 → 已审批 → 出货中 → 已完成；金额与明细为转合同时的快照。
          </p>
        </div>
        <div className={actions}>
          <span className={`${badge("muted")} tabular-nums`}>共 {total} 份</span>
          <button type="button" className={btnGhost} onClick={() => setColumnsOpen(true)}>
            列设置
          </button>
          {canWrite ? (
            <button type="button" className={btnBlue} onClick={() => openEditor(null)}>
              <FilePlus2 className="h-4 w-4" />
              新建合同
            </button>
          ) : null}
        </div>
      </div>

      <div className="mt-4 flex flex-col gap-4 lg:flex-row">
        <aside className="w-full shrink-0 lg:w-[196px]">
          <div className={`${card} !mb-0 !p-2 grid grid-cols-2 gap-1 lg:block`}>
            <button
              type="button"
              onClick={() => router.push(buildHref({ ...filters, status: "", execution: "" }, 1))}
              className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-[13px] transition-colors ${
                filters.status === "" && filters.execution === ""
                  ? "bg-apple-blue-soft font-semibold text-apple-blue"
                  : "text-zinc-600 hover:bg-apple-canvas hover:text-zinc-900"
              }`}
            >
              <span>全部合同</span>
              <span className="text-[11px] tabular-nums">{total}</span>
            </button>
            {FILTER_STATUSES.map((item) => (
              <button
                key={item.value}
                type="button"
                onClick={() => router.push(buildHref({ ...filters, status: item.value, execution: "" }, 1))}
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
            <div className="my-1 col-span-2 border-t border-black/[0.06]" />
            <p className="col-span-2 px-3 pb-1 pt-0.5 text-[11px] font-medium text-zinc-400">执行进度</p>
            {EXECUTION_META.map((item) => (
              <button
                key={item.value}
                type="button"
                onClick={() => router.push(buildHref({ ...filters, status: "", execution: item.value }, 1))}
                className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-[13px] transition-colors ${
                  filters.execution === item.value
                    ? "bg-apple-blue-soft font-semibold text-apple-blue"
                    : "text-zinc-600 hover:bg-apple-canvas hover:text-zinc-900"
                }`}
              >
                <span className="truncate">{item.label}</span>
                <span className="text-[11px] tabular-nums">{executionCounts[item.value] ?? 0}</span>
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
                className="w-56 rounded-xl border-0 bg-apple-canvas py-1.5 pl-2.5 pr-7 text-[12px] text-zinc-900 outline-none transition-all duration-200 placeholder:text-zinc-400 focus:bg-white focus:ring-2 focus:ring-apple-blue/20"
                value={draft.q}
                maxLength={60}
                placeholder="合同号 / 客户 / 报价单号"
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
              options={[{ value: "", label: "全部状态" }, ...FILTER_STATUSES.map((item) => ({ value: item.value, label: item.label }))]}
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg bg-apple-blue px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-apple-blue-hover"
            >
              <Search className="h-3.5 w-3.5" />
              搜索
            </button>
            <button
              type="button"
              className={advancedOpen ? rowGhostActive : rowGhost}
              onClick={() => setAdvancedOpen((current) => !current)}
            >
              高级搜索
            </button>

            {advancedOpen ? (
              <div className="grid w-full gap-2 rounded-xl border border-black/[0.06] bg-apple-canvas/60 p-3 sm:grid-cols-2 lg:grid-cols-4">
                <label className="text-[11px] text-zinc-500">
                  签约日期从
                  <input
                    type="date"
                    className="mt-1 w-full rounded-lg border-0 bg-white px-2 py-1.5 text-[12px] text-zinc-900 outline-none ring-1 ring-black/[0.06] focus:ring-2 focus:ring-apple-blue/20"
                    value={draft.dateFrom}
                    onChange={(event) => setDraft((current) => ({ ...current, dateFrom: event.target.value }))}
                  />
                </label>
                <label className="text-[11px] text-zinc-500">
                  签约日期至
                  <input
                    type="date"
                    className="mt-1 w-full rounded-lg border-0 bg-white px-2 py-1.5 text-[12px] text-zinc-900 outline-none ring-1 ring-black/[0.06] focus:ring-2 focus:ring-apple-blue/20"
                    value={draft.dateTo}
                    onChange={(event) => setDraft((current) => ({ ...current, dateTo: event.target.value }))}
                  />
                </label>
                {[
                  { key: "account", label: "客户名称" },
                  { key: "contractCode", label: "出口合同号" },
                  { key: "exporter", label: "出口公司" },
                  { key: "product", label: "产品代码 / 名称" },
                  { key: "hsCode", label: "海关代码" },
                ].map((field) => (
                  <label key={field.key} className="text-[11px] text-zinc-500">
                    {field.label}
                    <input
                      className="mt-1 w-full rounded-lg border-0 bg-white px-2 py-1.5 text-[12px] text-zinc-900 outline-none ring-1 ring-black/[0.06] focus:ring-2 focus:ring-apple-blue/20"
                      maxLength={80}
                      value={draft[field.key as keyof ContractListFilters] as string}
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, [field.key]: event.target.value }))
                      }
                    />
                  </label>
                ))}
                <div className="flex items-end">
                  <button
                    type="button"
                    className={rowGhost}
                    onClick={() =>
                      setDraft((current) => ({
                        ...current,
                        dateFrom: "",
                        dateTo: "",
                        account: "",
                        contractCode: "",
                        exporter: "",
                        product: "",
                        hsCode: "",
                      }))
                    }
                  >
                    清空高级条件
                  </button>
                </div>
              </div>
            ) : null}

            <div className="ml-auto flex flex-wrap items-center gap-2">
              {selected.size > 0 ? (
                <div className="flex flex-wrap items-center gap-2 animate-[fade-in_0.18s_ease] motion-reduce:animate-none">
                  <span className={`${badgeActive} tabular-nums`}>已选 {selected.size}</span>
                  {canWrite && selectedContract ? (
                    <>
                      {["draft", "rejected", "revising"].includes(selectedContract.status) ? (
                        <button type="button" className={rowGhost} disabled={pending} onClick={() => askStatus(selectedContract, "submit")}>
                          <Send className="h-3.5 w-3.5" />
                          提交审批
                        </button>
                      ) : null}
                      {canApprove && selectedContract.status === "pending_approval" ? (
                        <>
                          <button type="button" className={rowGhost} disabled={pending} onClick={() => askStatus(selectedContract, "approve")}>
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            审批通过
                          </button>
                          <button type="button" className={rowGhost} disabled={pending} onClick={() => askStatus(selectedContract, "reject")}>
                            审批退回
                          </button>
                        </>
                      ) : null}
                      {selectedContract.status === "approved" ? (
                        <button type="button" className={rowGhost} disabled={pending} onClick={() => askStatus(selectedContract, "ship")}>
                          <Ship className="h-3.5 w-3.5" />
                          进入出货
                        </button>
                      ) : null}
                      {selectedContract.status === "approved" || selectedContract.status === "shipping" ? (
                        <button type="button" className={rowGhost} disabled={pending} onClick={() => setShipmentTarget(selectedContract)}>
                          <PackageCheck className="h-3.5 w-3.5" />
                          登记出货
                        </button>
                      ) : null}
                      {selectedContract.status === "shipping" ? (
                        <button type="button" className={rowGhost} disabled={pending} onClick={() => askStatus(selectedContract, "complete")}>
                          完成合同
                        </button>
                      ) : null}
                      {["approved", "shipping"].includes(selectedContract.status) ? (
                        <button type="button" className={rowGhost} disabled={pending} onClick={() => askStatus(selectedContract, "reopen")}>
                          <PencilLine className="h-3.5 w-3.5" />
                          进入修改
                        </button>
                      ) : null}
                    </>
                  ) : null}
                  <button
                    type="button"
                    className={rowGhost}
                    disabled={!selectedContract}
                    onClick={() => {
                      if (selectedContract) {
                        openPrint(selectedContract);
                      }
                    }}
                  >
                    <Printer className="h-3.5 w-3.5" />
                    PDF打印
                  </button>
                  <button
                    type="button"
                    className={rowGhost}
                    disabled={!selectedContract || !canWrite}
                    onClick={() => {
                      if (selectedContract) {
                        runDuplicate(selectedContract);
                      }
                    }}
                  >
                    复制
                  </button>
                  <button
                    type="button"
                    className={`${rowGhost} text-rose-600`}
                    disabled={!selectedContract || !canWrite}
                    onClick={() => {
                      if (selectedContract) {
                        runDelete(selectedContract);
                      }
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    删除
                  </button>
                </div>
              ) : null}
              {canExport ? (
                <button
                  type="button"
                  className={rowGhost}
                  onClick={() => {
                    const params = new URLSearchParams();
                    if (filters.q.trim()) params.set("q", filters.q.trim());
                    if (filters.status) params.set("status", filters.status);
                    if (filters.execution) params.set("execution", filters.execution);
                    if (filters.dateFrom) params.set("dateFrom", filters.dateFrom);
                    if (filters.dateTo) params.set("dateTo", filters.dateTo);
                    if (filters.account.trim()) params.set("account", filters.account.trim());
                    if (filters.contractCode.trim()) params.set("contractCode", filters.contractCode.trim());
                    if (filters.exporter.trim()) params.set("exporter", filters.exporter.trim());
                    if (filters.product.trim()) params.set("product", filters.product.trim());
                    if (filters.hsCode.trim()) params.set("hsCode", filters.hsCode.trim());
                    window.open(`/api/crm/contracts/export?${params.toString()}`, "_blank", "noopener,noreferrer");
                  }}
                >
                  <Download className="h-3.5 w-3.5" />
                  导出
                </button>
              ) : null}
            </div>
          </form>

          <section className={`${card} mt-3`}>
            {!columnState.ready ? (
              <div role="status" aria-label="正在读取列配置" className="animate-pulse">
                <div className="grid grid-cols-6 items-center gap-4 border-b border-black/[0.05] pb-3 pt-1">
                  {Array.from({ length: 6 }).map((_, index) => (
                    <span key={index} className="h-2.5 rounded-full bg-black/[0.06]" />
                  ))}
                </div>
                <div className="divide-y divide-black/[0.04]">
                  {Array.from({ length: 8 }).map((_, row) => (
                    <div key={row} className="grid grid-cols-6 items-center gap-4 py-3.5">
                      {Array.from({ length: 6 }).map((_, col) => (
                        <span key={col} className="h-3 rounded-full bg-black/[0.05]" />
                      ))}
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="animate-[fade-in_0.2s_ease] motion-reduce:animate-none">
                <div ref={tableViewport.ref} className="min-w-0 overflow-x-auto">
              <table className="w-full table-fixed border-collapse" style={{ minWidth: tableMinWidth }}>
                <colgroup>
                  {canWrite ? <col style={{ width: CHECKBOX_COL_WIDTH }} /> : null}
                  {columns.map((column) => (
                    <col key={column.key} style={{ width: column.width }} />
                  ))}
                  <col style={{ width: ACTION_COL_WIDTH }} />
                </colgroup>
                <thead>
                  <tr className="border-b border-black/[0.06]">
                    {canWrite ? (
                      <th className={`${TH} px-2 text-center`}>
                        <input
                          type="checkbox"
                          aria-label="全选本页合同"
                          className="h-3.5 w-3.5 rounded border-zinc-300 accent-apple-blue"
                          checked={contracts.length > 0 && selected.size === contracts.length}
                          onChange={toggleAll}
                        />
                      </th>
                    ) : null}
                    {columns.map((column) => (
                      <th key={column.key} className={`${TH} relative`}>
                        <span className="block truncate">{columnLabels.get(column.key) ?? column.key}</span>
                        <span
                          role="separator"
                          aria-label={`调整${columnLabels.get(column.key) ?? column.key}列宽`}
                          onMouseDown={(event) => startResize(column.key, event)}
                          className="group absolute right-0 top-1/2 z-10 flex h-5 w-2 -translate-y-1/2 translate-x-1/2 cursor-col-resize items-center justify-center"
                        >
                          <span className="h-2.5 w-px bg-black/10 transition-colors group-hover:bg-apple-blue" />
                        </span>
                      </th>
                    ))}
                    <th className={STICKY_HEAD}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {contracts.length === 0 ? (
                    <tr>
                      <td colSpan={columns.length + (canWrite ? 1 : 0) + 1} className="px-3 py-10">
                        <div className={emptyState}>
                          {filters.q || filters.status || filters.execution || filters.dateFrom || filters.dateTo
                          || filters.account || filters.contractCode || filters.exporter || filters.product || filters.hsCode
                            ? "没有符合当前筛选条件的合同。"
                            : "还没有合同。可从客户已确认的报价转合同，或点右上角新建。"}
                        </div>
                      </td>
                    </tr>
                  ) : null}
                  {contracts.map((contract, index) => {
                    const items = rowActions(contract);
                    return (
                      <tr
                        key={contract.id}
                        className={`group border-b border-black/[0.04] last:border-0 transition-colors ${
                          selected.has(contract.id) ? "bg-apple-blue-soft/40" : "hover:bg-apple-hover-tint"
                        }`}
                      >
                        {canWrite ? (
                          <td className="px-2 py-2.5 text-center">
                            <input
                              type="checkbox"
                              aria-label={`选择合同 ${contract.code}`}
                              className="h-3.5 w-3.5 rounded border-zinc-300 accent-apple-blue"
                              checked={selected.has(contract.id)}
                              onChange={() => toggleOne(contract.id)}
                            />
                          </td>
                        ) : null}
                        {columns.map((column) => (
                          <td key={column.key} className={TD}>
                            {renderCell(contract, column.key, index)}
                          </td>
                        ))}
                        <td
                          className={`${STICKY_CELL} ${
                            selected.has(contract.id) ? "!bg-apple-blue-soft/40" : ""
                          }`}
                        >
                          <div className="flex items-center justify-end gap-1">
                            <button
                              type="button"
                              className={rowGhost}
                              disabled={!canWrite || contract.status !== "draft"}
                              onClick={() => openEditor(contract.id)}
                            >
                              编辑
                            </button>
                            <button type="button" className={rowGhost} onClick={() => openPrint(contract)}>
                              预览
                            </button>
                            <button
                              type="button"
                              data-row-menu
                              className={rowMenuBtn}
                              onClick={(event) => toggleRowMenu(contract, items, event)}
                              aria-haspopup="menu"
                              aria-expanded={rowMenu?.contractId === contract.id}
                            >
                              更多
                              <ChevronDown className="h-3 w-3" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-black/[0.04] pt-3">
              <span className={`${meta} tabular-nums`}>
                共 {total} 条 · 第 {page} / {pageCount} 页
                {selected.size > 0 ? ` · 已选 ${selected.size} 条` : ""}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className={btnGhost}
                  disabled={page <= 1 || pending}
                  onClick={() => router.push(buildHref(filters, page - 1))}
                >
                  上一页
                </button>
                <button
                  type="button"
                  className={btnGhost}
                  disabled={page >= pageCount || pending}
                  onClick={() => router.push(buildHref(filters, page + 1))}
                >
                  下一页
                </button>
              </div>
            </div>
              </div>
            )}
          </section>
        </div>
      </div>

      {rowMenu ? (
        <div
          data-row-menu
          role="menu"
          className="fixed z-[80] animate-[menu-in_0.14s_ease] rounded-xl border border-black/[0.06] bg-white p-1.5 shadow-xl"
          style={{ top: rowMenu.top, left: rowMenu.left, width: ROW_MENU_WIDTH }}
        >
          {rowMenu.items.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              className={`block w-full rounded-lg px-3 py-1.5 text-left text-[12px] transition-colors ${
                item.tone === "danger" ? "text-rose-600 hover:bg-rose-50" : "text-zinc-700 hover:bg-apple-canvas"
              }`}
              onClick={() => {
                setRowMenu(null);
                item.onSelect();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}

      <ContractEditorDrawer
        open={editor.open}
        contractId={editor.contractId}
        canApprove={canApprove}
        onClose={() => setEditor({ open: false, contractId: null })}
        onSaved={() => {
          setEditor({ open: false, contractId: null });
          setSelected(new Set());
          router.refresh();
        }}
      />

      <ContractShipmentModal
        open={shipmentTarget !== null}
        contractId={shipmentTarget?.id ?? ""}
        contractCode={shipmentTarget?.code ?? ""}
        onClose={() => setShipmentTarget(null)}
        onSaved={() => {
          setShipmentTarget(null);
          router.refresh();
        }}
      />

      <ColumnSettingsModal
        open={columnsOpen}
        columns={columnState.settings}
        definitions={CONTRACT_COLUMN_DEFINITIONS}
        onClose={() => setColumnsOpen(false)}
        onConfirm={(next) => {
          columnState.setSettings(fitColumnWidths(next, availableWidth, contractMinWidth));
          setColumnsOpen(false);
        }}
      />

      <ConfirmDialog
        open={confirmState !== null}
        title={confirmState?.title ?? ""}
        description={confirmState?.description}
        confirmLabel={confirmState?.confirmLabel}
        danger={confirmState?.danger}
        pending={pending}
        confirmDisabled={confirmState?.action === "reject" && rejectReason.trim().length === 0}
        onCancel={() => {
          if (!pending) {
            setConfirmState(null);
          }
        }}
        onConfirm={runConfirm}
      >
        {confirmState?.action === "reject" ? (
          <textarea
            className={`${input} mt-3 min-h-[72px] resize-y`}
            maxLength={500}
            placeholder="填写退回原因（必填，最多 500 字）"
            value={rejectReason}
            onChange={(event) => setRejectReason(event.target.value)}
            disabled={pending}
          />
        ) : null}
      </ConfirmDialog>
    </section>
  );
}
