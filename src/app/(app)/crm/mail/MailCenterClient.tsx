"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import {
  AlertCircle,
  Archive,
  Clock,
  Download,
  FileText,
  Forward,
  History,
  Inbox,
  MailOpen,
  Paperclip,
  PenLine,
  RefreshCw,
  ReplyAll,
  Reply,
  Search,
  Send,
  Trash2,
} from "lucide-react";

import { Select } from "@/components/ui/select";
import { Modal } from "@/components/ui/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { SkeletonGroup } from "@/components/ui/skeleton";
import { Pagination } from "@/components/ui/pagination";
import { MailSplitLayout } from "@/components/mail/MailSplitLayout";
import { toast } from "@/components/ui/toast";
import { EmptyState } from "@/components/knowledge/EmptyState";
import { createContact } from "@/app/(app)/crm/accounts/actions";
import {
  btnBlue,
  btnGhost,
  cardSurface,
  confirmField,
  fieldLabel,
  formGrid,
  headerRow,
  input,
  inputInvalid,
  meta,
  pageSubtitle,
  pageTitle,
} from "@/components/knowledge/tokens";
import type { DedupWarning } from "@/lib/crm/dedup";
import type {
  MailAccountOption,
  MailBackfillStatus,
  MailBackfillTaskItem,
  MailComposeLibrary,
  MailCrmOption,
  MailFolderCounts,
  MailFolderKey,
  MailListItem,
  MailMessageDetail,
  MailSyncSummary,
} from "@/lib/mail/types";
import { formatMailSize } from "@/lib/mail/format";

import {
  blockMailSender,
  cancelMailBackfill,
  claimMailMessage,
  deleteMailMessages,
  listCrmContacts,
  listMailBackfillTasks,
  moveMailMessages,
  openMailMessage,
  requestMailSync,
  setMailRead,
  startMailBackfill,
  syncMailAccount,
  undoMailArchive,
  type MailContactOption,
} from "./actions";

/** 页面打开时，只有账号最近同步时间早于该间隔才登记后台收信请求 */
const FOREGROUND_REQUEST_INTERVAL_MS = 5 * 60 * 1000;
const FOREGROUND_STAMP_PREFIX = "crm_mail_foreground_requested";

const FOLDER_ITEMS: { key: MailFolderKey; label: string; icon: typeof Inbox }[] = [
  { key: "inbox", label: "收件箱", icon: Inbox },
  { key: "unreplied", label: "待回复", icon: Clock },
  { key: "sent", label: "已发送", icon: Send },
  { key: "drafts", label: "草稿 / 发件箱", icon: FileText },
  { key: "trash", label: "垃圾箱", icon: Trash2 },
  { key: "unclaimed", label: "待认领", icon: AlertCircle },
];

const BACKFILL_STATUS: Record<MailBackfillStatus, { label: string; tone: string }> = {
  pending: { label: "排队中", tone: "bg-black/[0.05] text-zinc-500" },
  running: { label: "执行中", tone: "bg-apple-blue-soft text-apple-blue" },
  completed: { label: "已完成", tone: "bg-black/[0.05] text-zinc-600" },
  failed: { label: "失败", tone: "bg-rose-50 text-rose-600" },
  cancelled: { label: "已取消", tone: "bg-black/[0.05] text-zinc-500" },
};

/* 统一面板 + 发丝线：以下为邮件页内复用的安静控件与容器样式 */
const panel = cardSurface;
/** 工具栏 / 列表内的紧凑次级按钮：不带底色，悬停才提亮 */
const quietBtn =
  "inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2 text-[11px] font-medium text-zinc-600 transition-colors hover:bg-apple-canvas hover:text-zinc-900 disabled:pointer-events-none disabled:opacity-40";
/** 阅读区工具条按钮：比 quietBtn 略大的点击面 */
const toolBtn =
  "inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-zinc-600 transition-colors hover:bg-apple-canvas hover:text-zinc-900 disabled:pointer-events-none disabled:opacity-40";
const toolDangerBtn =
  "inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-zinc-600 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:pointer-events-none disabled:opacity-40";
/** 搜索动作：浅蓝实心按钮，与白底搜索框一眼区分（与左栏「写邮件」同高 36px） */
const searchBtn =
  "inline-flex h-9 shrink-0 items-center justify-center rounded-xl bg-apple-blue-soft px-3.5 text-[12px] font-semibold text-apple-blue transition-all duration-200 hover:bg-apple-blue/15 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40";
/** 列表搜索框：走统一控件规格，与左栏「写邮件」按钮对齐 */
const searchInput = "ui-control ui-search w-full pr-2.5";
const sideLabel = "px-2 pb-1 pt-4 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-400";
/** 左栏次级操作：一行一个、比主按钮更轻的灰底控件 */
const sideBtn =
  "inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-apple-canvas text-[12px] font-medium text-zinc-700 transition-all duration-200 hover:bg-apple-hover-strong active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100";

function folderCount(counts: MailFolderCounts, key: MailFolderKey): number {
  if (key === "inbox") return counts.inbox;
  if (key === "sent") return counts.sent;
  if (key === "drafts") return counts.drafts;
  if (key === "trash") return counts.trash;
  if (key === "unreplied") return counts.unreplied;
  return counts.unclaimed;
}

/** 固定时区与手动拼接：服务端与浏览器输出一致，避免时间造成水合不一致 */
const MAIL_DATETIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function mailTimeParts(value: string): Record<string, string> | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  const parts = MAIL_DATETIME_FORMATTER.formatToParts(date);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return {
    year: pick("year"),
    month: pick("month"),
    day: pick("day"),
    hour: pick("hour") === "24" ? "00" : pick("hour"),
    minute: pick("minute"),
  };
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  const parts = mailTimeParts(value);
  if (!parts) return "—";
  const now = mailTimeParts(new Date().toISOString());
  const year = now && parts.year === now.year ? "" : `${parts.year}/`;
  return `${year}${parts.month}/${parts.day} ${parts.hour}:${parts.minute}`;
}

function formatDateTime(value: string): string {
  const parts = mailTimeParts(value);
  return parts ? `${parts.year}/${parts.month}/${parts.day} ${parts.hour}:${parts.minute}` : "—";
}

/** 仅日期：与 formatDateTime 同一套固定时区口径，避免服务端/浏览器日期不一致 */
function formatDay(value: string): string {
  const parts = mailTimeParts(value);
  return parts ? `${parts.year}/${parts.month}/${parts.day}` : "—";
}

function mailFolderLabel(folder: string): string {
  if (folder === "sent") return "已发送";
  if (folder === "draft" || folder === "outbox") return "草稿 / 发件箱";
  if (folder === "trash") return "垃圾箱";
  return "收件箱";
}

/** 分页页码窗口已收敛到共享 Pagination 的 pageWindow */

function counterparty(message: MailListItem): string {
  if (message.folder === "sent" || message.folder === "draft" || message.folder === "outbox") {
    return message.toAddrs[0] || "(无收件人)";
  }
  return message.fromAddr || "(未知发件人)";
}

function buildQuery(input: {
  folder: MailFolderKey;
  account: string;
  q: string;
  unread: boolean;
  attachment: boolean;
  range: string;
  page: number;
  snapshot: string;
}): string {
  const params = new URLSearchParams();
  if (input.folder !== "inbox") params.set("folder", input.folder);
  if (input.account) params.set("account", input.account);
  if (input.q) params.set("q", input.q);
  if (input.unread) params.set("unread", "1");
  if (input.attachment) params.set("attachment", "1");
  if (input.range) params.set("range", input.range);
  if (input.page > 1) {
    params.set("page", String(input.page));
    // 第 2 页起冻结结果，避免新邮件导致重复/漏项
    if (input.snapshot) params.set("snapshot", input.snapshot);
  }
  const query = params.toString();
  return query ? `/crm/mail?${query}` : "/crm/mail";
}

/** 邮件列表回执状态文案：用于右栏头部的投递信息 */
function detailReceiptStatus(detail: MailMessageDetail): { text: string; tone: string } {
  if (detail.direction !== "out") {
    return { text: "—", tone: "text-zinc-400" };
  }
  const read = detail.mdnStatus === "read";
  const delivered = detail.dsnStatus === "delivered";
  if (read && delivered) return { text: "已送达 · 已读", tone: "text-zinc-500" };
  if (read) return { text: "已读", tone: "text-zinc-500" };
  if (detail.dsnStatus === "failed") return { text: "投递失败", tone: "text-rose-600" };
  if (detail.dsnStatus === "delayed") return { text: "延迟", tone: "text-amber-600" };
  if (delivered) return { text: "已送达", tone: "text-zinc-500" };
  if (detail.dsnRequested || detail.mdnRequested) return { text: "待送达", tone: "text-zinc-500" };
  return { text: "—", tone: "text-zinc-400" };
}

