"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  FileText,
  Forward,
  History,
  Inbox,
  Paperclip,
  PenLine,
  RefreshCw,
  Reply,
  Search,
  Send,
  Settings2,
  Trash2,
  X,
} from "lucide-react";

import { Select } from "@/components/ui/select";
import { Modal } from "@/components/ui/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useColumnResize } from "@/components/ui/use-column-resize";
import { toast } from "@/components/ui/toast";
import { EmptyState } from "@/components/knowledge/EmptyState";
import { createContact } from "@/app/(app)/crm/accounts/actions";
import {
  btnBlue,
  btnGhost,
  fieldLabel,
  formGrid,
  headerRow,
  input,
  meta,
  pageSubtitle,
  pageTitle,
} from "@/components/knowledge/tokens";
import type {
  MailAccountOption,
  MailBackfillStatus,
  MailBackfillTaskItem,
  MailComposeLibrary,
  MailComposePrefill,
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
  setMailRead,
  startMailBackfill,
  syncMailAccount,
  undoMailArchive,
  type MailContactOption,
} from "./actions";
import { MailComposeDrawer, type MailComposeDrawerHandle } from "./MailComposeDrawer";

const COLUMN_STORAGE_KEY = "crm_mail_columns_config";
/** 进入邮件中心时的自动增量同步：同一标签页与账号最近同步过就跳过 */
const AUTO_SYNC_INTERVAL_MS = 2 * 60 * 1000;
const AUTO_SYNC_STAMP_KEY = "crm_mail_auto_sync_at";
/** 与服务端 sendMail 的限制保持一致 */
const COMPOSE_MAX_ATTACHMENTS = 10;
const COMPOSE_MAX_FILE_BYTES = 25 * 1024 * 1024;
const COMPOSE_MAX_TOTAL_BYTES = 40 * 1024 * 1024;

type ColumnKey = "counterparty" | "date" | "status" | "size" | "account";

const COLUMN_OPTIONS: { key: ColumnKey; label: string }[] = [
  { key: "counterparty", label: "发件人 / 收件人" },
  { key: "date", label: "日期" },
  { key: "status", label: "状态" },
  { key: "size", label: "大小" },
  { key: "account", label: "邮箱账号" },
];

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
  running: { label: "执行中", tone: "bg-blue-50 text-blue-600" },
  completed: { label: "已完成", tone: "bg-emerald-50 text-emerald-700" },
  failed: { label: "失败", tone: "bg-rose-50 text-rose-600" },
  cancelled: { label: "已取消", tone: "bg-black/[0.05] text-zinc-500" },
};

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

function mailFolderLabel(folder: string): string {
  if (folder === "sent") return "已发送";
  if (folder === "draft" || folder === "outbox") return "草稿 / 发件箱";
  if (folder === "trash") return "垃圾箱";
  return "收件箱";
}

/** 回执状态：送达与已读合并展示，未请求回执或非发件邮件显示 — */
function receiptStatus(message: MailListItem): { text: string; tone: string } {
  if (message.folder !== "sent" || message.direction !== "out") {
    return { text: "—", tone: "text-zinc-300" };
  }
  const read = message.mdnStatus === "read";
  const delivered = message.dsnStatus === "delivered";
  if (read && delivered) {
    return { text: "已送达 · 已读", tone: "text-emerald-600" };
  }
  if (read) {
    return { text: "已读", tone: "text-emerald-600" };
  }
  if (message.dsnStatus === "failed") {
    return { text: "投递失败", tone: "text-rose-600" };
  }
  if (message.dsnStatus === "delayed") {
    return { text: "延迟", tone: "text-amber-600" };
  }
  if (delivered) {
    return { text: "已送达", tone: "text-emerald-600" };
  }
  if (message.dsnRequested || message.mdnRequested) {
    return { text: "待送达", tone: "text-zinc-400" };
  }
  return { text: "—", tone: "text-zinc-300" };
}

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
}): string {
  const params = new URLSearchParams();
  if (input.folder !== "inbox") params.set("folder", input.folder);
  if (input.account) params.set("account", input.account);
  if (input.q) params.set("q", input.q);
  if (input.unread) params.set("unread", "1");
  if (input.attachment) params.set("attachment", "1");
  if (input.range) params.set("range", input.range);
  if (input.page > 1) params.set("page", String(input.page));
  const query = params.toString();
  return query ? `/crm/mail?${query}` : "/crm/mail";
}

/** 邮件列表可拖动列：主题列保持自适应，其余列可调宽 */
const MAIL_COLUMN_DEFAULT_WIDTHS: Record<ColumnKey, number> = {
  counterparty: 160,
  date: 112,
  status: 110,
  size: 76,
  account: 180,
};
const MAIL_COLUMN_MIN_WIDTHS: Record<ColumnKey, number> = {
  counterparty: 120,
  date: 96,
  status: 90,
  size: 64,
  account: 120,
};

