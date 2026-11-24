"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useEffect, useState, useTransition, type MouseEvent as ReactMouseEvent } from "react";

import { ChevronDown, SlidersHorizontal, X } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { useColumnResize, useColumnViewport, fitColumnWidths } from "@/components/ui/use-column-resize";
import {
  actions,
  badge,
  btnGhost,
  card,
  emptyState,
  fieldLabel,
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
import {
  DEFAULT_RELEASE_REASON_CODE,
  DEFAULT_RELEASE_REASONS,
  type CrmDictionaryFieldOptions,
} from "@/lib/crm/dictionary";

import {
  assignAccount,
  claimAccount,
  confirmKeyAccount,
  decideClaimRequest,
  releaseAccount,
  requestClaimAccount,
} from "./actions";
import { AccountQueryControls } from "./AccountQueryControls";
import { ColumnSettingsModal } from "./ColumnSettingsModal";
import {
  ACCOUNT_ACTION_COLUMN_KEY,
  ACCOUNT_COLUMN_DEFINITIONS,
  accountColumn,
  accountColumnMinWidth,
  sumMinWidths,
  useAccountColumnSettings,
  type AccountColumnKey,
  type AccountColumnSetting,
} from "./accountColumns";
import type { AccountFilters, AccountSavedView } from "./query";

export interface AccountRow {
  id: string;
  code: string;
  name: string;
  companyName: string;
  country: string;
  region: string;
  source: string;
  grade: string;
  email: string;
  interestedProducts: string;
  contactStatus: string;
  poolStatus: string;
  icpScore: number | null;
  ownerId: string | null;
  ownerName: string;
  lastOwnerId: string | null;
  lastOwnerName: string;
  releasedReason: string;
  protectionUntil: string | null;
  updatedAt: string;
  createdAt: string;
}

export interface AssignCandidate {
  id: string;
  name: string;
  departmentName: string;
}

export interface ClaimRequestView {
  id: string;
  accountId: string;
  requesterUserId: string;
  requesterName: string;
  requesterLevel: string;
  createdAt: string;
}

type PoolView = "mine" | "pool" | "key";

/** 公共客户领用页内的两个 Tab；客户查询页不再使用分段视图 */
const POOL_TABS: { key: PoolView; label: string; href: string }[] = [
  { key: "pool", label: "公共池", href: "/crm/pool" },
  { key: "key", label: "重点池", href: "/crm/pool?tab=key" },
];

const CONTACT_STATUS: Record<string, { label: string; tone: "ok" | "warn" | "error" | "blue" | "muted" }> = {
  untouched: { label: "未触达", tone: "muted" },
  mailed: { label: "已发邮件", tone: "blue" },
  wechat: { label: "已加微信", tone: "blue" },
  replied: { label: "有回复", tone: "ok" },
  no_reply: { label: "无二次回复", tone: "warn" },
  unreachable: { label: "无法联系", tone: "error" },
};

const rowBtn =
  "whitespace-nowrap rounded-lg px-2.5 py-1 text-[12px] font-medium transition-all duration-150 active:scale-[0.98] disabled:opacity-40 disabled:active:scale-100";
const rowPrimary = `${rowBtn} bg-apple-blue text-white hover:bg-apple-blue-hover`;
const rowGhost = `${rowBtn} bg-apple-canvas text-zinc-700 hover:bg-apple-hover-tint`;
/** 待办类动作（如领用审批）用琥珀色提醒，避免被常规按钮淹没 */
const rowNotice =
  `${rowBtn} bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-200 hover:bg-amber-100`;
/** 行内「操作」触发器：白底细描边胶囊，与抽屉菜单一起保持轻量质感 */
const rowMenuBtn =
  `${rowBtn} inline-flex items-center gap-1 bg-white text-zinc-700 shadow-[0_1px_2px_rgba(0,0,0,0.06)] ring-1 ring-inset ring-black/[0.06] hover:bg-apple-canvas`;

const ROW_MENU_WIDTH = 168;

interface RowAction {
  key: string;
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  tone?: "danger";
}

const VIEW_COPY: Record<PoolView, { title: string; subtitle: string }> = {
  mine: {
    title: "我的客户",
    subtitle: "已有负责人的私海客户。置公需要填写原因，主管可直接分配。",
  },
  pool: {
    title: "公共客户领用",
    subtitle: "无归属客户。自助领用受私海上限约束，达上限后只能等主管分配。",
  },
  key: {
    title: "公共客户领用",
    subtitle: "AI 初筛达标的高价值客户。候选需主管确认，确认后才可定向分配。",
  },
};

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

type DialogState =
  | { kind: "release"; account: AccountRow }
  | { kind: "assign"; account: AccountRow }
  | { kind: "key"; account: AccountRow; confirm: boolean }
  | null;

/**
 * 列配置尚未从 localStorage 读完时的骨架屏。
 * 先不渲染真实表头/单元格，避免 SSR 默认全量列与本地配置列之间发生闪跳；
 * 列数与真实可见列保持一致，切换时不会出现宽度跳变。
 */
function TableSkeleton({ rows, columns }: { rows: number; columns: number }) {
  const count = Math.min(Math.max(rows, 6), 50);
  const columnCount = Math.min(Math.max(columns, 1), 10);
  const template = `repeat(${columnCount}, minmax(0, 1fr))`;
  return (
    <div role="status" aria-label="正在读取列配置" className="animate-pulse">
      <div
        aria-hidden="true"
        className="grid items-center gap-4 border-b border-black/[0.05] pb-3 pt-1"
        style={{ gridTemplateColumns: template }}
      >
        {Array.from({ length: columnCount }).map((_, index) => (
          <span key={index} className="h-2.5 rounded-full bg-black/[0.06]" />
        ))}
      </div>
      <ul aria-hidden="true" className="divide-y divide-black/[0.04]">
        {Array.from({ length: count }).map((_, rowIndex) => (
          <li
            key={rowIndex}
            className="grid items-center gap-4 py-3"
            style={{ gridTemplateColumns: template }}
          >
            {Array.from({ length: columnCount }).map((_, colIndex) => (
              <span
                key={colIndex}
                className={`h-3 rounded-full bg-black/[0.05] ${
                  colIndex === 0 ? "w-3/4" : colIndex === columnCount - 1 ? "w-1/2" : "w-2/3"
                }`}
              />
            ))}
          </li>
        ))}
      </ul>
      <span className="sr-only">正在读取列配置</span>
    </div>
  );
}

export interface LastOwnerOption {
  id: string;
  name: string;
}

export function AccountsClient({
  accounts,
  view,
  filters,
  total,
  page,
  pageSize,
  productOptions,
  lastOwners,
  owners,
  canWrite,
  canClaim,
  canAssign,
  myUserId,
  myLevel,
  isManager,
  held,
  cap,
  members,
  claimRequests,
  dictOptions,
  savedViews,
}: {
  accounts: AccountRow[];
  view: PoolView;
  filters: AccountFilters;
  total: number;
  page: number;
  pageSize: number;
  productOptions: string[];
  lastOwners: LastOwnerOption[];
  owners: { id: string; name: string }[];
  canWrite: boolean;
  canClaim: boolean;
  canAssign: boolean;
  myUserId: string;
  myLevel: "L1" | "L2" | "L3";
  isManager: boolean;
  held: number;
  cap: number | null;
  members: AssignCandidate[];
  claimRequests: ClaimRequestView[];
  dictOptions: CrmDictionaryFieldOptions;
  savedViews: AccountSavedView[];
}) {
  const router = useRouter();
  const [dialog, setDialog] = useState<DialogState>(null);
  const [reason, setReason] = useState("");
  const [assignTo, setAssignTo] = useState("");
  const [notice, setNotice] = useState<{ kind: "info" | "error"; text: string } | null>(null);
  const [assignSearch, setAssignSearch] = useState("");
  const [claimAccountId, setClaimAccountId] = useState<string | null>(null);
  const [rowMenu, setRowMenu] = useState<{
    accountId: string;
    top: number;
    left: number;
    items: RowAction[];
  } | null>(null);
  const [pending, startTransition] = useTransition();

  /** 列表展示时把字典编码翻回中文，未收录的历史值原样显示 */
  function dictLabel(key: keyof CrmDictionaryFieldOptions, value: string): string {
    if (!value) {
      return "";
    }
    const hit = dictOptions[key].find((item) => item.code === value);
    return hit ? hit.label : value;
  }

  // 置公原因走字典；选项被清空时回落到内置默认项，保证仍然可以置公
  const releaseReasons =
    dictOptions.releaseReason.length > 0 ? dictOptions.releaseReason : DEFAULT_RELEASE_REASONS;

  /** 产品筛选：字典里维护的选项 + 客户档案里已存在的值，按中文排序 */
  const productFilterOptions = Array.from(
    new Set([...dictOptions.product.map((item) => item.label), ...productOptions]),
  ).sort((a, b) => a.localeCompare(b, "zh-CN"));
  const defaultReleaseReason = releaseReasons.some((item) => item.code === DEFAULT_RELEASE_REASON_CODE)
    ? DEFAULT_RELEASE_REASON_CODE
    : (releaseReasons[0]?.code ?? "");

  function releaseReasonLabel(value: string): string {
    if (!value) {
      return "";
    }
    const hit = releaseReasons.find((item) => item.code === value);
    return hit ? hit.label : value;
  }

  const [draft, setDraft] = useState<AccountFilters>(filters);
  useEffect(() => {
    setDraft(filters);
  }, [filters]);

  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const appliedFilters = filters;
  const hasFilter = [...Object.values(appliedFilters)].some((value) => value !== "");

  /** 把筛选条件与页码拼成列表地址，分页时不会丢掉筛选条件 */
  function buildHref(source: AccountFilters, nextPage: number): string {
    const params = new URLSearchParams();
    if (view === "key") {
      params.set("tab", "key");
    }
    for (const [key, value] of Object.entries(source)) {
      const next = key === "q" ? value.trim() : value;
      if (next) {
        params.set(key, next);
      }
    }
    if (nextPage > 1) {
      params.set("page", String(nextPage));
    }
    const query = params.toString();
    if (view === "mine") {
      return query ? `/crm/accounts?${query}` : "/crm/accounts";
    }
    return query ? `/crm/pool?${query}` : "/crm/pool";
  }

  function listHref(nextPage: number): string {
    return buildHref(appliedFilters, nextPage);
  }

  function applyFilters() {
    router.push(buildHref(draft, 1));
  }

  function selectOptions(label: string, options: { code: string; label: string }[]) {
    return [
      { value: "", label: `${label}：全部` },
      ...options.map((item) => ({ value: item.code, label: item.label })),
    ];
  }
  // 两套完全独立的列配置：各自存储键、各自 React State，互不覆盖
  const accountColumnState = useAccountColumnSettings(false);
  const poolColumnState = useAccountColumnSettings(true);
  const {
    settings: columnSettings,
    setSettings: setColumnSettings,
    ready: columnsReady,
  } = view === "mine" ? accountColumnState : poolColumnState;
  const [poolColumnsOpen, setPoolColumnsOpen] = useState(false);
  // 表格可用宽度：驱动列宽动态上限、拖动级联与「确认列设置后铺满」
  const { ref: tableAreaRef, width: tableViewportWidth } = useColumnViewport<HTMLDivElement>();
  const [layoutReady, setLayoutReady] = useState(false);

  // 读取完列配置且拿到容器宽度后，把可见列铺满表格；首帧完成前先展示骨架屏
  useEffect(() => {
    if (!columnsReady || tableViewportWidth <= 0) {
      return;
    }
    setColumnSettings((current) =>
      fitColumnWidths(current, tableViewportWidth, accountColumnMinWidth),
    );
    setLayoutReady(true);
  }, [columnsReady, tableViewportWidth, setColumnSettings]);

  // 行内操作菜单是 fixed 定位，滚动、缩放或点到别处即收起，避免菜单漂在错误位置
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

  function toggleRowMenu(
    accountId: string,
    items: RowAction[],
    event: ReactMouseEvent<HTMLButtonElement>,
  ) {
    if (rowMenu?.accountId === accountId) {
      setRowMenu(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    // 估算菜单高度用于上下翻转，保证贴边时不越出视口
    const estimated = 12 + items.length * 30;
    const top =
      rect.bottom + 6 + estimated > window.innerHeight
        ? Math.max(8, rect.top - estimated - 6)
        : rect.bottom + 6;
    const left = Math.max(
      8,
      Math.min(rect.right - ROW_MENU_WIDTH, window.innerWidth - ROW_MENU_WIDTH - 8),
    );
    setRowMenu({ accountId, top, left, items });
  }

  /**
   * 列宽夹取：所有列（含操作列）下限统一 64px；上限按
   * 「可用宽度 - 其余可见列最小宽度」动态计算，隐藏列不再占用空间。
   */
  function clampColumnWidth(key: AccountColumnKey, width: number): number {
    const column = accountColumn(key);
    const upper =
      tableViewportWidth > 0
        ? Math.max(column.minWidth, tableViewportWidth - sumMinWidths(columnSettings, key))
        : 4000;
    return Math.max(column.minWidth, Math.min(upper, Math.round(width)));
  }

  // 拖动时把宽度差级联转移给相邻可见列，保证总宽不变、表格始终铺满
  const startResize = useColumnResize(columnSettings, setColumnSettings, clampColumnWidth, {
    cascade: true,
    minWidthFor: accountColumnMinWidth,
  });

  /** 应用列显示设置：确认后按当前容器宽度重新铺满，避免右侧留白 */
  function applyColumnSettings(next: AccountColumnSetting[]) {
    setColumnSettings(fitColumnWidths(next, tableViewportWidth, accountColumnMinWidth));
  }

  // 客户查询页与公共池各用一份列配置；最后分管人仅公共池展示
  const visibleColumns = columnSettings
    .filter((setting) => setting.visible)
    .map((setting) => ({ ...accountColumn(setting.key), width: setting.width }));
  const dataColumns = visibleColumns.filter(
    (column) => column.key !== ACCOUNT_ACTION_COLUMN_KEY,
  );
  const actionColumn =
    visibleColumns.find((column) => column.key === ACCOUNT_ACTION_COLUMN_KEY) ??
    accountColumn(ACCOUNT_ACTION_COLUMN_KEY);
  const gridTemplate = `${dataColumns
    .map((column) => `${column.width}px`)
    .join(" ")} ${actionColumn.width}px`;
  const gridMinWidth = visibleColumns.reduce((total, column) => total + column.width, 0);

  // 列设置弹窗的宽度上限同样按可用宽度换算，操作列与普通列一致可调
  const columnMaxWidth =
    tableViewportWidth > 0
      ? Math.max(
          accountColumnMinWidth(ACCOUNT_ACTION_COLUMN_KEY),
          tableViewportWidth -
            accountColumnMinWidth(ACCOUNT_ACTION_COLUMN_KEY) * Math.max(0, visibleColumns.length - 1),
        )
      : 4000;
  const columnDefinitions = ACCOUNT_COLUMN_DEFINITIONS.map((definition) => ({
    ...definition,
    maxWidth: Math.max(definition.minWidth, columnMaxWidth),
  }));

  function renderCell(account: AccountRow, key: AccountColumnKey) {
    const status = CONTACT_STATUS[account.contactStatus] ?? {
      label: account.contactStatus || "—",
      tone: "muted" as const,
    };
    switch (key) {
      case "name":
        return (
          <div className="min-w-0">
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
            {view === "pool" && account.releasedReason ? (
              <p className="truncate text-[11px] text-zinc-400" title={releaseReasonLabel(account.releasedReason)}>
                置公原因：{releaseReasonLabel(account.releasedReason)}
              </p>
            ) : null}
          </div>
        );
      case "code":
        return (
          <span className="truncate text-[11px] tabular-nums text-zinc-400" title={account.code}>
            {account.code}
          </span>
        );
      case "grade":
        return account.grade ? (
          <span className={gradeBadge(account.grade)}>{account.grade} 级</span>
        ) : (
          <span className="text-[11px] text-zinc-300">—</span>
        );
      case "email":
        return (
          <span className="truncate text-[12px] text-zinc-500" title={account.email}>
            {account.email || "—"}
          </span>
        );
      case "source":
        return (
          <span className="truncate text-[12px] text-zinc-500" title={dictLabel("source", account.source)}>
            {dictLabel("source", account.source) || "—"}
          </span>
        );
      case "country":
        return (
          <span className="truncate text-[12px] text-zinc-500" title={dictLabel("country", account.country)}>
            {dictLabel("country", account.country) || "—"}
          </span>
        );
      case "product":
        return (
          <span className="truncate text-[12px] text-zinc-500" title={account.interestedProducts}>
            {account.interestedProducts || "—"}
          </span>
        );
      case "status":
        return <span className={badge(status.tone)}>{status.label}</span>;
      case "owner":
        return (
          <span className="truncate text-[12px] text-zinc-500" title={account.ownerName}>
            {account.ownerName}
          </span>
        );
      case "lastOwner":
        return (
          <span className="truncate text-[12px] text-zinc-500" title={account.lastOwnerName || "—"}>
            {account.lastOwnerName || "—"}
          </span>
        );
      case "createdAt":
        return (
          <span className="whitespace-nowrap text-[11px] tabular-nums text-zinc-400">
            {formatDate(account.createdAt)}
          </span>
        );
      default:
        return null;
    }
  }

  const copy =
    view === "mine" && myLevel === "L1"
      ? { title: "全部客户", subtitle: "全租户的私海客户，可以置公、分配给下属或直接维护。" }
      : VIEW_COPY[view];

  function handleClaim(account: AccountRow) {
    setRowMenu(null);
    startTransition(async () => {
      const direct = myLevel === "L1";
      const result = direct
        ? await claimAccount({ accountId: account.id })
        : await requestClaimAccount({ accountId: account.id });
      setNotice({ kind: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        if (direct) {
          router.push("/crm/accounts");
        } else {
          router.refresh();
        }
      }
    });
  }

  function handleDecideClaim(requestId: string, approve: boolean) {
    startTransition(async () => {
      const result = await decideClaimRequest({ requestId, approve });
      setNotice({ kind: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        router.refresh();
      }
    });
  }

  function handleDialogConfirm() {
    if (!dialog) {
      return;
    }
    const current = dialog;
    startTransition(async () => {
      const result =
        current.kind === "release"
          ? await releaseAccount({ accountId: current.account.id, reason })
          : current.kind === "assign"
            ? await assignAccount({
                accountId: current.account.id,
                toUserId: assignTo,
                reason,
              })
            : await confirmKeyAccount({
                accountId: current.account.id,
                confirm: current.confirm,
                reason,
              });
      setNotice({ kind: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        setDialog(null);
      }
    });
  }

  function openDialog(next: DialogState) {
    setRowMenu(null);
    setDialog(next);
    setReason(next?.kind === "release" ? defaultReleaseReason : "");
    setAssignTo("");
    setAssignSearch("");
    setNotice(null);
  }

  // 只有重点池分配强制说明原因；公共池与私海内调整归属不强制（与 app.crm_pool_assign 的校验一致）
  const reasonRequired =
    dialog?.kind === "key" ||
    (dialog?.kind === "assign" &&
      (dialog.account.poolStatus === "key" || dialog.account.poolStatus === "key_pending"));
  const confirmDisabled =
    dialog?.kind === "release" || dialog?.kind === "key"
      ? !reason.trim()
      : !assignTo || (reasonRequired && !reason.trim());

  const assignQuery = assignSearch.trim();
  const matchedMembers = members.filter(
    (member) =>
      assignQuery.length === 0 ||
      member.name.includes(assignQuery) ||
      member.departmentName.includes(assignQuery),
  );
  const selectedMember = members.find((member) => member.id === assignTo);
  const visibleMembers =
    selectedMember && !matchedMembers.some((member) => member.id === selectedMember.id)
      ? [selectedMember, ...matchedMembers]
      : matchedMembers;
  const claimDialogRequests = claimAccountId
    ? claimRequests.filter(
        (request) =>
          request.accountId === claimAccountId &&
          request.requesterUserId !== myUserId &&
          (myLevel === "L1" || (myLevel === "L2" && request.requesterLevel === "L3")),
      )
    : [];
  const claimDialogAccount = accounts.find((account) => account.id === claimAccountId) ?? null;

  return (
    <div className={pageWrap}>
      <div className={headerRow}>
        <div>
          {view === "mine" ? (
            <h1 className={pageTitle}>{copy.title}</h1>
          ) : (
            // 公共池/重点池直接用标题做切换，不再额外占一行分段控件
            <div className="flex items-baseline gap-2.5">
              {POOL_TABS.map((item, index) => (
                <Fragment key={item.key}>
                  {index > 0 ? (
                    <span aria-hidden="true" className="text-2xl font-light text-zinc-300">
                      /
                    </span>
                  ) : null}
                  <Link
                    href={item.href}
                    aria-current={item.key === view ? "page" : undefined}
                    className={
                      item.key === view
                        ? pageTitle
                        : "text-2xl font-semibold tracking-tight text-zinc-500 transition-colors hover:text-zinc-900"
                    }
                  >
                    {item.label}
                  </Link>
                </Fragment>
              ))}
            </div>
          )}
          <p className={pageSubtitle}>{copy.subtitle}</p>
        </div>
        <div className={actions}>
          {view === "mine" ? (
            cap && cap > 0 ? (
              // 私海配额：轻量进度条代替纯文字徽章，数字等宽、只用一个强调色
              <div className="w-40 shrink-0">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px] text-zinc-500">私海持有</span>
                  <span
                    className={`text-[11px] font-semibold tabular-nums ${
                      held >= cap ? "text-amber-600" : "text-zinc-900"
                    }`}
                  >
                    {held} / {cap}
                  </span>
                </div>
                <div
                  role="progressbar"
                  aria-label={`私海客户持有 ${held} / ${cap}`}
                  aria-valuemin={0}
                  aria-valuemax={cap}
                  aria-valuenow={Math.min(held, cap)}
                  className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-black/[0.06]"
                >
                  <div
                    className={`h-full rounded-full transition-[width] duration-300 ${
                      held >= cap ? "bg-amber-500" : "bg-apple-blue"
                    }`}
                    style={{ width: `${Math.min(100, Math.round((held / cap) * 100))}%` }}
                  />
                </div>
              </div>
            ) : (
              <span className={badge("muted")}>持有 {held} / 不限</span>
            )
          ) : null}
          {/* 列表按可见范围返回，持有只算本人：两者不同时显式标出，避免把可见条数误读成持有量 */}
          {view === "mine" && total !== held ? (
            <span className={badge("muted")} title="列表还包含下属（L1 为全租户）的私海客户">
              可见 {total} 条
            </span>
          ) : null}
        </div>
      </div>

      {view === "mine" ? (
        <AccountQueryControls
          filters={filters}
          dictOptions={dictOptions}
          productOptions={productFilterOptions}
          owners={owners}
          columns={columnSettings}
          definitions={columnDefinitions}
          onColumnsChange={applyColumnSettings}
          views={savedViews}
        />
      ) : (
      <form
        className="mt-4 flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          applyFilters();
        }}
      >
        <Select
          className="crm-filter-select w-28"
          value={draft.region}
          onValueChange={(value) => setDraft((current) => ({ ...current, region: value }))}
          options={selectOptions("区域", dictOptions.region)}
        />
        <Select
          className="crm-filter-select w-32"
          value={draft.customerType}
          onValueChange={(value) => setDraft((current) => ({ ...current, customerType: value }))}
          options={selectOptions("客户类型", dictOptions.customerType)}
        />
        <Select
          className="crm-filter-select w-24"
          value={draft.grade}
          onValueChange={(value) => setDraft((current) => ({ ...current, grade: value }))}
          options={selectOptions("等级", dictOptions.grade)}
        />
        <Select
          className="crm-filter-select w-24"
          value={draft.source}
          onValueChange={(value) => setDraft((current) => ({ ...current, source: value }))}
          options={selectOptions("来源", dictOptions.source)}
        />
        <Select
          className="crm-filter-select w-28"
          value={draft.product}
          onValueChange={(value) => setDraft((current) => ({ ...current, product: value }))}
          options={[
            { value: "", label: "产品：全部" },
            ...productFilterOptions.map((name) => ({ value: name, label: name })),
          ]}
        />
        <Select
          className="crm-filter-select w-36"
          value={draft.lastOwner}
          onValueChange={(value) => setDraft((current) => ({ ...current, lastOwner: value }))}
          options={[
            { value: "", label: "最后分管人：全部" },
            ...lastOwners.map((owner) => ({ value: owner.id, label: owner.name })),
          ]}
        />
        <Select
          className="crm-filter-select w-32"
          value={draft.releaseReason}
          onValueChange={(value) => setDraft((current) => ({ ...current, releaseReason: value }))}
          options={selectOptions("置公原因", releaseReasons)}
        />
        <div className="ml-auto flex items-center gap-2">
          <div className="relative">
            <input
              className="w-48 rounded-xl border-0 bg-[rgba(120,120,128,0.1)] py-1.5 pl-2.5 pr-7 text-[12px] text-zinc-900 outline-none transition-all duration-200 placeholder:text-zinc-400 focus:bg-white focus:ring-2 focus:ring-apple-blue/20"
              value={draft.q}
              maxLength={60}
              placeholder="名称 / 编号 / 邮箱 / 国家"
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
          <button
            type="button"
            className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-apple-canvas px-3 text-[12px] font-medium text-zinc-800 transition-colors hover:bg-apple-hover-tint"
            onClick={() => setPoolColumnsOpen(true)}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            列显示设置
          </button>
          <button
            type="submit"
            className="inline-flex items-center rounded-lg bg-apple-blue px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-apple-blue-hover disabled:cursor-not-allowed disabled:opacity-40"
            disabled={pending}
          >
            搜索
          </button>
        </div>
      </form>
      )}

      <ColumnSettingsModal
        open={poolColumnsOpen}
        columns={poolColumnState.settings}
        definitions={columnDefinitions}
        onClose={() => setPoolColumnsOpen(false)}
        onConfirm={(next) => {
          poolColumnState.setSettings(
            fitColumnWidths(next, tableViewportWidth, accountColumnMinWidth),
          );
          setPoolColumnsOpen(false);
        }}
      />

      {notice ? (
        <p
          className={`mt-4 rounded-2xl px-4 py-3 text-[13px] ${
            notice.kind === "error" ? "bg-rose-50 text-rose-600" : "bg-emerald-50 text-emerald-600"
          }`}
        >
          {notice.text}
        </p>
      ) : null}

      <section className={`${card} mt-4`}>
        <div ref={tableAreaRef} className="min-w-0">
        {!layoutReady ? (
          <TableSkeleton rows={accounts.length} columns={visibleColumns.length} />
        ) : (
        <div className="relative min-w-0 animate-[fade-in_0.2s_ease]">
          <div className="min-w-0 overflow-x-auto">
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
                        onMouseDown={(event) => startResize(column.key, event)}
                        className="group absolute right-0 top-1/2 z-10 flex h-5 w-2 -translate-y-1/2 translate-x-1/2 cursor-col-resize items-center justify-center"
                      >
                        <span className="h-2.5 w-px bg-black/10 transition-colors group-hover:bg-apple-blue" />
                      </span>
                    ) : null}
                  </div>
                ))}
                <div className={`${tableStickyCell} gap-2`}>
                  <span
                    role="separator"
                    aria-label="调整操作列列宽"
                    title="拖动调整操作列宽"
                    onMouseDown={(event) => startResize(ACCOUNT_ACTION_COLUMN_KEY, event, -1)}
                    className="group absolute left-0 top-1/2 z-10 flex h-5 w-2 -translate-x-1/2 -translate-y-1/2 cursor-col-resize items-center justify-center"
                  >
                    <span className="h-2.5 w-px bg-black/10 transition-colors group-hover:bg-apple-blue" />
                  </span>
                  <span
                    className="min-w-0 truncate text-[11px] font-normal tabular-nums text-zinc-400"
                    title={`共 ${total} 条`}
                  >
                    {total} 条
                  </span>
                  <span className="shrink-0">操作</span>
                </div>
              </div>

              {accounts.length === 0 ? (
                <p className={`${emptyState} mt-3`}>
                  {hasFilter
                    ? "没有符合当前筛选条件的客户，换个条件或点「重置」再试。"
                    : view === "pool"
                      ? "公共池暂时没有客户。"
                      : view === "key"
                        ? "暂无重点池客户或候选。"
                        : "还没有客户。可以新增建档，或去公共池领用。"}
                </p>
              ) : (
                <ul className="divide-y divide-black/[0.04]">
                  {accounts.map((account) => {
                    const isMine = account.ownerId === myUserId;
                    const canRelease = view === "mine" && canWrite && (isMine || isManager);
                    const myPendingClaim = claimRequests.some(
                      (request) =>
                        request.accountId === account.id && request.requesterUserId === myUserId,
                    );
                    const approvableClaims = claimRequests.filter(
                      (request) =>
                        request.accountId === account.id &&
                        request.requesterUserId !== myUserId &&
                        (myLevel === "L1" ||
                          (myLevel === "L2" && request.requesterLevel === "L3")),
                    );
                    const rowActions: RowAction[] = [];
                    if (view === "pool" && canClaim) {
                      rowActions.push(
                        myPendingClaim
                          ? {
                              key: "claim",
                              label: "待审批",
                              onSelect: () => {},
                              disabled: true,
                            }
                          : {
                              key: "claim",
                              label: myLevel === "L1" ? "领用" : "领用申请",
                              onSelect: () => handleClaim(account),
                            },
                      );
                    }
                    if (canAssign && (view === "pool" || account.poolStatus === "key")) {
                      rowActions.push({
                        key: "assign",
                        label: "分配",
                        onSelect: () => openDialog({ kind: "assign", account }),
                      });
                    }
                    if (account.poolStatus === "key_pending" && canAssign) {
                      rowActions.push(
                        {
                          key: "key-confirm",
                          label: "确认进重点池",
                          onSelect: () => openDialog({ kind: "key", account, confirm: true }),
                        },
                        {
                          key: "key-demote",
                          label: "降级回公海",
                          onSelect: () => openDialog({ kind: "key", account, confirm: false }),
                          tone: "danger",
                        },
                      );
                    }
                    if (canRelease) {
                      rowActions.push({
                        key: "release",
                        label: "置公",
                        onSelect: () => openDialog({ kind: "release", account }),
                        tone: "danger",
                      });
                    }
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
                            {renderCell(account, column.key)}
                          </div>
                        ))}
                        <div className={`${tableStickyCell} gap-1.5`}>
                          {view === "pool" && account.poolStatus === "public" && canAssign && approvableClaims.length > 0 ? (
                            <button
                              type="button"
                              className={rowNotice}
                              onClick={() => setClaimAccountId(account.id)}
                              disabled={pending}
                            >
                              审批 {approvableClaims.length}
                            </button>
                          ) : null}
                          {rowActions.length > 0 ? (
                            <button
                              type="button"
                              data-row-menu
                              className={rowMenuBtn}
                              onClick={(event) => toggleRowMenu(account.id, rowActions, event)}
                              aria-haspopup="menu"
                              aria-expanded={rowMenu?.accountId === account.id}
                              disabled={pending}
                            >
                              操作
                              <ChevronDown className="h-3 w-3" />
                            </button>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </div>
        )}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-black/[0.04] pt-3">
          <span className={`${meta} tabular-nums`}>
            共 {total} 条 · 第 {page} / {pageCount} 页
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className={btnGhost}
              disabled={page <= 1 || pending}
              onClick={() => router.push(listHref(page - 1))}
            >
              上一页
            </button>
            <button
              type="button"
              className={btnGhost}
              disabled={page >= pageCount || pending}
              onClick={() => router.push(listHref(page + 1))}
            >
              下一页
            </button>
          </div>
        </div>
      </section>

      <ConfirmDialog
        open={dialog !== null}
        title={
          dialog?.kind === "release"
            ? "置入公共池"
            : dialog?.kind === "assign"
              ? "分配给成员"
              : dialog?.kind === "key"
                ? dialog.confirm
                  ? "确认进重点池"
                  : "降级回公海"
                : ""
        }
        description={
          dialog?.kind === "release"
            ? `「${dialog.account.name}」将失去负责人并进入公共池，其他人可以领用。`
            : dialog?.kind === "assign"
              ? `「${dialog.account.name}」将转给所选成员，并重新开始 90 天保护期。`
              : dialog?.kind === "key"
                ? `「${dialog.account.name}」将${dialog.confirm ? "进入重点池，可由主管定向分配" : "降级回普通公海"}。`
                : undefined
        }
        confirmLabel={
          dialog?.kind === "release"
            ? "确认置公"
            : dialog?.kind === "assign"
              ? "确认分配"
              : dialog?.kind === "key"
                ? dialog.confirm
                  ? "确认进重点池"
                  : "确认降级"
                : ""
        }
        danger={dialog?.kind === "release" || (dialog?.kind === "key" && !dialog.confirm)}
        pending={pending}
        confirmDisabled={confirmDisabled}
        onConfirm={handleDialogConfirm}
        onCancel={() => {
          if (!pending) {
            setDialog(null);
          }
        }}
      >
        {dialog?.kind === "release" ? (
          <label className="mb-4 block">
            <span className={fieldLabel}>置公原因 *</span>
            <Select
              className="w-full"
              value={reason}
              onValueChange={setReason}
              options={releaseReasons.map((item) => ({ value: item.code, label: item.label }))}
            />
            <span className={meta}>
              置公后客户会进入公共池，原因展示在客户名称下方；选项可在 CRM 设置的「自定义选项」里维护。
            </span>
          </label>
        ) : dialog?.kind === "assign" ? (
          <div className="mb-4 space-y-3">
            <label className="block">
              <span className={fieldLabel}>搜索成员</span>
              <input
                className={input}
                value={assignSearch}
                onChange={(event) => setAssignSearch(event.target.value)}
                maxLength={40}
                placeholder="输入姓名或部门筛选"
              />
            </label>
            <label className="block">
              <span className={fieldLabel}>分配给 *</span>
              <Select
                className="w-full"
                value={assignTo}
                onValueChange={setAssignTo}
                options={[
                  {
                    value: "",
                    label: visibleMembers.length > 0 ? "请选择成员" : "没有匹配的成员",
                  },
                  ...visibleMembers.map((member) => ({
                    value: member.id,
                    label: `${member.name}（${member.departmentName}）`,
                  })),
                ]}
              />
            </label>
            <label className="block">
              <span className={fieldLabel}>分配原因{reasonRequired ? " *" : "（选填）"}</span>
              <input
                className={input}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={200}
                placeholder={reasonRequired ? "重点池分配必须说明原因" : "如：区域对口"}
              />
            </label>
          </div>
        ) : dialog?.kind === "key" ? (
          <label className="mb-4 block">
            <span className={fieldLabel}>裁决原因 *</span>
            <input
              className={input}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={200}
              placeholder={dialog.confirm ? "如：年采购额达标" : "如：跟进后确认价值不足"}
            />
          </label>
        ) : null}
      </ConfirmDialog>

      <Modal
        open={claimAccountId !== null}
        title="领用申请审批"
        description={
          claimDialogAccount ? `${claimDialogAccount.name} · ${claimDialogAccount.code}` : undefined
        }
        pending={pending}
        onClose={() => {
          if (!pending) {
            setClaimAccountId(null);
          }
        }}
        footer={
          <button type="button" className={btnGhost} onClick={() => setClaimAccountId(null)}>
            关闭
          </button>
        }
      >
        {claimDialogRequests.length === 0 ? (
          <p className={emptyState}>暂无可审批的领用申请。</p>
        ) : (
          <ul className="divide-y divide-black/[0.04]">
            {claimDialogRequests.map((request) => (
              <li
                key={request.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
              >
                <div>
                  <p className="text-[13px] font-semibold text-zinc-900">
                    {request.requesterName}
                    <span className="ml-1.5 text-[11px] font-normal text-zinc-500">
                      {request.requesterLevel}
                    </span>
                  </p>
                  <p className={meta}>申请于 {formatDate(request.createdAt)}</p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    className={rowPrimary}
                    onClick={() => handleDecideClaim(request.id, true)}
                    disabled={pending}
                  >
                    批准
                  </button>
                  <button
                    type="button"
                    className={rowGhost}
                    onClick={() => handleDecideClaim(request.id, false)}
                    disabled={pending}
                  >
                    驳回
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Modal>

      {rowMenu ? (
        <div
          data-row-menu
          role="menu"
          className="fixed z-50 w-[168px] animate-[menu-in_0.14s_ease] overflow-hidden rounded-2xl border border-black/[0.06] bg-white p-1 shadow-[0_10px_30px_rgba(0,0,0,0.12)]"
          style={{ top: rowMenu.top, left: rowMenu.left }}
        >
          {rowMenu.items.map((item) => (
            <Fragment key={item.key}>
              <button
                type="button"
                role="menuitem"
                disabled={item.disabled || pending}
                onClick={() => {
                  setRowMenu(null);
                  item.onSelect();
                }}
                className={`block w-full whitespace-nowrap rounded-xl px-3 py-1.5 text-left text-[12px] font-medium transition-colors disabled:opacity-40 ${
                  item.tone === "danger"
                    ? "text-rose-600 hover:bg-rose-50"
                    : "text-zinc-700 hover:bg-apple-canvas"
                }`}
              >
                {item.label}
              </button>
            </Fragment>
          ))}
        </div>
      ) : null}
    </div>
  );
}