export function MailCenterClient({
  accounts,
  counts: initialCounts,
  messages: initialMessages,
  total: initialTotal,
  page,
  pageSize,
  folder,
  accountId,
  query,
  unreadOnly,
  attachmentsOnly,
  range,
  snapshot,
  initialVersion,
  pulseEnabled,
  pulseIntervalMs,
  pulseHidden,
  sseEnabled,
  focusMessageId,
  initialBackfillCrmAccountId,
  crmOptions,
  canOrganize,
  canSuppressionManage,
  canSend,
}: {
  accounts: MailAccountOption[];
  counts: MailFolderCounts;
  messages: MailListItem[];
  total: number;
  page: number;
  pageSize: number;
  folder: MailFolderKey;
  accountId: string;
  query: string;
  unreadOnly: boolean;
  attachmentsOnly: boolean;
  range: string;
  /** 第 2 页起进入该页时的时间戳；第 1 页为空串 */
  snapshot: string;
  /** 页面渲染时的内容版本，pulse 以它为基线判断是否需要静默替换 */
  initialVersion: string | null;
  /** 是否启用 pulse 轮询（MAIL_PULSE_ENABLED） */
  pulseEnabled: boolean;
  pulseIntervalMs: number;
  /** 标签页隐藏时是否继续轮询（MAIL_PULSE_HIDDEN） */
  pulseHidden: boolean;
  /** 是否启用 SSE 推送（MAIL_SSE_ENABLED）；失败时自动降级为轮询 */
  sseEnabled: boolean;
  /** 从 CRM 客户时间线等深链进入时要自动打开的邮件 ID */
  focusMessageId: string;
  /** 从客户详情「历史邮件补拉」进入时预选客户并打开补拉弹窗 */
  initialBackfillCrmAccountId: string;
  crmOptions: MailCrmOption[];
  /** 模板 / 常用语 / 签名：写邮件抽屉的插入素材 */
  library: MailComposeLibrary;
  canOrganize: boolean;
  canSuppressionManage: boolean;
  canSend: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [syncing, setSyncing] = useState(false);
  /** 列表、计数与总数改为本地状态：同步完成后静默替换，不整页刷新 */
  const [messages, setMessages] = useState(initialMessages);
  const [counts, setCounts] = useState(initialCounts);
  const [total, setTotal] = useState(initialTotal);
  /** 页面打开只登记一次后台收信请求（每会话每账号一次） */
  const foregroundRequested = useRef(false);
  /** 详情请求序号：快速切换邮件时丢弃过期响应 */
  const detailRequestRef = useRef(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState(query);
  /** 最近一次已提交的关键词：避免输入防抖与回车提交重复跳转 */
  const lastSearchRef = useRef(query);

  const [detail, setDetail] = useState<MailMessageDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  /** 右栏邮件头「详情」是否展开：收件人/抄送/投递状态默认收起 */
  const [metaOpen, setMetaOpen] = useState(false);
  /** 当前选中的邮件：右栏固定阅读区始终跟随该 id */
  const [selectedMailId, setSelectedMailId] = useState("");
  /** 客户归档/关联面板是否展开 */
  const [claimPanelOpen, setClaimPanelOpen] = useState(false);
  const [blockTarget, setBlockTarget] = useState<{
    address: string;
    messageId: string;
    accountEmail: string;
  } | null>(null);
  /** 页内确认弹窗：彻底删除单封 / 批量删除 / 撤销归并 */
  const [dangerConfirm, setDangerConfirm] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    run: () => void;
  } | null>(null);

  const [composeOpening, setComposeOpening] = useState(false);

  /** 当前阅读邮件已不在筛选结果中（静默刷新后保留右栏并提示） */
  const [missingFromList, setMissingFromList] = useState(false);
  /** 第 2 页停留期间有新邮件：提示回到第 1 页而不是静默替换 */
  const [newMailOnLaterPage, setNewMailOnLaterPage] = useState(false);
  /** pulse 轮询被 401/403 终止 */
  const [pulseStopped, setPulseStopped] = useState(false);
  const [pulseAccounts, setPulseAccounts] = useState<
    Record<string, { lastSyncAt: string | null; lastNewAt: string | null; locked: boolean }>
  >({});
  /** 首次收信期间的骨架屏，最多展示 10 秒，避免无 runner 时一直空转 */
  const [firstLoadGrace, setFirstLoadGrace] = useState(true);

  /** 列表滚动容器：静默刷新时按高度差做滚动锚定 */
  const listRef = useRef<HTMLUListElement | null>(null);
  const scrollAnchorRef = useRef<{ height: number; top: number } | null>(null);
  /** 列表请求序号：只接受最后一次响应，避免轮询与手动同步互相覆盖 */
  const listRequestRef = useRef(0);
  /** 当前筛选/分页指纹：导航后丢弃旧筛选的在途响应 */
  const listKey = `${folder}|${accountId}|${query}|${unreadOnly}|${attachmentsOnly}|${range}|${page}`;
  const listKeyRef = useRef(listKey);
  listKeyRef.current = listKey;
  /** 下一次列表变化是否来自静默刷新（保留阅读区）而不是导航 */
  const silentRefreshRef = useRef(false);
  /** 搜索框聚焦或输入未提交时暂停自动替换 */
  const searchPausedRef = useRef(false);
  const searchDirtyRef = useRef(false);
  /** pulse 版本基线：与页面渲染时的版本对齐 */
  const pulseVersionRef = useRef<string | null>(initialVersion);
  /** 429 限流后的限时重试次数：避免 SSE 事件在限流窗口内被永久丢弃 */
  const pulseRetryRef = useRef(0);
  const pageRef = useRef(page);
  pageRef.current = page;
  const filtersRef = useRef({ folder, accountId, query, unreadOnly, attachmentsOnly, range });
  filtersRef.current = { folder, accountId, query, unreadOnly, attachmentsOnly, range };
  const refreshRef = useRef<(options?: { anchorScroll?: boolean }) => Promise<boolean>>(
    async () => false,
  );
  const pulseCheckRef = useRef<() => Promise<"ok" | "stopped" | "failed">>(async () => "ok");
  /** SSE 连续失败后降级为 P1 轮询 */
  const [sseFailed, setSseFailed] = useState(false);
  searchDirtyRef.current = search.trim() !== query;

  const [claimAccountId, setClaimAccountId] = useState("");
  const [claimContactId, setClaimContactId] = useState("");
  const [claimContacts, setClaimContacts] = useState<MailContactOption[]>([]);
  const [claimContactsLoading, setClaimContactsLoading] = useState(false);
  const [newContactOpen, setNewContactOpen] = useState(false);
  const [newContactName, setNewContactName] = useState("");
  const [newContactEmail, setNewContactEmail] = useState("");
  /** 查重硬拦截：内联表单在按钮左侧提示并给邮箱红框 */
  const [newContactError, setNewContactError] = useState("");
  const [newContactEmailInvalid, setNewContactEmailInvalid] = useState(false);
  const [newContactWarning, setNewContactWarning] = useState<DedupWarning[] | null>(null);

  const [backfillOpen, setBackfillOpen] = useState(Boolean(initialBackfillCrmAccountId));
  const [backfillCustomerId, setBackfillCustomerId] = useState(initialBackfillCrmAccountId);
  const [backfillMonths, setBackfillMonths] = useState("12");
  const [backfillTasks, setBackfillTasks] = useState<MailBackfillTaskItem[]>([]);
  const [backfillLoading, setBackfillLoading] = useState(false);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  // 顶部同步状态：单个邮箱取自身摘要；「全部邮箱」按可见账号汇总
  const syncStatus = useMemo(() => {
    const relevant = accountId ? accounts.filter((account) => account.id === accountId) : accounts;
    const summaries = relevant
      .map((account) => account.lastSyncSummary)
      .filter((item): item is MailSyncSummary => item !== null);
    if (summaries.length === 0) {
      return null;
    }
    const latest = summaries.reduce((left, right) =>
      Date.parse(right.at) > Date.parse(left.at) ? right : left,
    );
    return {
      at: latest.at,
      inserted: summaries.reduce((sum, item) => sum + item.inserted, 0),
      skipped: summaries.reduce((sum, item) => sum + item.skipped, 0),
      blocked: summaries.reduce((sum, item) => sum + item.blocked, 0),
      archived: summaries.reduce((sum, item) => sum + item.archived, 0),
      hasMore: summaries.some((item) => item.hasMore),
      accountCount: summaries.length,
    };
  }, [accounts, accountId]);

  /** 当前可见账号的实时状态（来自 pulse）：后台同步中与最近同步时间 */
  const liveLocked = accountId
    ? Boolean(pulseAccounts[accountId]?.locked)
    : Object.values(pulseAccounts).some((item) => item.locked);
  const liveLastSync = accountId
    ? pulseAccounts[accountId]?.lastSyncAt ?? null
    : Object.values(pulseAccounts).reduce<string | null>(
        (latest, item) =>
          item.lastSyncAt && (!latest || Date.parse(item.lastSyncAt) > Date.parse(latest))
            ? item.lastSyncAt
            : latest,
        null,
      );
  /** 首次收信骨架屏：启用轮询、仍在宽限期内、且可见账号从未同步过 */
  const showFirstLoadSkeleton =
    pulseEnabled &&
    firstLoadGrace &&
    messages.length === 0 &&
    (accountId ? accounts.filter((account) => account.id === accountId) : accounts).some(
      (account) => account.canManage && !account.lastSyncAt,
    );

  const detailCanManage = detail
    ? accounts.find((item) => item.id === detail.accountId)?.canManage ?? false
    : false;
  const currentAccountCanManage = accountId
    ? accounts.find((item) => item.id === accountId)?.canManage ?? false
    : false;
  /** 未选定具体邮箱时按「存在可管理邮箱」判断；选定后只看当前邮箱 */
  const canBackfill = accountId ? currentAccountCanManage : canOrganize;
  const canSyncCurrent = accountId ? currentAccountCanManage : canOrganize;

  // 批量整理/删除只对「选中的邮件全部可管理」时开放，避免只读/仅发信共享的邮箱出现可点但必失败
  const canOrganizeSelection =
    selected.length > 0 &&
    selected.every((id) => {
      const message = messages.find((item) => item.id === id);
      return message ? (accounts.find((item) => item.id === message.accountId)?.canManage ?? false) : false;
    });

  /** 中栏顶部邮箱筛选：与左栏账号列表同源，保持「全部邮箱」在前 */
  const accountFilterOptions = [
    { value: "", label: "全部邮箱" },
    ...accounts.map((account) => ({ value: account.id, label: account.email })),
  ];

  useEffect(() => {
    setSearch(query);
    lastSearchRef.current = query;
  }, [query]);

  // 输入即过滤：停止输入 450ms 后按关键词刷新列表；回车立即搜索
  useEffect(() => {
    const next = search.trim();
    if (next === query || next === lastSearchRef.current) {
      return;
    }
    const timer = window.setTimeout(() => {
      lastSearchRef.current = next;
      navigate({ q: next, page: 1 });
    }, 450);
    return () => window.clearTimeout(timer);
    // navigate 为组件内函数，仅依赖关键词即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, query]);

  // 自动选中：深链指定邮件优先，否则列表第一封；
  // 静默刷新导致当前邮件不在结果中时保留右栏并提示，导航换列表时重选第一封
  useEffect(() => {
    const wasSilent = silentRefreshRef.current;
    silentRefreshRef.current = false;
    if (messages.length === 0) {
      if (selectedMailId && wasSilent) {
        setMissingFromList(true);
        return;
      }
      setSelectedMailId("");
      setDetail(null);
      setDetailLoading(false);
      setMissingFromList(false);
      return;
    }
    if (selectedMailId) {
      if (messages.some((message) => message.id === selectedMailId)) {
        setMissingFromList(false);
        return;
      }
      if (wasSilent) {
        setMissingFromList(true);
        return;
      }
    }
    const preferred =
      focusMessageId && messages.some((message) => message.id === focusMessageId)
        ? focusMessageId
        : messages[0].id;
    setMissingFromList(false);
    selectMessage(preferred, { markRead: Boolean(focusMessageId), force: true });
    // selectMessage 为组件内函数，不参与依赖，避免列表刷新时重复拉取
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, focusMessageId, selectedMailId]);

  // 上下方向键切换当前邮件；输入框/弹窗内不拦截
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (dangerConfirm || backfillOpen || blockTarget || newContactOpen) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (messages.length === 0) return;
      event.preventDefault();
      const currentIndex = messages.findIndex((message) => message.id === selectedMailId);
      const nextIndex =
        event.key === "ArrowDown"
          ? Math.min(messages.length - 1, currentIndex < 0 ? 0 : currentIndex + 1)
          : Math.max(0, currentIndex < 0 ? 0 : currentIndex - 1);
      const next = messages[nextIndex];
      if (!next || next.id === selectedMailId) return;
      if (next.folder === "draft" || next.folder === "outbox") {
        openDraft(next);
        return;
      }
      selectMessage(next.id, { markRead: true });
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, selectedMailId, dangerConfirm, backfillOpen, blockTarget, newContactOpen]);

  // 键盘切换后把选中项滚入可视区域
  useEffect(() => {
    if (!selectedMailId) return;
    document
      .querySelector<HTMLElement>(`[data-mail-id="${selectedMailId}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [selectedMailId]);

  useEffect(() => {
    setClaimContactId("");
    setClaimContacts([]);
    setNewContactOpen(false);
    setNewContactName("");
    setNewContactEmail("");
    if (!claimAccountId) {
      setClaimContactsLoading(false);
      return;
    }
    let cancelled = false;
    setClaimContactsLoading(true);
    const sender = (detail?.fromAddr ?? "").trim().toLowerCase();
    void (async () => {
      const result = await listCrmContacts({ crmAccountId: claimAccountId });
      if (cancelled) {
        return;
      }
      setClaimContactsLoading(false);
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      setClaimContacts(result.contacts);
      const matched = sender
        ? result.contacts.find((contact) => contact.email.toLowerCase() === sender)
        : undefined;
      if (matched) {
        setClaimContactId(matched.id);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [claimAccountId, detail?.fromAddr]);

  // 服务端 props 变化（导航或其它动作刷新）时同步回本地状态
  useEffect(() => {
    setMessages(initialMessages);
  }, [initialMessages]);
  useEffect(() => {
    setCounts(initialCounts);
  }, [initialCounts]);
  useEffect(() => {
    setTotal(initialTotal);
  }, [initialTotal]);

  // 服务端渲染出的版本就是 pulse 基线，避免导航后第一次轮询误判为「有新邮件」
  useEffect(() => {
    pulseVersionRef.current = initialVersion;
  }, [initialVersion]);

  // 回到第 1 页后不再保留「有新邮件」提示
  useEffect(() => {
    if (page <= 1) {
      setNewMailOnLaterPage(false);
    }
  }, [page]);

  /**
   * 页面打开不再等待 IMAP：只在账号最近同步时间落后时登记一次后台收信请求，
   * 每会话每账号只请求一次；列表更新交给静默刷新与后台收信。
   */
  useEffect(() => {
    if (foregroundRequested.current || !canSyncCurrent) {
      return;
    }
    const relevant = (
      accountId ? accounts.filter((item) => item.id === accountId) : accounts
    ).filter((item) => item.canManage);
    if (relevant.length === 0) {
      return;
    }
    const stale = relevant.some((item) => {
      const last = item.lastSyncAt ? Date.parse(item.lastSyncAt) : 0;
      return Date.now() - last >= FOREGROUND_REQUEST_INTERVAL_MS;
    });
    if (!stale) {
      return;
    }

    try {
      const stampKey = `${FOREGROUND_STAMP_PREFIX}:${accountId || "all"}`;
      const stamped = Number(window.sessionStorage.getItem(stampKey) ?? 0);
      if (Date.now() - stamped < FOREGROUND_REQUEST_INTERVAL_MS) {
        return;
      }
      window.sessionStorage.setItem(stampKey, String(Date.now()));
    } catch {
      // 隐私模式下拿不到 sessionStorage 时只按服务端同步时间判断
    }

    foregroundRequested.current = true;
    void requestMailSync({
      accountId: accountId || undefined,
      trigger: "foreground",
    }).catch(() => {
      // 后台请求失败静默处理，用户仍可手动点「收邮件 / 同步」
    });
  }, [accountId, accounts, canSyncCurrent]);

  // 首次收信骨架屏最多展示 10 秒，避免没有 runner 时一直空转
  useEffect(() => {
    const timer = window.setTimeout(() => setFirstLoadGrace(false), 10_000);
    return () => window.clearTimeout(timer);
  }, []);

  // 静默刷新后按高度差恢复滚动位置，新邮件插入顶部时不跳动
  useLayoutEffect(() => {
    const anchor = scrollAnchorRef.current;
    scrollAnchorRef.current = null;
    const element = listRef.current;
    if (!anchor || !element) {
      return;
    }
    element.scrollTop = Math.max(0, element.scrollHeight - anchor.height + anchor.top);
  }, [messages]);

  /**
   * pulse 轮询（P1）：可见时按间隔查询版本，变化后静默替换列表。
   * - SSE 健康时由事件驱动，不再轮询；SSE 失败后才降级到这里；
   * - 标签页隐藏时暂停（除非 MAIL_PULSE_HIDDEN=1），恢复可见立即查一次；
   * - 连续失败 2 次退避到 60 秒；401/403 直接停止。
   */
  useEffect(() => {
    const usePolling = pulseEnabled && (!sseEnabled || sseFailed);
    if (!usePolling || pulseStopped) {
      return;
    }
    let stopped = false;
    let timer: number | undefined;
    let failures = 0;

    const schedule = () => {
      if (stopped) {
        return;
      }
      const delay = failures >= 2 ? Math.max(pulseIntervalMs, 60_000) : pulseIntervalMs;
      timer = window.setTimeout(() => void run(), delay);
    };

    const run = async () => {
      if (stopped) {
        return;
      }
      if (document.visibilityState === "hidden" && !pulseHidden) {
        schedule();
        return;
      }
      if (searchPausedRef.current || searchDirtyRef.current) {
        schedule();
        return;
      }

      const result = await pulseCheckRef.current();
      if (result === "stopped") {
        stopped = true;
        setPulseStopped(true);
        return;
      }
      failures = result === "failed" ? failures + 1 : 0;
      schedule();
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible" && !stopped) {
        if (timer) {
          window.clearTimeout(timer);
        }
        void run();
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    schedule();
    return () => {
      stopped = true;
      if (timer) {
        window.clearTimeout(timer);
      }
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [pulseEnabled, pulseIntervalMs, pulseHidden, sseEnabled, sseFailed, pulseStopped]);

  /**
   * SSE 推送（P3）：收到事件后走与轮询相同的 pulse 检查。
   * 连接打开/重连成功先补一次 pulse；连续失败或连接被关闭时降级为 P1 轮询。
   */
  useEffect(() => {
    if (!sseEnabled || sseFailed) {
      return;
    }
    let failures = 0;
    let disposed = false;
    let source: EventSource | null = null;

    try {
      source = new EventSource("/api/mail/events");
    } catch {
      setSseFailed(true);
      return;
    }

    source.onopen = () => {
      failures = 0;
      // 重连成功先补齐断线期间的变化
      void pulseCheckRef.current();
    };
    source.onmessage = () => {
      if (disposed) {
        return;
      }
      void pulseCheckRef.current();
    };
    source.onerror = () => {
      if (disposed) {
        return;
      }
      failures += 1;
      // EventSource 会自行重连；关闭或连续失败 3 次后交给轮询
      if (source?.readyState === EventSource.CLOSED || failures >= 3) {
        disposed = true;
        source?.close();
        setSseFailed(true);
      }
    };

    return () => {
      disposed = true;
      source?.close();
    };
  }, [sseEnabled, sseFailed]);

  // 只有存在待处理补拉任务时才轮询；依赖用派生布尔，避免每次响应换数组引用重建定时器
  const hasPendingBackfill = backfillTasks.some(
    (task) => task.status === "pending" || task.status === "running",
  );
  useEffect(() => {
    if (!backfillOpen || !hasPendingBackfill) {
      return;
    }
    const timer = window.setInterval(() => {
      void loadBackfillTasks(true);
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [backfillOpen, hasPendingBackfill]);

  useEffect(() => {
    if (!initialBackfillCrmAccountId) {
      return;
    }
    void loadBackfillTasks();
  }, [initialBackfillCrmAccountId]);

  function navigate(next: {
    folder?: MailFolderKey;
    account?: string;
    q?: string;
    unread?: boolean;
    attachment?: boolean;
    range?: string;
    page?: number;
    /** 回第 1 页时传空串清除 snapshot */
    snapshot?: string;
  }) {
    const nextPage = next.page ?? 1;
    const nextSnapshot =
      nextPage > 1 ? (next.snapshot ?? snapshot) || new Date().toISOString() : "";
    router.push(
      buildQuery({
        folder: next.folder ?? folder,
        account: next.account ?? accountId,
        q: next.q ?? search,
        unread: next.unread ?? unreadOnly,
        attachment: next.attachment ?? attachmentsOnly,
        range: next.range ?? range,
        page: nextPage,
        snapshot: nextSnapshot,
      }),
    );
  }

  async function loadBackfillTasks(silent = false) {
    if (!silent) {
      setBackfillLoading(true);
    }
    const result = await listMailBackfillTasks();
    if (!silent) {
      setBackfillLoading(false);
    }
    if (result.ok) {
      setBackfillTasks(result.tasks);
    } else if (!silent) {
      toast(result.message, "error");
    }
  }

  function openBackfill() {
    setBackfillCustomerId("");
    setBackfillMonths("12");
    setBackfillOpen(true);
    void loadBackfillTasks();
  }

  function submitBackfill() {
    if (!backfillCustomerId) {
      return;
    }
    startTransition(async () => {
      const result = await startMailBackfill({
        crmAccountId: backfillCustomerId,
        months: backfillMonths,
      });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        await loadBackfillTasks(true);
      }
    });
  }

  function cancelBackfillTask(taskId: string) {
    startTransition(async () => {
      const result = await cancelMailBackfill({ taskId });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        await loadBackfillTasks(true);
      }
    });
  }

  function toggleSelect(id: string) {
    setSelected((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  }

  function selectAll() {
    setSelected((current) =>
      current.length === messages.length ? [] : messages.map((message) => message.id),
    );
  }

  function runBulk(action: () => Promise<{ ok: boolean; message: string }>) {
    startTransition(async () => {
      const result = await action();
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setSelected([]);
        router.refresh();
      }
    });
  }

  function bulkRead(read: boolean) {
    if (selected.length === 0) return;
    runBulk(() => setMailRead({ ids: selected, read }));
  }

  function bulkMove(target: "inbox" | "sent" | "draft" | "trash") {
    if (selected.length === 0) return;
    runBulk(() => moveMailMessages({ ids: selected, folder: target }));
  }

  /**
   * 切换当前邮件：右栏固定阅读区实时加载详情。
   * markRead=false 用于自动选中第一封时只预览、不改变未读状态。
   */
  function selectMessage(id: string, options: { markRead?: boolean; force?: boolean } = {}) {
    if (!options.force && id === selectedMailId && detail?.id === id) {
      return;
    }
    const requestId = detailRequestRef.current + 1;
    detailRequestRef.current = requestId;
    setSelectedMailId(id);
    setDetailLoading(true);
    setDetail(null);
    setClaimPanelOpen(false);
    setMetaOpen(false);
    setClaimAccountId("");
    setClaimContactId("");
    setClaimContacts([]);
    setNewContactOpen(false);
    setNewContactName("");
    setNewContactEmail("");
    const markRead = options.markRead ?? true;
    startTransition(async () => {
      const result = await openMailMessage({ id, markRead });
      if (requestId !== detailRequestRef.current) {
        return;
      }
      setDetailLoading(false);
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      setDetail(result.detail);
      if (markRead) {
        router.refresh();
      }
    });
  }

  /** 写邮件统一在独立标签页打开；关联客户由写邮件页按来源与收件人邮箱自动匹配 */
  function openComposeWindow(params: Record<string, string>) {
    if (!canSend) {
      toast("当前没有可发信的邮箱，请先在邮件设置中绑定并启用", "error");
      return;
    }
    setComposeOpening(true);
    const search = new URLSearchParams(params);
    if (accountId) {
      search.set("account", accountId);
    }
    window.open(`/crm/mail/compose?${search.toString()}`, "_blank", "noopener,noreferrer");
    window.setTimeout(() => setComposeOpening(false), 400);
  }

  function openCompose() {
    openComposeWindow({});
  }

  /** 草稿不是只读详情：直接到独立写邮件页继续编辑或发送 */
  function openDraft(message: MailListItem) {
    if (!canSend) {
      toast("当前没有可发信的邮箱，请先在邮件设置中绑定并启用", "error");
      return;
    }
    openComposeWindow({ draftId: message.id });
  }

  function handleOpen(message: MailListItem) {
    if (message.folder === "draft" || message.folder === "outbox") {
      openDraft(message);
      return;
    }
    selectMessage(message.id, { markRead: true });
  }

  /** 回复发件人：新标签页写邮件，自动引用原邮件主题与正文 */
  function replyCurrent() {
    if (!detail) {
      return;
    }
    openComposeWindow({ replyTo: detail.id });
  }

  /** 回复发件人及抄送人 */
  function replyAllCurrent() {
    if (!detail) {
      return;
    }
    openComposeWindow({ replyTo: detail.id, mode: "replyAll" });
  }

  /** 转发：新标签页写邮件，带上原邮件正文与附件 */
  function forwardCurrent() {
    if (!detail) {
      return;
    }
    openComposeWindow({ forwardOf: detail.id });
  }

  /** pulse 检查：版本变化时静默替换列表；轮询与 SSE 共用同一套逻辑 */
  async function checkMailPulse(): Promise<"ok" | "stopped" | "failed"> {
    // 搜索框聚焦/输入期间暂停自动替换：SSE 事件与轮询都走这里
    if (searchPausedRef.current || searchDirtyRef.current) {
      return "ok";
    }
    const filters = filtersRef.current;
    const params = new URLSearchParams();
    if (filters.folder !== "inbox") params.set("folder", filters.folder);
    if (filters.accountId) params.set("account", filters.accountId);
    if (filters.query) params.set("q", filters.query);
    if (filters.unreadOnly) params.set("unread", "1");
    if (filters.attachmentsOnly) params.set("attachment", "1");
    if (filters.range) params.set("range", filters.range);

    try {
      const response = await fetch(`/api/mail/pulse?${params.toString()}`, {
        cache: "no-store",
      });
      if (response.status === 401 || response.status === 403) {
        return "stopped";
      }
      // 服务端会话级限流（10 秒 3 次）：本轮跳过并限时重试，避免事件被永久丢弃
      if (response.status === 429) {
        if (
          pulseRetryRef.current < 3 &&
          (document.visibilityState !== "hidden" || pulseHidden)
        ) {
          pulseRetryRef.current += 1;
          window.setTimeout(() => {
            void pulseCheckRef.current();
          }, 4_000);
        }
        return "ok";
      }
      pulseRetryRef.current = 0;
      if (!response.ok) {
        return "failed";
      }
      const data = (await response.json()) as {
        version: string | null;
        accounts: Array<{
          id: string;
          lastSyncAt: string | null;
          lastNewAt: string | null;
          locked: boolean;
        }>;
      };
      const nextAccounts: Record<
        string,
        { lastSyncAt: string | null; lastNewAt: string | null; locked: boolean }
      > = {};
      for (const account of data.accounts) {
        nextAccounts[account.id] = {
          lastSyncAt: account.lastSyncAt,
          lastNewAt: account.lastNewAt ?? null,
          locked: Boolean(account.locked),
        };
      }
      setPulseAccounts(nextAccounts);

      const changed = Boolean(data.version) && data.version !== pulseVersionRef.current;
      if (data.version) {
        pulseVersionRef.current = data.version;
      }
      if (changed) {
        if (pageRef.current > 1) {
          setNewMailOnLaterPage(true);
        } else {
          await refreshRef.current({ anchorScroll: true });
        }
      }
      return "ok";
    } catch {
      return "failed";
    }
  }
  pulseCheckRef.current = checkMailPulse;

  /** 静默刷新列表与计数：与页面同源的只读接口，不整页刷新、不丢筛选 */
  async function refreshMailList(options: { anchorScroll?: boolean } = {}): Promise<boolean> {
    const requestId = listRequestRef.current + 1;
    listRequestRef.current = requestId;
    const requestKey = listKeyRef.current;

    const params = new URLSearchParams();
    if (folder !== "inbox") params.set("folder", folder);
    if (accountId) params.set("account", accountId);
    if (query) params.set("q", query);
    if (unreadOnly) params.set("unread", "1");
    if (attachmentsOnly) params.set("attachment", "1");
    if (range) params.set("range", range);
    if (page > 1) {
      params.set("page", String(page));
      if (snapshot) params.set("snapshot", snapshot);
    }

    try {
      const response = await fetch(`/api/mail/messages?${params.toString()}`, {
        cache: "no-store",
      });
      if (!response.ok) {
        return false;
      }
      const data = (await response.json()) as {
        messages: MailListItem[];
        counts: MailFolderCounts;
        total: number;
      };
      // 只接受最后一次请求，且筛选/分页未变化，避免慢响应覆盖新结果
      if (requestId !== listRequestRef.current || requestKey !== listKeyRef.current) {
        return false;
      }
      if (options.anchorScroll && listRef.current && listRef.current.scrollTop > 0) {
        scrollAnchorRef.current = {
          height: listRef.current.scrollHeight,
          top: listRef.current.scrollTop,
        };
      }
      silentRefreshRef.current = true;
      setMessages(data.messages);
      setCounts(data.counts);
      setTotal(data.total);
      // 批量选择对账：移除已不在列表中的 ID，保留仍存在的
      setSelected((current) => {
        const visible = new Set(data.messages.map((message) => message.id));
        const next = current.filter((id) => visible.has(id));
        return next.length === current.length ? current : next;
      });
      return true;
    } catch {
      return false;
    }
  }
  refreshRef.current = refreshMailList;

  /**
   * 同步按钮：「全部邮箱」只登记后台请求并立即返回；
   * 选中具体邮箱时才走单账号同步，租约被占用提示「后台同步中」而不是等待。
   */
  function syncMailbox() {
    if (syncing) return;
    if (!accountId) {
      startTransition(async () => {
        const result = await requestMailSync({ trigger: "manual" });
        toast(result.message || "已提交后台队列，列表将陆续更新", result.ok ? "success" : "error");
      });
      return;
    }
    setSyncing(true);
    startTransition(async () => {
      try {
        const result = await syncMailAccount({ accountId });
        if (!result.ok) {
          toast(result.message, result.code === "busy" ? "info" : "error");
          return;
        }
        toast(result.message, "success");
        await refreshMailList();
      } finally {
        setSyncing(false);
      }
    });
  }

  function markCurrentUnread() {
    if (!detail) return;
    const id = detail.id;
    startTransition(async () => {
      const result = await setMailRead({ ids: [id], read: false });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setDetail((current) => (current && current.id === id ? { ...current, isRead: false } : current));
        router.refresh();
      }
    });
  }

  function trashCurrent() {
    if (!detail) return;
    const id = detail.id;
    startTransition(async () => {
      const result = await moveMailMessages({ ids: [id], folder: "trash" });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setSelectedMailId("");
        setDetail(null);
        router.refresh();
      }
    });
  }

  function restoreCurrent() {
    if (!detail) return;
    const id = detail.id;
    startTransition(async () => {
      const result = await moveMailMessages({ ids: [id], folder: "inbox" });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setSelectedMailId("");
        setDetail(null);
        router.refresh();
      }
    });
  }

  function deleteCurrent() {
    if (!detail) return;
    const id = detail.id;
    setDangerConfirm({
      title: "彻底删除邮件",
      description: "彻底删除后不可恢复，确定删除这封邮件吗？",
      confirmLabel: "彻底删除",
      run: () => {
        startTransition(async () => {
          const result = await deleteMailMessages({ ids: [id] });
          toast(result.message, result.ok ? "success" : "error");
          setDangerConfirm(null);
          if (result.ok) {
            setSelectedMailId("");
            setDetail(null);
            router.refresh();
          }
        });
      },
    });
  }

  function bulkDelete() {
    if (selected.length === 0) return;
    const ids = selected;
    setDangerConfirm({
      title: "批量彻底删除",
      description: `彻底删除选中的 ${ids.length} 封邮件？删除后不可恢复。`,
      confirmLabel: "彻底删除",
      run: () => {
        startTransition(async () => {
          const result = await deleteMailMessages({ ids });
          toast(result.message, result.ok ? "success" : "error");
          setDangerConfirm(null);
          if (result.ok) {
            setSelected([]);
            router.refresh();
          }
        });
      },
    });
  }

  function blockSender() {
    if (!detail || !detail.fromAddr) return;
    setBlockTarget({
      address: detail.fromAddr,
      messageId: detail.id,
      accountEmail: detail.accountEmail,
    });
  }

  function confirmBlockSender() {
    if (!blockTarget) return;
    startTransition(async () => {
      const result = await blockMailSender({
        address: blockTarget.address,
        messageId: blockTarget.messageId,
      });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setBlockTarget(null);
        router.refresh();
      }
    });
  }

  /** 认领时顺手建档：复用 CRM 的新建联系人动作，写入后直接选中新联系人 */
  function submitNewContact(confirmWarnings: boolean) {
    if (!claimAccountId) return;
    const name = newContactName.trim();
    if (!name) {
      toast("请填写联系人姓名", "error");
      return;
    }
    const accountIdForContact = claimAccountId;
    const email = newContactEmail.trim();
    startTransition(async () => {
      const result = await createContact({
        accountId: accountIdForContact,
        name,
        jobTitle: "",
        roleType: "",
        mobile: "",
        phone: "",
        email,
        wechat: "",
        whatsapp: "",
        isPrimary: false,
        confirmWarnings,
      });
      if (!result.ok) {
        if (result.code === "dedup_warning" && result.warnings?.length) {
          setNewContactError("");
          setNewContactEmailInvalid(false);
          setNewContactWarning(result.warnings);
          return;
        }
        if (result.code === "dedup_block") {
          setNewContactError(result.message);
          setNewContactEmailInvalid(true);
          document.getElementById("mail-new-contact-email")?.focus();
          return;
        }
        setNewContactError(result.message);
        toast(result.message, "error");
        return;
      }
      setNewContactError("");
      setNewContactEmailInvalid(false);
      toast(result.message);
      const reloaded = await listCrmContacts({ crmAccountId: accountIdForContact });
      if (reloaded.ok) {
        setClaimContacts(reloaded.contacts);
      }
      setClaimContactId(result.contactId);
      setNewContactOpen(false);
      setNewContactName("");
      setNewContactEmail("");
    });
  }

  function claimCurrent() {
    if (!detail || !claimAccountId) return;
    const messageId = detail.id;
    startTransition(async () => {
      const result = await claimMailMessage({
        messageId,
        crmAccountId: claimAccountId,
        crmContactId: claimContactId || undefined,
      });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setClaimAccountId("");
        setClaimContactId("");
        setClaimContacts([]);
        selectMessage(messageId, { markRead: false, force: true });
        router.refresh();
      }
    });
  }

  /** 撤销归并：删除归档时写入的联系记录，邮件恢复为待认领 */
  function undoArchive() {
    if (!detail) return;
    const messageId = detail.id;
    const target = detail.crmAccountName || "该客户";
    setDangerConfirm({
      title: "撤销归并",
      description: `撤销后会把「${target}」下的这封邮件联系记录删除，邮件恢复为待认领。确定撤销？`,
      confirmLabel: "确认撤销",
      run: () => {
        startTransition(async () => {
          const result = await undoMailArchive({ messageId });
          toast(result.message, result.ok ? "success" : "error");
          setDangerConfirm(null);
          if (result.ok) {
            selectMessage(messageId, { markRead: false, force: true });
            router.refresh();
          }
        });
      },
    });
  }

  return (
    <div className="w-full">
      <div className={headerRow}>
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-400">
            CRM · 邮件
          </p>
          <h1 className={`${pageTitle} mt-1.5`}>邮件管理</h1>
          <p className={`${pageSubtitle} mt-2`}>
            左侧切换邮箱与文件夹，中栏浏览列表，右侧阅读正文与附件；↑ ↓ 可快速切换邮件。
          </p>
        </div>
      </div>

      {syncStatus ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[11px] text-zinc-400">
          <span className="min-w-0 truncate">
            上次收信
            <span className="ml-1.5 tabular-nums text-zinc-600">{formatDate(syncStatus.at)}</span>
            <span className="px-1.5 text-zinc-300">·</span>
            {accountId
              ? accounts.find((item) => item.id === accountId)?.email ?? "当前邮箱"
              : `全部邮箱（${syncStatus.accountCount} 个）`}
          </span>
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1 tabular-nums">
            {[
              { label: "新增", value: syncStatus.inserted, tone: "text-zinc-700" },
              {
                label: "跳过",
                value: syncStatus.skipped,
                tone: syncStatus.skipped > 0 ? "text-amber-600" : "text-zinc-700",
              },
              {
                label: "黑名单",
                value: syncStatus.blocked,
                tone: syncStatus.blocked > 0 ? "text-rose-600" : "text-zinc-700",
              },
              { label: "归档", value: syncStatus.archived, tone: "text-zinc-700" },
            ].map((item) => (
              <span key={item.label} className="flex items-center gap-1 whitespace-nowrap">
                <span className="text-zinc-400">{item.label}</span>
                <span className={`font-semibold ${item.tone}`}>{item.value}</span>
              </span>
            ))}
          </span>
          {syncStatus.hasMore ? (
            <span className="shrink-0 whitespace-nowrap text-[11px] text-amber-600">
              还有更多待拉取
            </span>
          ) : null}
        </div>
      ) : null}

      {!syncStatus && liveLastSync ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-zinc-400">
          <span className="min-w-0 truncate">
            上次收信
            <span className="ml-1.5 tabular-nums text-zinc-600">{formatDate(liveLastSync)}</span>
          </span>
          {liveLocked ? <span className="text-apple-blue">后台同步中</span> : null}
        </div>
      ) : null}

      {pulseStopped ? (
        <p className="mt-2 text-[11px] text-amber-600">实时更新已停止，请重新登录后再试。</p>
      ) : null}

      <div className="mt-5 grid items-start gap-4 lg:grid-cols-[228px_minmax(0,1fr)]">
        <aside className={`${panel} p-2.5`}>
          <button
            type="button"
            className={`${btnBlue} w-full justify-center`}
            onClick={() => openCompose()}
            disabled={pending || !canSend}
          >
            <span className="inline-flex items-center gap-1.5">
              <PenLine className="h-3.5 w-3.5" />
              写邮件
            </span>
          </button>
          <div className="mt-1.5 flex flex-col gap-1.5">
            <button
              type="button"
              className={sideBtn}
              onClick={syncMailbox}
              disabled={pending || syncing || !canSyncCurrent}
              title={
                canSyncCurrent
                  ? accountId
                    ? "立即收信并同步当前邮箱"
                    : "登记后台收信请求，列表将陆续更新"
                  : "当前邮箱只读，无法同步"
              }
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin motion-reduce:animate-none" : ""}`} />
              {accountId ? (syncing ? "同步中…" : "收邮件 / 同步") : "全部收信"}
            </button>
            <button
              type="button"
              className={sideBtn}
              onClick={openBackfill}
              disabled={pending || !canBackfill}
            >
              <History className="h-3.5 w-3.5" />
              历史补拉
            </button>
            {liveLocked ? (
              <p className="px-1 pt-0.5 text-[10px] leading-relaxed text-apple-blue">
                后台同步中，列表将自动更新
              </p>
            ) : null}
          </div>

          <p className={sideLabel}>文件夹</p>
          <div className="flex flex-col gap-0.5">
            {FOLDER_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = folder === item.key;
              const count = folderCount(counts, item.key);
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => navigate({ folder: item.key, page: 1 })}
                  className={`flex items-center justify-between gap-2 rounded-full px-2.5 py-1.5 text-[12px] transition-colors ${
                    active
                      ? "bg-apple-blue-soft font-semibold text-apple-blue"
                      : "text-zinc-600 hover:bg-apple-canvas hover:text-zinc-900"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    {item.key === "inbox" && counts.inboxUnread > 0 ? (
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                          active ? "bg-white/80 text-apple-blue" : "bg-apple-blue-soft text-apple-blue"
                        }`}
                      >
                        {counts.inboxUnread}
                      </span>
                    ) : null}
                    <span className="text-[10px] tabular-nums text-zinc-400">{count}</span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mt-3 border-t border-black/[0.05] pt-1">
            <p className={sideLabel}>邮箱账号</p>
            <Select
              className="w-full"
              value={accountId}
              onValueChange={(value) => navigate({ account: value, page: 1 })}
              options={accountFilterOptions}
              aria-label="选择邮箱账号"
            />
            {accounts.length === 0 ? (
              <p className="mt-2 rounded-lg bg-apple-canvas px-2.5 py-2 text-[11px] leading-relaxed text-zinc-500">
                还没有绑定邮箱，请先到「邮件设置」绑定。
              </p>
            ) : null}
          </div>
        </aside>

        <MailSplitLayout
          list={
            <>
            <div className="flex flex-col gap-2 border-b border-black/[0.05] px-3 py-2.5">
              <form
                className="flex min-w-0 items-center gap-1.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  lastSearchRef.current = search.trim();
                  navigate({ q: search.trim(), page: 1 });
                }}
              >
                <div className="relative min-w-0 flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-zinc-400" />
                  <input
                    className={searchInput}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    onFocus={() => {
                      searchPausedRef.current = true;
                    }}
                    onBlur={() => {
                      searchPausedRef.current = false;
                    }}
                    placeholder="搜索邮件"
                    aria-label="搜索邮件"
                  />
                </div>
                <button type="submit" className={searchBtn} disabled={pending}>
                  搜索
                </button>
              </form>
              <div className="flex flex-wrap items-center gap-1.5">
                <div className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-apple-canvas p-0.5">
                  <button
                    type="button"
                    className={
                      unreadOnly
                        ? "whitespace-nowrap rounded-full bg-white px-2.5 py-1 text-[11px] font-semibold text-zinc-900 shadow-pill"
                        : "whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium text-zinc-500 transition-colors hover:text-zinc-900"
                    }
                    onClick={() => navigate({ unread: !unreadOnly, page: 1 })}
                    disabled={pending}
                    aria-pressed={unreadOnly}
                    title="只看未读邮件"
                  >
                    未读
                  </button>
                  <button
                    type="button"
                    className={
                      attachmentsOnly
                        ? "whitespace-nowrap rounded-full bg-white px-2.5 py-1 text-[11px] font-semibold text-zinc-900 shadow-pill"
                        : "whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium text-zinc-500 transition-colors hover:text-zinc-900"
                    }
                    onClick={() => navigate({ attachment: !attachmentsOnly, page: 1 })}
                    disabled={pending}
                    aria-pressed={attachmentsOnly}
                    title="只看带附件的邮件"
                  >
                    附件
                  </button>
                </div>
                <div className="ml-auto w-[112px] shrink-0">
                  <Select
                    className="w-full"
                    value={range}
                    onValueChange={(value) => navigate({ range: value, page: 1 })}
                    options={[
                      { value: "", label: "全部时间" },
                      { value: "7d", label: "近 7 天" },
                      { value: "30d", label: "近 30 天" },
                      { value: "90d", label: "近 90 天" },
                    ]}
                  />
                </div>
              </div>
            </div>

            {selected.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 bg-apple-blue-soft/40 px-3 py-2">
                <span className="mr-0.5 shrink-0 text-[11px] font-semibold tabular-nums text-apple-blue">
                  已选 {selected.length} 封
                </span>
                <button type="button" className={quietBtn} onClick={selectAll} disabled={pending}>
                  {selected.length === messages.length ? "取消全选" : "全选本页"}
                </button>
                <span className="mx-0.5 h-3 w-px shrink-0 bg-black/[0.08]" aria-hidden />
                <button type="button" className={quietBtn} onClick={() => bulkRead(true)} disabled={pending}>
                  设为已读
                </button>
                <button type="button" className={quietBtn} onClick={() => bulkRead(false)} disabled={pending}>
                  设为未读
                </button>
                {canOrganizeSelection ? (
                  <>
                    {folder === "trash" ? (
                      <button
                        type="button"
                        className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-full px-2 text-[11px] font-medium text-rose-600 transition-colors hover:bg-rose-50 disabled:opacity-40"
                        onClick={bulkDelete}
                        disabled={pending}
                      >
                        彻底删除
                      </button>
                    ) : (
                      <button type="button" className={quietBtn} onClick={() => bulkMove("trash")} disabled={pending}>
                        移到垃圾箱
                      </button>
                    )}
                    <div className="w-[120px] shrink-0">
                      <Select
                        value=""
                        onValueChange={(value) => {
                          if (value) {
                            bulkMove(value as "inbox" | "sent" | "draft");
                          }
                        }}
                        options={[
                          { value: "", label: "移动到…" },
                          { value: "inbox", label: "收件箱" },
                          { value: "sent", label: "已发送" },
                          { value: "draft", label: "草稿 / 发件箱" },
                        ]}
                      />
                    </div>
                  </>
                ) : null}
                <button
                  type="button"
                  className="ml-auto shrink-0 rounded-full px-2 py-1 text-[11px] text-zinc-500 transition-colors hover:bg-white hover:text-zinc-800"
                  onClick={() => setSelected([])}
                >
                  取消选择
                </button>
              </div>
            ) : null}

            {newMailOnLaterPage ? (
              <div className="flex items-center justify-between gap-2 border-b border-black/[0.05] bg-apple-blue-soft/50 px-3 py-2 text-[11px] text-apple-blue">
                <span>有新邮件到达；当前页已冻结，不会插入重复项。</span>
                <button
                  type="button"
                  className="shrink-0 whitespace-nowrap font-semibold transition-opacity hover:opacity-70"
                  onClick={() => {
                    setNewMailOnLaterPage(false);
                    navigate({ page: 1, snapshot: "" });
                  }}
                >
                  回到第 1 页
                </button>
              </div>
            ) : null}

            {missingFromList ? (
              <div className="flex items-center justify-between gap-2 border-b border-black/[0.05] bg-amber-50/60 px-3 py-2 text-[11px] text-amber-700">
                <span>当前阅读的邮件已不在筛选结果中，右栏内容已保留。</span>
                <button
                  type="button"
                  className="shrink-0 whitespace-nowrap font-semibold transition-opacity hover:opacity-70"
                  onClick={() => {
                    setMissingFromList(false);
                    setSelectedMailId("");
                    setDetail(null);
                  }}
                >
                  切到列表第一封
                </button>
              </div>
            ) : null}

            {messages.length === 0 && showFirstLoadSkeleton ? (
              <SkeletonGroup
                label="正在收取邮件"
                className="flex flex-col gap-2 border-t border-black/[0.05] px-3 py-3"
              >
                {Array.from({ length: 6 }, (_, index) => (
                  <span key={index} className="block h-9 rounded-lg bg-black/[0.05]" />
                ))}
              </SkeletonGroup>
            ) : messages.length === 0 ? (
              <EmptyState className="m-3">
                {query || unreadOnly || attachmentsOnly || range ? (
                  <span className="inline-flex flex-col items-center gap-2">
                    <span>没有匹配的邮件，换个关键词或调整筛选条件试试。</span>
                    <button
                      type="button"
                      className={btnGhost}
                      onClick={() => {
                        setSearch("");
                        navigate({ q: "", unread: false, attachment: false, range: "", page: 1 });
                      }}
                    >
                      清空筛选
                    </button>
                  </span>
                ) : folder === "inbox" ? (
                  "收件箱还没有邮件；收信同步接入后，来信会自动出现在这里。"
                ) : folder === "unclaimed" ? (
                  "没有待认领的来信。"
                ) : folder === "unreplied" ? (
                  "没有超过 24 小时未回复的客户邮件。"
                ) : (
                  "这个文件夹暂时是空的。"
                )}
              </EmptyState>
            ) : (
              <ul
                ref={listRef}
                className="max-h-[52vh] min-h-0 flex-1 divide-y divide-black/[0.04] overflow-y-auto border-t border-black/[0.05] lg:max-h-[600px]"
              >
                {messages.map((message) => {
                  const active = selectedMailId === message.id;
                  return (
                    <li key={message.id} className="group relative">
                      <div
                        data-mail-id={message.id}
                        role="button"
                        tabIndex={0}
                        aria-current={active}
                        onClick={() => handleOpen(message)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            handleOpen(message);
                          }
                        }}
                        className={`flex cursor-pointer items-start gap-2 px-3 py-2.5 text-[12px] transition-colors ${
                          active ? "bg-apple-blue-soft" : "bg-white hover:bg-apple-hover-tint"
                        }`}
                      >
                        <span
                          className={`mt-[3px] shrink-0 transition-opacity ${
                            selected.includes(message.id)
                              ? "opacity-100"
                              : "opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
                          }`}
                        >
                          <input
                            type="checkbox"
                            className="h-3.5 w-3.5 rounded border-zinc-300"
                            checked={selected.includes(message.id)}
                            onClick={(event) => event.stopPropagation()}
                            onChange={() => toggleSelect(message.id)}
                            aria-label={`选择 ${message.subject}`}
                          />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline gap-2">
                            <p
                              className={`min-w-0 flex-1 truncate ${
                                message.isRead ? "text-zinc-600" : "font-semibold text-zinc-900"
                              }`}
                            >
                              {!message.isRead ? (
                                <span
                                  className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-apple-blue align-middle"
                                  aria-label="未读"
                                />
                              ) : null}
                              {message.crmAccountName || counterparty(message)}
                            </p>
                            <span
                              className={`shrink-0 text-[10px] tabular-nums ${
                                message.isRead ? "text-zinc-400" : "font-medium text-zinc-500"
                              }`}
                            >
                              {formatDate(message.date)}
                            </span>
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5">
                            <p
                              className={`min-w-0 flex-1 truncate text-[12px] tracking-[-0.01em] ${
                                message.isRead ? "text-zinc-700" : "font-semibold text-zinc-900"
                              }`}
                            >
                              {message.snippet || message.subject}
                            </p>
                            {message.hasAttachments ? (
                              <Paperclip
                                className="h-3 w-3 shrink-0 text-zinc-400"
                                aria-label="含附件"
                              />
                            ) : null}
                          </div>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="mt-auto border-t border-black/[0.05] px-3 py-1.5">
              {total > 30 ? (
                <Pagination
                  variant="numbered"
                  page={page}
                  pageCount={totalPages}
                  summary={`当前页 ${messages.length} 封`}
                  jump
                  pending={pending}
                  onPageChange={(next) => navigate({ page: next })}
                />
              ) : (
                <span className="shrink-0 text-[10px] tabular-nums text-zinc-400">
                  当前页 {messages.length} 封
                </span>
              )}
            </div>
            </>
          }
          detail={
            <>
            {detailLoading ? (
              <div className="flex-1 px-6 py-5" aria-busy="true">
                <SkeletonGroup label="正在读取邮件" className="motion-reduce:animate-none">
                  <div className="h-3.5 w-2/3 rounded-full bg-black/[0.06]" />
                  <div className="mt-2.5 h-2.5 w-1/3 rounded-full bg-black/[0.04]" />
                  <div className="mt-6 space-y-2.5">
                    <div className="h-2.5 w-full rounded-full bg-black/[0.04]" />
                    <div className="h-2.5 w-11/12 rounded-full bg-black/[0.04]" />
                    <div className="h-2.5 w-full rounded-full bg-black/[0.04]" />
                    <div className="h-2.5 w-3/4 rounded-full bg-black/[0.04]" />
                    <div className="h-2.5 w-5/6 rounded-full bg-black/[0.04]" />
                  </div>
                </SkeletonGroup>
              </div>
            ) : !detail ? (
              <div className="flex min-h-[360px] flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
                <Inbox className="h-7 w-7 text-zinc-300" />
                <p className="text-[13px] font-medium text-zinc-700">选择一封邮件查看正文</p>
                <p className="max-w-[280px] text-[11px] leading-relaxed text-zinc-400">
                  中栏邮件会在右侧直接打开；也可用 ↑ ↓ 方向键快速切换。
                </p>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-0.5 border-b border-black/[0.05] px-2 py-1.5">
                  <button type="button" className={toolBtn} onClick={replyCurrent} disabled={pending || !canSend}>
                    <Reply className="h-3.5 w-3.5" />
                    回复
                  </button>
                  <button type="button" className={toolBtn} onClick={replyAllCurrent} disabled={pending || !canSend}>
                    <ReplyAll className="h-3.5 w-3.5" />
                    全部回复
                  </button>
                  <button type="button" className={toolBtn} onClick={forwardCurrent} disabled={pending || !canSend}>
                    <Forward className="h-3.5 w-3.5" />
                    转发
                  </button>
                  <span className="mx-1 h-3.5 w-px shrink-0 bg-black/[0.06]" aria-hidden />
                  {detailCanManage && detail.crmAccountName ? (
                    <button type="button" className={toolBtn} onClick={undoArchive} disabled={pending}>
                      <Archive className="h-3.5 w-3.5" />
                      撤销归档
                    </button>
                  ) : detailCanManage && crmOptions.length > 0 ? (
                    <button
                      type="button"
                      className={
                        claimPanelOpen
                          ? "inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-apple-blue-soft px-2 text-[12px] font-semibold text-apple-blue"
                          : toolBtn
                      }
                      onClick={() => setClaimPanelOpen((current) => !current)}
                      disabled={pending}
                    >
                      <Archive className="h-3.5 w-3.5" />
                      关联客户
                    </button>
                  ) : null}
                  <button type="button" className={toolBtn} onClick={markCurrentUnread} disabled={pending}>
                    <MailOpen className="h-3.5 w-3.5" />
                    标记未读
                  </button>
                  {canSuppressionManage && detailCanManage && detail.direction === "in" && detail.fromAddr ? (
                    <button type="button" className={toolBtn} onClick={blockSender} disabled={pending}>
                      加入黑名单
                    </button>
                  ) : null}
                  {detailCanManage ? (
                    <div className="ml-auto flex items-center gap-0.5">
                      {detail.folder === "trash" ? (
                        <>
                          <button type="button" className={toolBtn} onClick={restoreCurrent} disabled={pending}>
                            恢复
                          </button>
                          <button type="button" className={toolDangerBtn} onClick={deleteCurrent} disabled={pending}>
                            <Trash2 className="h-3.5 w-3.5" />
                            彻底删除
                          </button>
                        </>
                      ) : (
                        <button type="button" className={toolDangerBtn} onClick={trashCurrent} disabled={pending}>
                          <Trash2 className="h-3.5 w-3.5" />
                          移到垃圾箱
                        </button>
                      )}
                    </div>
                  ) : null}
                </div>

                <div className="border-b border-black/[0.05] px-6 py-4">
                  <h2 className="break-words text-[17px] font-semibold leading-snug tracking-[-0.02em] text-zinc-900">
                    {detail.subject}
                  </h2>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {detail.crmAccountName ? (
                      <span className="inline-flex max-w-full rounded-full bg-black/[0.04] px-2 py-0.5 text-[10.5px] font-medium text-zinc-600">
                        <span className="truncate">
                          {detail.crmAccountCode ? (
                            <>
                              {detail.crmAccountId ? (
                                <Link
                                  href={`/crm/archives/${detail.crmAccountId}?tab=interactions`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title="在新标签页打开客户档案的联系记录"
                                  className="rounded-sm underline-offset-2 transition-colors hover:text-apple-blue hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-apple-blue"
                                >
                                  {detail.crmAccountCode}
                                </Link>
                              ) : (
                                detail.crmAccountCode
                              )}
                              {" · "}
                            </>
                          ) : null}
                          {detail.crmAccountName}
                          {detail.crmContactName ? ` / ${detail.crmContactName}` : ""}
                        </span>
                      </span>
                    ) : (
                      <span className="rounded-full bg-black/[0.04] px-2 py-0.5 text-[10.5px] font-medium text-zinc-500">
                        未关联客户
                      </span>
                    )}
                    <span className="rounded-full bg-black/[0.04] px-2 py-0.5 text-[10.5px] font-medium text-zinc-500">
                      {mailFolderLabel(detail.folder)}
                    </span>
                    {detailReceiptStatus(detail).text !== "—" ? (
                      <span
                        className={`rounded-full bg-black/[0.04] px-2 py-0.5 text-[10.5px] font-medium ${
                          detailReceiptStatus(detail).tone
                        }`}
                      >
                        {detailReceiptStatus(detail).text}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      className="ml-auto shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-apple-canvas hover:text-zinc-900"
                      onClick={() => setMetaOpen((current) => !current)}
                      aria-expanded={metaOpen}
                    >
                      {metaOpen ? "收起" : "详情"}
                    </button>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11.5px] text-zinc-500">
                    <span className="min-w-0 max-w-[42%] truncate" title={detail.fromAddr}>
                      {detail.fromAddr || "—"}
                    </span>
                    <span className="shrink-0 text-zinc-300">→</span>
                    <span
                      className="min-w-0 max-w-[42%] truncate"
                      title={detail.toAddrs.join(", ")}
                    >
                      {detail.toAddrs[0] || "—"}
                      {detail.toAddrs.length > 1 ? ` 等 ${detail.toAddrs.length} 人` : ""}
                    </span>
                    <span className="shrink-0 text-zinc-300">·</span>
                    <span className="shrink-0 tabular-nums">
                      {formatDateTime(detail.receivedAt ?? detail.sentAt ?? "")}
                    </span>
                  </div>
                  {metaOpen ? (
                    <dl className="mt-3 grid grid-cols-[52px_minmax(0,1fr)] gap-x-2 gap-y-1.5 rounded-xl bg-apple-canvas/70 p-3 text-[11.5px]">
                      <dt className="text-zinc-400">发件人</dt>
                      <dd className="min-w-0 break-all text-zinc-700">{detail.fromAddr || "—"}</dd>
                      <dt className="text-zinc-400">收件人</dt>
                      <dd className="min-w-0 break-all text-zinc-700">
                        {detail.toAddrs.join(", ") || "—"}
                      </dd>
                      {detail.ccAddrs.length > 0 ? (
                        <>
                          <dt className="text-zinc-400">抄送</dt>
                          <dd className="min-w-0 break-all text-zinc-700">
                            {detail.ccAddrs.join(", ")}
                          </dd>
                        </>
                      ) : null}
                      <dt className="text-zinc-400">投递状态</dt>
                      <dd className={`font-medium ${detailReceiptStatus(detail).tone}`}>
                        {detailReceiptStatus(detail).text}
                      </dd>
                      <dt className="text-zinc-400">邮箱</dt>
                      <dd className="min-w-0 break-all text-zinc-700">{detail.accountEmail}</dd>
                    </dl>
                  ) : null}
                </div>

                <div className="flex-1 overflow-y-auto px-6 py-4">
                  {detail.thread.length > 0 ? (
                    <div className="border-b border-black/[0.06] pb-3">
                      <p className="text-[11px] font-medium text-zinc-400">
                        本会话共 {detail.thread.length + 1} 封
                      </p>
                      <ul className="mt-1 divide-y divide-black/[0.04]">
                        {detail.thread.map((item) => (
                          <li key={item.id}>
                            <button
                              type="button"
                              className="flex w-full items-center gap-2 py-1.5 text-left transition-colors hover:text-apple-blue"
                              onClick={() => selectMessage(item.id, { markRead: true })}
                            >
                              <span
                                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                  item.isRead ? "bg-zinc-200" : "bg-apple-blue"
                                }`}
                              />
                              <span className="min-w-0 flex-1 truncate text-[12px] text-zinc-700">
                                {item.direction === "out" ? "我：" : ""}
                                {item.subject}
                              </span>
                              <span className="shrink-0 text-[10px] tabular-nums text-zinc-400">
                                {formatDate(item.date)}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  <div className={detail.thread.length > 0 ? "pt-4" : ""}>
                    {detail.bodyHtml ? (
                      <div
                        className="break-words text-[13.5px] leading-[1.8] text-zinc-700 [&_a]:text-apple-blue [&_img]:max-w-full [&_table]:max-w-full"
                        dangerouslySetInnerHTML={{ __html: detail.bodyHtml }}
                      />
                    ) : (
                      <pre className="whitespace-pre-wrap break-words font-sans text-[13.5px] leading-[1.8] text-zinc-700">
                        {detail.bodyText || "（无正文）"}
                      </pre>
                    )}
                  </div>

                  {detail.attachments.length > 0 ? (
                    <div className="mt-6">
                      <p className="text-[11px] font-medium text-zinc-400">
                        附件（{detail.attachments.length}）
                      </p>
                      <ul className="mt-1 divide-y divide-black/[0.04]">
                        {detail.attachments.map((attachment) => {
                          const canPreview = /^(image\/(png|jpeg|gif|webp)|application\/pdf)$/i.test(
                            attachment.mime,
                          );
                          const isImage = /^image\/(png|jpeg|gif|webp)$/i.test(attachment.mime);
                          return (
                            <li key={attachment.id} className="flex items-center gap-2.5 py-2.5">
                              {isImage ? (
                                <a
                                  href={`/api/mail/attachments/${attachment.id}?inline=1`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="h-9 w-9 shrink-0 overflow-hidden rounded-lg border border-black/[0.06] bg-apple-canvas"
                                  title="在新标签页预览"
                                >
                                  <img
                                    src={`/api/mail/attachments/${attachment.id}?inline=1`}
                                    alt={attachment.filename}
                                    className="h-full w-full object-cover"
                                    loading="lazy"
                                  />
                                </a>
                              ) : (
                                <FileText className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                              )}
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-[12px] text-zinc-800">{attachment.filename}</p>
                                <p className="text-[10px] tabular-nums text-zinc-400">
                                  {formatMailSize(attachment.sizeBytes)}
                                </p>
                              </div>
                              {canPreview ? (
                                <a
                                  href={`/api/mail/attachments/${attachment.id}?inline=1`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex h-7 shrink-0 items-center rounded-full px-2 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-apple-canvas hover:text-zinc-900"
                                >
                                  预览
                                </a>
                              ) : null}
                              <a
                                href={`/api/mail/attachments/${attachment.id}`}
                                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2 text-[11px] font-medium text-apple-blue transition-colors hover:bg-apple-blue-soft"
                              >
                                <Download className="h-3 w-3" />
                                下载
                              </a>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ) : null}

                  {claimPanelOpen && detailCanManage && !detail.crmAccountName && crmOptions.length > 0 ? (
                    <div className="mt-4 rounded-xl bg-apple-canvas/70 p-3">
                      <p className="text-[11px] font-medium text-zinc-500">认领到客户</p>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <div className="min-w-[220px] flex-1">
                          <Select
                            className="w-full"
                            value={claimAccountId}
                            onValueChange={setClaimAccountId}
                            options={[
                              { value: "", label: "选择客户" },
                              ...crmOptions.map((option) => ({
                                value: option.id,
                                label: `${option.code} · ${option.name}`,
                              })),
                            ]}
                          />
                        </div>
                        {claimAccountId ? (
                          <div className="min-w-[200px] flex-1">
                            <Select
                              className="w-full"
                              value={claimContactId}
                              onValueChange={setClaimContactId}
                              disabled={claimContactsLoading}
                              options={[
                                {
                                  value: "",
                                  label: claimContactsLoading
                                    ? "加载联系人…"
                                    : claimContacts.length === 0
                                      ? "该客户暂无联系人"
                                      : "不指定联系人",
                                },
                                ...claimContacts.map((contact) => ({
                                  value: contact.id,
                                  label: `${contact.name}${contact.email ? ` · ${contact.email}` : ""}${
                                    contact.isPrimary ? "（主要）" : ""
                                  }`,
                                })),
                              ]}
                            />
                          </div>
                        ) : null}
                        <button
                          type="button"
                          className={btnBlue}
                          onClick={claimCurrent}
                          disabled={pending || !claimAccountId}
                        >
                          认领并归档
                        </button>
                      </div>
                      {claimAccountId ? (
                        <div className="mt-2">
                          {newContactOpen ? (
                            <div className="flex flex-wrap items-end gap-2 rounded-xl border border-black/[0.06] bg-white px-3 py-2.5">
                              <label className="min-w-[140px] flex-1">
                                <span className={fieldLabel}>联系人姓名</span>
                                <input
                                  className={input}
                                  value={newContactName}
                                  onChange={(event) => setNewContactName(event.target.value)}
                                  maxLength={60}
                                  placeholder="发件人姓名"
                                />
                              </label>
                              <label className="min-w-[180px] flex-1">
                                <span className={fieldLabel}>邮箱</span>
                                <input
                                  id="mail-new-contact-email"
                                  className={
                                    newContactEmailInvalid ? `${input} ${inputInvalid}` : input
                                  }
                                  aria-invalid={newContactEmailInvalid || undefined}
                                  value={newContactEmail}
                                  onChange={(event) => {
                                    setNewContactEmail(event.target.value);
                                    setNewContactError("");
                                    setNewContactEmailInvalid(false);
                                  }}
                                  maxLength={320}
                                  placeholder="默认填入发件人邮箱"
                                />
                              </label>
                              {newContactError ? (
                                <span className="mr-auto max-w-[240px] text-[11px] leading-relaxed text-rose-600">
                                  {newContactError}
                                </span>
                              ) : null}
                              <button
                                type="button"
                                className={btnGhost}
                                onClick={() => {
                                  setNewContactOpen(false);
                                  setNewContactError("");
                                  setNewContactEmailInvalid(false);
                                }}
                                disabled={pending}
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                className={btnBlue}
                                onClick={() => submitNewContact(false)}
                                disabled={pending || !newContactName.trim()}
                              >
                                保存联系人
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              className="text-[11px] font-medium text-apple-blue hover:underline"
                              onClick={() => {
                                setNewContactEmail(detail.fromAddr);
                                setNewContactName("");
                                setNewContactOpen(true);
                              }}
                            >
                              + 新建联系人
                            </button>
                          )}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </>
            )}
            </>
          }
        />
      </div>

      <Modal
        open={backfillOpen}
        title="按域名历史补拉"
        description="按客户企业邮箱域名回填最长 24 个月的来信与去信；同一邮箱同一时刻只运行 1 个任务"
        pending={pending}
        onClose={() => {
          if (!pending) {
            setBackfillOpen(false);
          }
        }}
        footer={
          <>
            <button
              type="button"
              className={btnGhost}
              onClick={() => setBackfillOpen(false)}
              disabled={pending}
            >
              关闭
            </button>
            <button
              type="button"
              className={btnBlue}
              onClick={submitBackfill}
              disabled={pending || !backfillCustomerId}
            >
              {pending ? "提交中…" : "开始补拉"}
            </button>
          </>
        }
      >
        <div className="grid gap-4">
          <div className={formGrid}>
            <label>
              <span className={fieldLabel}>客户 *</span>
              <Select
                className="w-full"
                value={backfillCustomerId}
                onValueChange={setBackfillCustomerId}
                options={[
                  { value: "", label: "选择客户" },
                  ...crmOptions.map((option) => ({
                    value: option.id,
                    label: `${option.code} · ${option.name}`,
                  })),
                ]}
              />
            </label>
            <label>
              <span className={fieldLabel}>补拉区间</span>
              <Select
                className="w-full"
                value={backfillMonths}
                onValueChange={setBackfillMonths}
                options={[
                  { value: "6", label: "最近 6 个月" },
                  { value: "12", label: "最近 12 个月" },
                  { value: "24", label: "最近 24 个月（上限）" },
                ]}
              />
            </label>
          </div>
          <p className={meta}>
            只补拉客户企业域名的邮件，gmail、qq、163 等公共邮箱域名会自动跳过；单次最长 24
            个月，需要更早历史请分段触发。后台低优先级执行，可随时取消。
          </p>

          <div>
            <div className="flex items-center justify-between gap-2">
              <p className={fieldLabel}>最近任务</p>
              {backfillLoading ? <span className="text-[10px] text-zinc-400">刷新中…</span> : null}
            </div>
            {backfillTasks.length === 0 ? (
              <p className="mt-2 rounded-xl bg-apple-canvas px-3 py-3 text-[11px] text-zinc-500">
                还没有补拉任务。
              </p>
            ) : (
              <ul className="mt-2 max-h-[320px] divide-y divide-black/[0.04] overflow-y-auto rounded-xl border border-black/[0.05]">
                {backfillTasks.map((task) => {
                  const status = BACKFILL_STATUS[task.status];
                  return (
                    <li key={task.id} className="px-3 py-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-[12px] font-medium text-zinc-800">
                            {task.accountEmail}
                          </p>
                          <p className="mt-0.5 truncate text-[10px] text-zinc-400">
                            {task.crmAccountName || "未关联客户"} · {task.domain} ·{" "}
                            {task.phase === "inbox" ? "补收件箱" : "补已发送"} ·{" "}
                            {formatDay(task.windowStart)} 至 {formatDay(task.windowEnd)}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <span
                            className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-medium ${status.tone}`}
                          >
                            {status.label}
                          </span>
                          {task.status === "pending" || task.status === "running" ? (
                            <button
                              type="button"
                              className="whitespace-nowrap rounded-lg px-2 py-1 text-[10px] font-medium text-zinc-500 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                              onClick={() => cancelBackfillTask(task.id)}
                              disabled={pending}
                            >
                              取消
                            </button>
                          ) : null}
                        </div>
                      </div>
                      <p className="mt-1 text-[10px] tabular-nums text-zinc-500">
                        已处理 {task.processed} 封 · 新增 {task.inserted} · 跳过 {task.skipped}
                      </p>
                      {task.error ? (
                        <p className="mt-1 break-words text-[10px] text-rose-600">{task.error}</p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={blockTarget !== null}
        title="加入黑名单"
        danger
        confirmLabel="确认加入黑名单"
        pending={pending}
        onCancel={() => {
          if (!pending) {
            setBlockTarget(null);
          }
        }}
        onConfirm={confirmBlockSender}
        description={
          blockTarget
            ? `发件人 ${blockTarget.address} 将加入黑名单，当前邮箱 ${blockTarget.accountEmail} 中的同类邮件会默认移入垃圾箱。`
            : undefined
        }
      >
        <div className={confirmField}>
          <p className="font-medium text-zinc-700">检索范围仅限当前邮箱的收件箱：</p>
          <ul className="list-disc space-y-1 pl-4">
            <li>发件人姓名相同；</li>
            <li>发件人邮箱地址相同（忽略大小写与首尾空格）；</li>
            <li>邮件正文内容相同（已忽略空白与换行，过短内容不参与匹配）。</li>
          </ul>
          <p className="text-zinc-400">
            垃圾箱、已发送、草稿等目录不会被改动；后续来自该地址的新邮件也会直接进入垃圾箱。
          </p>
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={dangerConfirm !== null}
        title={dangerConfirm?.title ?? ""}
        description={dangerConfirm?.description}
        confirmLabel={dangerConfirm?.confirmLabel}
        danger
        pending={pending}
        onCancel={() => {
          if (!pending) {
            setDangerConfirm(null);
          }
        }}
        onConfirm={() => dangerConfirm?.run()}
      />

      {/* 联系人强提醒：确认后带 confirmWarnings 重新提交 */}
      <ConfirmDialog
        open={newContactWarning !== null}
        title="发现疑似重复"
        description="以下为提醒信号，确认后仍会保存联系人；如确为同一客户，请取消并改用客户合并。"
        confirmLabel="确认继续"
        pending={pending}
        onCancel={() => setNewContactWarning(null)}
        onConfirm={() => {
          setNewContactWarning(null);
          submitNewContact(true);
        }}
      >
        {newContactWarning ? (
          <ul className="mt-2 space-y-1 text-[12px] leading-relaxed text-zinc-600">
            {newContactWarning.map((item, index) => (
              <li key={`${item.reason}-${index}`}>{item.message}</li>
            ))}
          </ul>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