export function MailCenterClient({
  accounts,
  counts,
  messages,
  total,
  page,
  pageSize,
  folder,
  accountId,
  query,
  unreadOnly,
  attachmentsOnly,
  range,
  focusMessageId,
  initialBackfillCrmAccountId,
  crmOptions,
  library,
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
  const autoSyncStarted = useRef(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState(query);

  const [detail, setDetail] = useState<MailMessageDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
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

  const [composeOpen, setComposeOpen] = useState(false);
  const [composePrefill, setComposePrefill] = useState<MailComposePrefill | null>(null);
  const [composePreferredAccountId, setComposePreferredAccountId] = useState("");
  const composeRef = useRef<MailComposeDrawerHandle | null>(null);

  const [columns, setColumns] = useState<Record<ColumnKey, boolean>>({
    counterparty: true,
    date: true,
    status: true,
    size: true,
    account: true,
  });
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [mailColumnWidths, setMailColumnWidths] = useState<{ key: ColumnKey; width: number; visible: boolean }[]>(
    () =>
      (Object.keys(MAIL_COLUMN_DEFAULT_WIDTHS) as ColumnKey[]).map((key) => ({
        key,
        width: MAIL_COLUMN_DEFAULT_WIDTHS[key],
        visible: true,
      })),
  );
  const startColumnResize = useColumnResize<
    ColumnKey,
    { key: ColumnKey; width: number; visible: boolean }
  >(
    mailColumnWidths,
    setMailColumnWidths,
    (key, width) => Math.max(MAIL_COLUMN_MIN_WIDTHS[key], Math.round(width)),
    { compensateNeighbor: false },
  );
  const [claimAccountId, setClaimAccountId] = useState("");
  const [claimContactId, setClaimContactId] = useState("");
  const [claimContacts, setClaimContacts] = useState<MailContactOption[]>([]);
  const [claimContactsLoading, setClaimContactsLoading] = useState(false);
  const [newContactOpen, setNewContactOpen] = useState(false);
  const [newContactName, setNewContactName] = useState("");
  const [newContactEmail, setNewContactEmail] = useState("");

  const [backfillOpen, setBackfillOpen] = useState(Boolean(initialBackfillCrmAccountId));
  const [backfillCustomerId, setBackfillCustomerId] = useState(initialBackfillCrmAccountId);
  const [backfillMonths, setBackfillMonths] = useState("12");
  const [backfillTasks, setBackfillTasks] = useState<MailBackfillTaskItem[]>([]);
  const [backfillLoading, setBackfillLoading] = useState(false);

  const sendAccounts = useMemo(() => accounts.filter((account) => account.canSend), [accounts]);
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

  useEffect(() => {
    setSearch(query);
  }, [query]);

  // 深链（如 CRM 客户时间线的「邮件」入口）进入时自动打开对应邮件
  const focusOpened = useRef(false);
  useEffect(() => {
    if (!focusMessageId || focusOpened.current) {
      return;
    }
    focusOpened.current = true;
    openDetail(focusMessageId);
  }, [focusMessageId]);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(COLUMN_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<Record<ColumnKey, boolean>>;
      setColumns((current) => ({
        counterparty: parsed.counterparty ?? current.counterparty,
        date: parsed.date ?? current.date,
        status: parsed.status ?? current.status,
        size: parsed.size ?? current.size,
        account: parsed.account ?? current.account,
      }));
    } catch {
      // 配置损坏时静默回退默认列
    }
  }, []);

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

  useEffect(() => {
    if (autoSyncStarted.current || !canSyncCurrent) {
      return;
    }
    autoSyncStarted.current = true;

    const relevant = accountId ? accounts.filter((item) => item.id === accountId) : accounts;
    if (relevant.length === 0) {
      return;
    }
    // 以最久未同步的账号为准，避免新增账号一直不触发
    const oldest = Math.min(
      ...relevant.map((item) => (item.lastSyncAt ? Date.parse(item.lastSyncAt) : 0)),
    );
    if (Date.now() - oldest < AUTO_SYNC_INTERVAL_MS) {
      return;
    }
    try {
      const stamped = Number(window.sessionStorage.getItem(AUTO_SYNC_STAMP_KEY) ?? 0);
      if (Date.now() - stamped < AUTO_SYNC_INTERVAL_MS) {
        return;
      }
      window.sessionStorage.setItem(AUTO_SYNC_STAMP_KEY, String(Date.now()));
    } catch {
      // 隐私模式下拿不到 sessionStorage 时只按服务端同步时间判断
    }

    void (async () => {
      setSyncing(true);
      try {
        const result = await syncMailAccount({ accountId: accountId || undefined });
        if (result.ok && result.message.includes("新增")) {
          toast(result.message, "success");
        }
        router.refresh();
      } catch {
        // 自动同步失败静默处理，用户仍可手动点「收邮件 / 同步」
      } finally {
        setSyncing(false);
      }
    })();
  }, [accountId, accounts, canSyncCurrent, router]);

  useEffect(() => {
    if (!backfillOpen) {
      return;
    }
    if (!backfillTasks.some((task) => task.status === "pending" || task.status === "running")) {
      return;
    }
    const timer = window.setInterval(() => {
      void loadBackfillTasks(true);
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [backfillOpen, backfillTasks]);

  useEffect(() => {
    if (!initialBackfillCrmAccountId) {
      return;
    }
    void loadBackfillTasks();
  }, [initialBackfillCrmAccountId]);

  useEffect(() => {
    if (!detail) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [detail]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || pending || !detail) return;
      setDetail(null);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [detail, pending]);

  function navigate(next: {
    folder?: MailFolderKey;
    account?: string;
    q?: string;
    unread?: boolean;
    attachment?: boolean;
    range?: string;
    page?: number;
  }) {
    router.push(
      buildQuery({
        folder: next.folder ?? folder,
        account: next.account ?? accountId,
        q: next.q ?? search,
        unread: next.unread ?? unreadOnly,
        attachment: next.attachment ?? attachmentsOnly,
        range: next.range ?? range,
        page: next.page ?? 1,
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

  function toggleColumn(key: ColumnKey) {
    setColumns((current) => {
      const next = { ...current, [key]: !current[key] };
      try {
        window.localStorage.setItem(COLUMN_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // 忽略本地存储失败
      }
      return next;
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

  function openDetail(id: string) {
    setDetailLoading(true);
    setDetail(null);
    setClaimAccountId("");
    setClaimContactId("");
    setClaimContacts([]);
    setNewContactOpen(false);
    setNewContactName("");
    setNewContactEmail("");
    startTransition(async () => {
      const result = await openMailMessage({ id });
      setDetailLoading(false);
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      setDetail(result.detail);
      router.refresh();
    });
  }

  function openCompose(prefill?: MailComposePrefill) {
    if (!canSend) {
      toast("当前没有可发信的邮箱，请先在邮件设置中绑定并启用", "error");
      return;
    }
    setComposePreferredAccountId(accountId);
    setComposePrefill(
      prefill ?? (detail?.crmAccountId ? { crmAccountId: detail.crmAccountId } : null),
    );
    setComposeOpen(true);
  }

  /** 草稿不是只读详情：直接拉回写邮件抽屉继续编辑或发送 */
  function openDraft(message: MailListItem) {
    if (!canSend) {
      toast("当前没有可发信的邮箱，请先在邮件设置中绑定并启用", "error");
      return;
    }
    startTransition(async () => {
      const result = await openMailMessage({ id: message.id });
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      const draft = result.detail;
      const preferred =
        sendAccounts.find((account) => account.id === draft.accountId) ??
        sendAccounts.find((account) => account.id === accountId) ??
        sendAccounts[0];
      setComposePreferredAccountId(preferred?.id ?? accountId);
      setComposePrefill({
        draftId: draft.id,
        threadKey: draft.threadKey,
        to: draft.toAddrs.join(", "),
        cc: draft.ccAddrs.join(", "),
        bcc: draft.bccAddrs.join(", "),
        subject: draft.subject === "(无主题)" ? "" : draft.subject,
        body: draft.bodyText,
        crmAccountId: draft.crmAccountId ?? "",
        dsnRequested: draft.dsnRequested,
        mdnRequested: draft.mdnRequested,
      });
      setComposeOpen(true);
    });
  }

  function handleOpen(message: MailListItem) {
    if (message.folder === "draft" || message.folder === "outbox") {
      openDraft(message);
      return;
    }
    openDetail(message.id);
  }

  /** 生成纯文本引用块：注明来源、收件人与时间，避免正文脱敏后无法追溯 */
  function quotedOriginal(detail: MailMessageDetail, label: string): string {
    const at = detail.sentAt ?? detail.receivedAt;
    const lines = [
      `--- ${label} ---`,
      `发件人：${detail.fromAddr}`,
      detail.toAddrs.length > 0 ? `收件人：${detail.toAddrs.join(", ")}` : "",
      at ? `时间：${formatDateTime(at)}` : "",
      `主题：${detail.subject}`,
      "",
      detail.bodyText,
    ];
    return lines.filter((line, index) => line !== "" || index === 5).join("\n");
  }

  /** 回复/转发时把原邮件附件下载成 File，随写邮件一起重新上传 */
  async function carryOverAttachments(detail: MailMessageDetail): Promise<void> {
    if (detail.attachments.length === 0) {
      return;
    }
    const files: File[] = [];
    let total = 0;
    for (const item of detail.attachments) {
      if (files.length >= COMPOSE_MAX_ATTACHMENTS) break;
      if (item.sizeBytes > COMPOSE_MAX_FILE_BYTES) continue;
      if (total + item.sizeBytes > COMPOSE_MAX_TOTAL_BYTES) break;
      try {
        const response = await fetch(`/api/mail/attachments/${item.id}`);
        if (!response.ok) continue;
        const blob = await response.blob();
        total += blob.size;
        files.push(
          new File([blob], item.filename, {
            type: item.mime || blob.type || "application/octet-stream",
          }),
        );
      } catch {
        // 单个附件读取失败时跳过
      }
    }
    if (files.length === 0) {
      return;
    }
    composeRef.current?.addFiles(files);
    if (files.length < detail.attachments.length) {
      toast(`已带入 ${files.length} 个附件，其余超过大小限制或读取失败`, "info");
    }
  }

  function replyCurrent() {
    if (!detail) return;
    const source = detail;
    const to = source.direction === "in" ? source.fromAddr : source.toAddrs[0] ?? "";
    openCompose({
      to,
      subject: /^re:/i.test(source.subject) ? source.subject : `Re: ${source.subject}`,
      body: `\n\n${quotedOriginal(source, "原邮件")}`,
      threadKey: source.threadKey,
    });
    setDetail(null);
    startTransition(async () => {
      await carryOverAttachments(source);
    });
  }

  function forwardCurrent() {
    if (!detail) return;
    const source = detail;
    openCompose({
      subject: /^fwd:/i.test(source.subject) ? source.subject : `Fwd: ${source.subject}`,
      body: `\n\n${quotedOriginal(source, "转发邮件")}`,
      threadKey: source.threadKey,
    });
    setDetail(null);
    startTransition(async () => {
      await carryOverAttachments(source);
    });
  }

  function syncMailbox() {
    if (syncing) return;
    setSyncing(true);
    startTransition(async () => {
      try {
        const result = await syncMailAccount({ accountId: accountId || undefined });
        toast(result.message, result.ok ? "success" : "error");
        router.refresh();
      } finally {
        setSyncing(false);
      }
    });
  }

  function markCurrentUnread() {
    if (!detail) return;
    startTransition(async () => {
      const result = await setMailRead({ ids: [detail.id], read: false });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setDetail(null);
        router.refresh();
      }
    });
  }

  function trashCurrent() {
    if (!detail) return;
    startTransition(async () => {
      const result = await moveMailMessages({ ids: [detail.id], folder: "trash" });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setDetail(null);
        router.refresh();
      }
    });
  }

  function restoreCurrent() {
    if (!detail) return;
    startTransition(async () => {
      const result = await moveMailMessages({ ids: [detail.id], folder: "inbox" });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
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
        setDetail(null);
        router.refresh();
      }
    });
  }

  /** 认领时顺手建档：复用 CRM 的新建联系人动作，写入后直接选中新联系人 */
  function submitNewContact() {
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
      });
      toast(result.message, result.ok ? "success" : "error");
      if (!result.ok) {
        return;
      }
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
    startTransition(async () => {
      const result = await claimMailMessage({
        messageId: detail.id,
        crmAccountId: claimAccountId,
        crmContactId: claimContactId || undefined,
      });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setDetail(null);
        setClaimAccountId("");
        setClaimContactId("");
        setClaimContacts([]);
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
            setDetail(null);
            router.refresh();
          }
        });
      },
    });
  }

  // 送达状态只在「已发送」里展示，收件箱等其他文件夹不额外占一列
  const showStatusColumn = columns.status && folder === "sent";

  const mailColumnWidth = (key: ColumnKey): string =>
    `${mailColumnWidths.find((item) => item.key === key)?.width ?? MAIL_COLUMN_DEFAULT_WIDTHS[key]}px`;

  /** 表头分隔线拖动调宽：只改本列，不挤压相邻列 */
  function resizeHandle(key: ColumnKey, label: string) {
    return (
      <button
        type="button"
        aria-label={`调整${label}列宽`}
        title="拖动调整列宽"
        onMouseDown={(event) => startColumnResize(key, event)}
        onClick={(event) => event.stopPropagation()}
        className="absolute -right-1.5 top-1/2 h-4 w-1.5 -translate-y-1/2 cursor-col-resize rounded-full bg-black/10 transition-colors hover:bg-apple-blue/40"
      />
    );
  }

  const gridTemplate = [
    "34px",
    columns.counterparty ? mailColumnWidth("counterparty") : null,
    "minmax(240px, 1fr)",
    columns.date ? mailColumnWidth("date") : null,
    showStatusColumn ? mailColumnWidth("status") : null,
    columns.size ? mailColumnWidth("size") : null,
    columns.account ? mailColumnWidth("account") : null,
    "64px",
  ]
    .filter(Boolean)
    .join(" ");

  const accountFilterOptions = [
    { value: "", label: "全部邮箱" },
    ...accounts.map((account) => ({
      value: account.id,
      label: account.displayName ? `${account.email} · ${account.displayName}` : account.email,
    })),
  ];

  return (
    <div className="w-full">
      <div className={headerRow}>
        <div>
          <h1 className={pageTitle}>邮件管理</h1>
          <p className={pageSubtitle}>
            按邮箱与文件夹集中处理来信；点击邮件从右侧查看完整正文、附件与客户归档。
            进入页面会自动补一次同步（2 分钟内不重复），也可随时手动同步收件箱与已发送。
          </p>
        </div>
      </div>

      {counts.unreplied > 0 && folder !== "unreplied" ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-amber-50 px-4 py-2.5 text-[11px] text-amber-700">
          <span className="min-w-0">
            有 <span className="font-semibold tabular-nums">{counts.unreplied}</span>{" "}
            个客户会话超过 24 小时未回复
          </span>
          <button
            type="button"
            className="shrink-0 whitespace-nowrap rounded-xl bg-white/70 px-2.5 py-1 font-medium text-amber-700 transition-colors hover:bg-white"
            onClick={() => navigate({ folder: "unreplied", page: 1 })}
          >
            查看待回复
          </button>
        </div>
      ) : null}

      {syncStatus ? (
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-2xl border border-hairline bg-white px-4 py-3 shadow-card">
          <p className="min-w-0 truncate text-[11px] font-medium text-zinc-400">
            上次收信 · {formatDate(syncStatus.at)} ·{" "}
            {accountId
              ? accounts.find((item) => item.id === accountId)?.email ?? "当前邮箱"
              : `全部邮箱（${syncStatus.accountCount} 个）`}
          </p>
          <dl className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
              <dt className="text-[11px] text-zinc-400">新增</dt>
              <dd className="text-[12px] font-semibold tabular-nums text-zinc-800">
                {syncStatus.inserted}
              </dd>
            </div>
            <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
              <dt className="text-[11px] text-zinc-400">跳过</dt>
              <dd className="text-[12px] font-semibold tabular-nums text-amber-600">
                {syncStatus.skipped}
              </dd>
            </div>
            <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
              <dt className="text-[11px] text-zinc-400">黑名单</dt>
              <dd className="text-[12px] font-semibold tabular-nums text-rose-600">
                {syncStatus.blocked}
              </dd>
            </div>
            <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
              <dt className="text-[11px] text-zinc-400">归档</dt>
              <dd className="text-[12px] font-semibold tabular-nums text-emerald-600">
                {syncStatus.archived}
              </dd>
            </div>
          </dl>
          {syncStatus.hasMore ? (
            <span className="shrink-0 whitespace-nowrap rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700">
              还有更多待拉取
            </span>
          ) : null}
        </div>
      ) : null}

      <div className="mt-5 grid items-start gap-4 lg:grid-cols-[228px_minmax(0,1fr)]">
        <aside className="rounded-2xl border border-hairline bg-white p-3 shadow-card">
          <div className="flex flex-col gap-2">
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
            <button
              type="button"
              className={`${btnGhost} w-full justify-center`}
              onClick={syncMailbox}
              disabled={pending || syncing || !canSyncCurrent}
              title={canSyncCurrent ? "立即收信并同步当前邮箱" : "当前邮箱只读，无法同步"}
            >
              <span className="inline-flex items-center gap-1.5">
                <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
                {syncing ? "同步中…" : "收邮件 / 同步"}
              </span>
            </button>
            <button
              type="button"
              className={`${btnGhost} w-full justify-center`}
              onClick={openBackfill}
              disabled={pending || !canBackfill}
            >
              <span className="inline-flex items-center gap-1.5">
                <History className="h-3.5 w-3.5" />
                历史补拉
              </span>
            </button>
          </div>

          <p className="px-2 pb-1 pt-4 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-400">
            文件夹
          </p>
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
                  className={`flex items-center justify-between gap-2 rounded-full px-2.5 py-2 text-[12px] transition-colors ${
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
                          active ? "bg-white/70 text-apple-blue" : "bg-blue-50 text-blue-600"
                        }`}
                      >
                        {counts.inboxUnread}
                      </span>
                    ) : null}
                    <span className="text-[11px] tabular-nums opacity-70">{count}</span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mt-4 border-t border-black/[0.05] pt-3">
            <p className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-400">
              邮箱账号
            </p>
            <div className="flex flex-col gap-0.5">
              <button
                type="button"
                onClick={() => navigate({ account: "", page: 1 })}
                className={`flex items-center justify-between rounded-full px-2.5 py-2 text-[12px] transition-colors ${
                  accountId === ""
                    ? "bg-apple-blue-soft font-semibold text-apple-blue"
                    : "text-zinc-600 hover:bg-apple-canvas hover:text-zinc-900"
                }`}
              >
                <span className="truncate">全部邮箱</span>
              </button>
              {accounts.map((account) => (
                <button
                  key={account.id}
                  type="button"
                  onClick={() => navigate({ account: account.id, page: 1 })}
                  className={`flex min-w-0 items-center justify-between gap-2 rounded-full px-2.5 py-2 text-[12px] transition-colors ${
                    accountId === account.id
                      ? "bg-apple-blue-soft font-semibold text-apple-blue"
                      : "text-zinc-600 hover:bg-apple-canvas hover:text-zinc-900"
                  }`}
                  title={account.email}
                >
                  <span className="min-w-0 truncate">{account.email}</span>
                  {account.canSend ? (
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" aria-label="可发信" />
                  ) : null}
                </button>
              ))}
            </div>
            {accounts.length === 0 ? (
              <p className="mt-2 rounded-xl bg-apple-canvas px-2.5 py-2 text-[11px] leading-relaxed text-zinc-500">
                还没有绑定邮箱，请先到「邮件设置」绑定。
              </p>
            ) : null}
          </div>
        </aside>

        <section className="min-w-0">
          <div className="rounded-2xl border border-hairline bg-white p-3 shadow-card">
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-[200px] shrink-0">
                <Select
                  className="w-full"
                  value={accountId}
                  onValueChange={(value) => navigate({ account: value, page: 1 })}
                  options={accountFilterOptions}
                />
              </div>
              <form
                className="flex min-w-[200px] flex-1 items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  navigate({ q: search.trim(), page: 1 });
                }}
              >
                <div className="relative min-w-0 flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                  <input
                    className={`${input} pl-9`}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="搜索主题、发件人或正文"
                  />
                </div>
                <button type="submit" className={btnGhost} disabled={pending}>
                  搜索
                </button>
              </form>
              <button
                type="button"
                className={
                  unreadOnly
                    ? "shrink-0 rounded-xl bg-apple-blue-soft px-3 py-2 text-[12px] font-semibold text-apple-blue"
                    : btnGhost
                }
                onClick={() => navigate({ unread: !unreadOnly, page: 1 })}
                disabled={pending}
              >
                仅未读
              </button>
              <button
                type="button"
                className={
                  attachmentsOnly
                    ? "shrink-0 rounded-xl bg-apple-blue-soft px-3 py-2 text-[12px] font-semibold text-apple-blue"
                    : btnGhost
                }
                onClick={() => navigate({ attachment: !attachmentsOnly, page: 1 })}
                disabled={pending}
              >
                仅附件
              </button>
              <div className="w-[116px] shrink-0">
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
              <span className="shrink-0 text-[11px] tabular-nums text-zinc-500">共 {total} 封</span>
              <div className="relative shrink-0">
                <button
                  type="button"
                  className={btnGhost}
                  onClick={() => setColumnsOpen((current) => !current)}
                  aria-haspopup="menu"
                  aria-expanded={columnsOpen}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Settings2 className="h-3.5 w-3.5" />
                    列显示
                  </span>
                </button>
                {columnsOpen ? (
                  <div className="absolute right-0 top-full z-30 mt-2 w-48 rounded-xl border border-black/[0.06] bg-white p-2 shadow-xl">
                    {COLUMN_OPTIONS.map((option) => (
                      <label
                        key={option.key}
                        className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[12px] text-zinc-700 hover:bg-apple-canvas"
                      >
                        <input
                          type="checkbox"
                          className="h-3.5 w-3.5 rounded border-zinc-300"
                          checked={columns[option.key]}
                          onChange={() => toggleColumn(option.key)}
                        />
                        {option.label}
                      </label>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>

            {selected.length > 0 ? (
              <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-apple-canvas px-3 py-2">
                <span className="text-[12px] font-medium tabular-nums text-zinc-700">
                  已选 {selected.length} 封
                </span>
                <button type="button" className={btnGhost} onClick={() => bulkRead(true)} disabled={pending}>
                  设为已读
                </button>
                <button type="button" className={btnGhost} onClick={() => bulkRead(false)} disabled={pending}>
                  设为未读
                </button>
                {canOrganizeSelection ? (
                  <>
                    {folder === "trash" ? (
                      <button
                        type="button"
                        className="rounded-xl bg-rose-50 px-3 py-1.5 text-[12px] font-medium text-rose-600 hover:bg-rose-100 disabled:opacity-40"
                        onClick={bulkDelete}
                        disabled={pending}
                      >
                        彻底删除
                      </button>
                    ) : (
                      <button type="button" className={btnGhost} onClick={() => bulkMove("trash")} disabled={pending}>
                        移到垃圾箱
                      </button>
                    )}
                    <div className="w-[140px] shrink-0">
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
                  className="ml-auto rounded-lg px-2 py-1 text-[11px] text-zinc-500 hover:bg-white hover:text-zinc-800"
                  onClick={() => setSelected([])}
                >
                  取消选择
                </button>
              </div>
            ) : null}
          </div>

          <div className="mt-3 overflow-hidden rounded-2xl border border-hairline bg-white shadow-card">
            <div className="overflow-x-auto">
              <div className="min-w-[760px]">
                <div
                  className="grid items-center gap-2 border-b border-black/[0.05] bg-apple-canvas/60 px-3 py-2.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-400"
                  style={{ gridTemplateColumns: gridTemplate }}
                >
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5 rounded border-zinc-300"
                    checked={messages.length > 0 && selected.length === messages.length}
                    onChange={selectAll}
                    aria-label="全选当前页"
                  />
                  {columns.counterparty ? (
                    <span className="relative inline-flex items-center">
                      发件人 / 收件人
                      {resizeHandle("counterparty", "发件人")}
                    </span>
                  ) : null}
                  <span>主题</span>
                  {columns.date ? (
                    <span className="relative inline-flex items-center">
                      日期
                      {resizeHandle("date", "日期")}
                    </span>
                  ) : null}
                  {showStatusColumn ? (
                    <span className="relative inline-flex items-center">
                      状态
                      {resizeHandle("status", "状态")}
                    </span>
                  ) : null}
                  {columns.size ? (
                    <span className="relative inline-flex items-center tabular-nums">
                      大小
                      {resizeHandle("size", "大小")}
                    </span>
                  ) : null}
                  {columns.account ? (
                    <span className="relative inline-flex items-center">
                      邮箱账号
                      {resizeHandle("account", "邮箱")}
                    </span>
                  ) : null}
                  <span className="sticky right-0 z-[2] bg-inherit text-right shadow-[inset_1px_0_0_rgba(0,0,0,0.05)]">
                    操作
                  </span>
                </div>

                {messages.length === 0 ? (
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
                  messages.map((message) => (
                    <div
                      key={message.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => handleOpen(message)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          handleOpen(message);
                        }
                      }}
                      className={`grid cursor-pointer items-center gap-2 border-b border-black/[0.04] px-3 py-2.5 text-[12px] transition-colors hover:bg-apple-hover-tint ${
                        message.isRead ? "bg-white" : "bg-apple-blue-soft/40"
                      }`}
                      style={{ gridTemplateColumns: gridTemplate }}
                    >
                      <input
                        type="checkbox"
                        className="h-3.5 w-3.5 rounded border-zinc-300"
                        checked={selected.includes(message.id)}
                        onClick={(event) => event.stopPropagation()}
                        onChange={() => toggleSelect(message.id)}
                        aria-label={`选择 ${message.subject}`}
                      />
                      {columns.counterparty ? (
                        <div className="min-w-0">
                          <p className="truncate font-medium text-zinc-800">{counterparty(message)}</p>
                          {message.crmAccountName ? (
                            <p className="mt-0.5 truncate text-[10px] text-emerald-600">
                              {message.crmAccountCode ? `${message.crmAccountCode} · ` : ""}
                              {message.crmAccountName}
                            </p>
                          ) : message.folder === "inbox" ? (
                            <p
                              className={`mt-0.5 truncate text-[10px] ${
                                message.claimed ? "text-zinc-400" : "text-amber-600"
                              }`}
                            >
                              {message.claimed ? "已归档" : "待认领"}
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                      <div className="min-w-0">
                        <div className="flex min-w-0 items-center gap-1.5">
                          {!message.isRead ? (
                            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-blue-500" aria-label="未读" />
                          ) : null}
                          {message.hasAttachments ? (
                            <Paperclip className="h-3 w-3 shrink-0 text-zinc-400" />
                          ) : null}
                          <p
                            className={`truncate ${
                              message.isRead ? "text-zinc-700" : "font-semibold text-zinc-900"
                            }`}
                          >
                            {message.subject}
                          </p>
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-zinc-400">
                          {message.snippet || "（无正文摘要）"}
                        </p>
                      </div>
                      {columns.date ? (
                        <span className="whitespace-nowrap text-[11px] tabular-nums text-zinc-500">
                          {formatDate(message.date)}
                        </span>
                      ) : null}
                      {showStatusColumn ? (
                        <span
                          className={`whitespace-nowrap text-[11px] ${receiptStatus(message).tone}`}
                        >
                          {receiptStatus(message).text}
                        </span>
                      ) : null}
                      {columns.size ? (
                        <span className="text-[11px] tabular-nums text-zinc-500">
                          {formatMailSize(message.sizeBytes)}
                        </span>
                      ) : null}
                      {columns.account ? (
                        <span className="truncate text-[11px] text-zinc-500" title={message.accountEmail}>
                          {message.accountEmail}
                        </span>
                      ) : null}
                      <div className="sticky right-0 z-[2] flex justify-end bg-inherit shadow-[inset_1px_0_0_rgba(0,0,0,0.05)]">
                        <button
                          type="button"
                          className="rounded-lg px-2 py-1 text-[11px] font-medium text-apple-blue transition-colors hover:bg-apple-blue-soft"
                          onClick={(event) => {
                            event.stopPropagation();
                            handleOpen(message);
                          }}
                        >
                          查看
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-black/[0.05] px-3 py-2.5">
              <span className="text-[11px] tabular-nums text-zinc-500">
                第 {page} / {totalPages} 页 · 共 {total} 封
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  className={btnGhost}
                  onClick={() => navigate({ page: page - 1 })}
                  disabled={pending || page <= 1}
                >
                  <span className="inline-flex items-center gap-1">
                    <ChevronLeft className="h-3.5 w-3.5" />
                    上一页
                  </span>
                </button>
                <button
                  type="button"
                  className={btnGhost}
                  onClick={() => navigate({ page: page + 1 })}
                  disabled={pending || page >= totalPages}
                >
                  <span className="inline-flex items-center gap-1">
                    下一页
                    <ChevronRight className="h-3.5 w-3.5" />
                  </span>
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>

      {detailLoading || detail ? (
        <div className="fixed inset-0 z-dialog" role="dialog" aria-modal="true" aria-label="邮件详情">
          <button
            type="button"
            aria-label="关闭邮件详情"
            className="absolute inset-0 animate-[fade-in_0.18s_ease] bg-zinc-900/25 backdrop-blur-[2px]"
            onClick={() => {
              if (!pending) setDetail(null);
            }}
          />
          <aside className="absolute inset-y-0 right-0 flex w-full max-w-2xl animate-sheet-in flex-col bg-white shadow-[-24px_0_60px_-24px_rgba(0,0,0,0.35)] sm:rounded-l-2xl">
            {detailLoading || !detail ? (
              <div className="flex flex-1 items-center justify-center px-6 text-[12px] text-zinc-500">
                正在读取邮件…
              </div>
            ) : (
              <>
                <div className="flex items-start justify-between gap-3 border-b border-black/[0.05] px-5 py-4">
                  <div className="min-w-0">
                    <h2 className="truncate text-[15px] font-semibold tracking-tight text-zinc-900">
                      {detail.subject}
                    </h2>
                    <p className="mt-1 truncate text-[11px] text-zinc-500">
                      {detail.accountEmail} · {mailFolderLabel(detail.folder)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDetail(null)}
                    aria-label="关闭"
                    className="-mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 hover:bg-apple-canvas hover:text-zinc-700"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto px-5 py-4">
                  <dl className="grid gap-1.5 text-[11px]">
                    <div className="flex gap-2">
                      <dt className="w-12 shrink-0 text-zinc-400">发件人</dt>
                      <dd className="min-w-0 break-all text-zinc-700">{detail.fromAddr || "—"}</dd>
                    </div>
                    <div className="flex gap-2">
                      <dt className="w-12 shrink-0 text-zinc-400">收件人</dt>
                      <dd className="min-w-0 break-all text-zinc-700">
                        {detail.toAddrs.join(", ") || "—"}
                      </dd>
                    </div>
                    {detail.ccAddrs.length > 0 ? (
                      <div className="flex gap-2">
                        <dt className="w-12 shrink-0 text-zinc-400">抄送</dt>
                        <dd className="min-w-0 break-all text-zinc-700">{detail.ccAddrs.join(", ")}</dd>
                      </div>
                    ) : null}
                    <div className="flex gap-2">
                      <dt className="w-12 shrink-0 text-zinc-400">时间</dt>
                      <dd className="text-zinc-700 tabular-nums">
                        {formatDate(detail.sentAt ?? detail.receivedAt)}
                      </dd>
                    </div>
                    <div className="flex gap-2">
                      <dt className="w-12 shrink-0 text-zinc-400">客户</dt>
                      <dd className="min-w-0 text-zinc-700">
                        {detail.crmAccountName ? (
                          <span className="text-emerald-700">
                            {detail.crmAccountCode ? `${detail.crmAccountCode} · ` : ""}
                            {detail.crmAccountName}
                            {detail.crmContactName ? ` / ${detail.crmContactName}` : ""}
                          </span>
                        ) : (
                          <span className="text-amber-600">未关联客户</span>
                        )}
                      </dd>
                    </div>
                  </dl>

                  {detail.crmAccountName && detailCanManage ? (
                    <div className="mt-3 flex justify-end">
                      <button
                        type="button"
                        className="shrink-0 rounded-xl bg-rose-50 px-3 py-1.5 text-[11px] font-medium text-rose-600 transition-colors hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-40"
                        onClick={undoArchive}
                        disabled={pending}
                      >
                        撤销归档
                      </button>
                    </div>
                  ) : null}

                  {detail.thread.length > 0 ? (
                    <div className="mt-3 rounded-xl border border-black/[0.05] bg-white px-3 py-2.5">
                      <p className="text-[11px] font-semibold text-zinc-500">
                        本会话共 {detail.thread.length + 1} 封
                      </p>
                      <ul className="mt-1 divide-y divide-black/[0.04]">
                        {detail.thread.map((item) => (
                          <li key={item.id}>
                            <button
                              type="button"
                              className="flex w-full items-center gap-2 py-1.5 text-left transition-colors hover:text-apple-blue"
                              onClick={() => openDetail(item.id)}
                            >
                              <span
                                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                  item.isRead ? "bg-zinc-200" : "bg-blue-500"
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

                  <div className="mt-4 rounded-xl border border-black/[0.05] bg-apple-canvas/60 px-4 py-3">
                    {detail.bodyHtml ? (
                      <div
                        className="break-words text-[13px] leading-relaxed text-zinc-800 [&_a]:text-apple-blue [&_img]:max-w-full [&_table]:max-w-full"
                        dangerouslySetInnerHTML={{ __html: detail.bodyHtml }}
                      />
                    ) : (
                      <pre className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-zinc-800">
                        {detail.bodyText || "（无正文）"}
                      </pre>
                    )}
                  </div>

                  {detail.attachments.length > 0 ? (
                    <div className="mt-4">
                      <p className={fieldLabel}>附件（{detail.attachments.length}）</p>
                      <ul className="mt-2 divide-y divide-black/[0.04] rounded-xl border border-black/[0.05]">
                        {detail.attachments.map((attachment) => {
                          const canPreview = /^(image\/(png|jpeg|gif|webp)|application\/pdf)$/i.test(
                            attachment.mime,
                          );
                          const isImage = /^image\/(png|jpeg|gif|webp)$/i.test(attachment.mime);
                          return (
                            <li key={attachment.id} className="flex items-center gap-2 px-3 py-2.5">
                              {isImage ? (
                                <a
                                  href={`/api/mail/attachments/${attachment.id}?inline=1`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-black/[0.06] bg-apple-canvas"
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
                                  className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-600 hover:bg-apple-canvas"
                                >
                                  预览
                                </a>
                              ) : null}
                              <a
                                href={`/api/mail/attachments/${attachment.id}`}
                                className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-apple-blue hover:bg-apple-blue-soft"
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

                  {detailCanManage && !detail.crmAccountName && crmOptions.length > 0 ? (
                    <div className="mt-4 rounded-xl bg-apple-canvas px-3 py-3">
                      <p className={fieldLabel}>认领到客户</p>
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
                                  className={input}
                                  value={newContactEmail}
                                  onChange={(event) => setNewContactEmail(event.target.value)}
                                  maxLength={320}
                                  placeholder="默认填入发件人邮箱"
                                />
                              </label>
                              <button
                                type="button"
                                className={btnGhost}
                                onClick={() => setNewContactOpen(false)}
                                disabled={pending}
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                className={btnBlue}
                                onClick={submitNewContact}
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

                <div className="flex flex-wrap items-center gap-1.5 border-t border-black/[0.05] px-5 py-3.5">
                  <button type="button" className={btnGhost} onClick={replyCurrent} disabled={pending || !canSend}>
                    <span className="inline-flex items-center gap-1">
                      <Reply className="h-3 w-3" />
                      回复
                    </span>
                  </button>
                  <button type="button" className={btnGhost} onClick={forwardCurrent} disabled={pending || !canSend}>
                    <span className="inline-flex items-center gap-1">
                      <Forward className="h-3 w-3" />
                      转发
                    </span>
                  </button>
                  <button type="button" className={btnGhost} onClick={markCurrentUnread} disabled={pending}>
                    标记未读
                  </button>
                  {canSuppressionManage && detailCanManage && detail.direction === "in" && detail.fromAddr ? (
                    <button type="button" className={btnGhost} onClick={blockSender} disabled={pending}>
                      加入黑名单
                    </button>
                  ) : null}
                  {detailCanManage ? (
                    <div className="ml-auto flex items-center gap-2">
                      {detail.folder === "trash" ? (
                        <>
                          <button type="button" className={btnGhost} onClick={restoreCurrent} disabled={pending}>
                            恢复
                          </button>
                          <button
                            type="button"
                            className="rounded-xl bg-rose-50 px-3 py-1.5 text-[12px] font-medium text-rose-600 hover:bg-rose-100 disabled:opacity-40"
                            onClick={deleteCurrent}
                            disabled={pending}
                          >
                            <span className="inline-flex items-center gap-1">
                              <Trash2 className="h-3 w-3" />
                              彻底删除
                            </span>
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="rounded-xl bg-rose-50 px-3 py-1.5 text-[12px] font-medium text-rose-600 hover:bg-rose-100 disabled:opacity-40"
                          onClick={trashCurrent}
                          disabled={pending}
                        >
                          <span className="inline-flex items-center gap-1">
                            <Trash2 className="h-3 w-3" />
                            移到垃圾箱
                          </span>
                        </button>
                      )}
                    </div>
                  ) : null}
                </div>
              </>
            )}
          </aside>
        </div>
      ) : null}

      <MailComposeDrawer
        ref={composeRef}
        open={composeOpen}
        accounts={accounts}
        crmOptions={crmOptions}
        prefill={composePrefill}
        preferredAccountId={composePreferredAccountId}
        library={library}
        onClose={() => setComposeOpen(false)}
        onCompleted={() => router.refresh()}
      />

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
                            {new Date(task.windowStart).toLocaleDateString("zh-CN")} 至{" "}
                            {new Date(task.windowEnd).toLocaleDateString("zh-CN")}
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
        <div className="confirm-field">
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
    </div>
  );
}
