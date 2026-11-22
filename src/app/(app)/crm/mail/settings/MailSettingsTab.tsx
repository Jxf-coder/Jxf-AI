"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import {
  AlertTriangle,
  Inbox,
  Mail,
  MoreHorizontal,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  Search,
  Share2,
} from "lucide-react";

import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import {
  btnBlue,
  btnGhost,
  fieldLabel,
  formGrid,
  input,
  meta,
  subNavActive,
  subNavIdle,
  subNavScroll,
  subNavTrack,
} from "@/components/knowledge/tokens";
import type {
  MailAccountRow,
  MailAutoReplyConfig,
  MailBlocklistEntry,
  MailMember,
  MailProvider,
  MailQuickReplyItem,
  MailShareCapability,
  MailShareRow,
  MailSignatureItem,
  MailSuppressionEntry,
  MailTemplateItem,
  MailVisibility,
} from "@/lib/mail/types";

import { syncMailAccount } from "../actions";
import { MailAutoReplyCard } from "./MailAutoReplyCard";
import { MailBlocklistCard } from "./MailBlocklistCard";
import { MailQuickReplyCard } from "./MailQuickReplyCard";
import { MailSignatureCard } from "./MailSignatureCard";
import { MailSuppressionCard } from "./MailSuppressionCard";
import { MailTemplateCard } from "./MailTemplateCard";
import {
  checkMailDomainAuth,
  disableErroredMailAccounts,
  saveMailAccount,
  shareMailAccount,
  testMailAccount,
  toggleMailAccount,
  unshareMailAccount,
} from "./mail-actions";

/** 左右两栏共用的轻量卡片外壳：不加固定高度，由 grid 拉伸实现等高 */
const panel =
  "flex flex-col rounded-2xl border border-slate-200/60 bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)]";
const rowAction =
  "inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-slate-100 px-2.5 text-[12px] font-medium text-slate-700 transition-colors hover:bg-slate-200 disabled:cursor-not-allowed disabled:opacity-40";
const iconAction =
  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 disabled:opacity-40";
const menuItem =
  "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40";
const dangerAction =
  "shrink-0 whitespace-nowrap rounded-xl bg-rose-50 px-3 py-1.5 text-[12px] font-medium text-rose-600 transition-colors hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-40";
const searchField =
  "h-9 w-full rounded-xl border-0 bg-slate-100/80 pl-9 pr-3 text-[12px] text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus:bg-white focus:ring-2 focus:ring-apple-blue/20";
/** 账号列表四列比例：邮箱/域名、使用人、状态同步、操作 */
const ACCOUNT_GRID =
  "grid-cols-[minmax(0,2.4fr)_minmax(0,1.2fr)_minmax(0,1.4fr)_13rem]";

/** 不同域名用固定柔和色区分公司与品牌，同一域名始终同色 */
const DOMAIN_TONES = [
  "bg-blue-50 text-blue-600",
  "bg-violet-50 text-violet-600",
  "bg-emerald-50 text-emerald-600",
  "bg-amber-50 text-amber-600",
  "bg-rose-50 text-rose-600",
  "bg-cyan-50 text-cyan-600",
];

function domainTone(domain: string): string {
  let hash = 0;
  for (let index = 0; index < domain.length; index += 1) {
    hash = (hash * 31 + domain.charCodeAt(index)) % 4096;
  }
  return DOMAIN_TONES[hash % DOMAIN_TONES.length];
}

function emailDomain(email: string): string {
  return email.split("@")[1]?.toLowerCase() ?? "";
}

type AccountStatusFilter = "all" | MailAccountRow["status"];

const PROVIDER_LABEL: Record<MailProvider, string> = {
  gmail: "Gmail 应用专用密码",
  custom: "通用 IMAP/SMTP",
};

const VISIBILITY_LABEL: Record<MailVisibility, string> = {
  private: "仅本人",
  department: "本部门",
  shared: "按共享名单",
};

const CAPABILITY_LABEL: Record<MailShareCapability, string> = {
  read: "只读",
  send: "可发信",
  manage: "可管理",
};

const CAPABILITY_HINT: Record<MailShareCapability, string> = {
  read: "可查看账号配置与邮件内容，不能发信。",
  send: "可使用该邮箱发信，不能修改账号配置。",
  manage: "可编辑账号配置、共享成员与启停状态，与账号负责人拥有同等管理能力。",
};

/** 设置页按用途分页：账号、黑名单、退信抑制、自动回复、模板、签名、常用语互不打扰 */
type SettingsTabKey =
  | "accounts"
  | "blocklist"
  | "suppressions"
  | "autoReply"
  | "templates"
  | "signature"
  | "quickReplies";

const SETTINGS_TABS: { key: SettingsTabKey; label: string }[] = [
  { key: "accounts", label: "邮箱账号" },
  { key: "blocklist", label: "黑名单" },
  { key: "suppressions", label: "退信抑制" },
  { key: "autoReply", label: "自动回复" },
  { key: "templates", label: "邮件模板" },
  { key: "signature", label: "邮件签名" },
  { key: "quickReplies", label: "常用语" },
];

function statusText(status: MailAccountRow["status"]): string {
  if (status === "active") return "运行中";
  if (status === "error") return "异常";
  return "已停用";
}

function badgeClass(tone: "ok" | "muted" | "warn") {
  const base = "shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold";
  if (tone === "ok") {
    return `${base} bg-emerald-50 text-emerald-700`;
  }
  if (tone === "warn") {
    return `${base} bg-amber-50 text-amber-700`;
  }
  return `${base} bg-slate-100 text-slate-500`;
}

const TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** 固定时区并手动拼接，服务端与浏览器输出一致，避免列表时间造成水合不一致 */
function formatTime(value: string | null, empty = "未测试"): string {
  if (!value) {
    return empty;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  const parts = TIME_FORMATTER.formatToParts(date);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const hour = pick("hour") === "24" ? "00" : pick("hour");
  return `${pick("month")}-${pick("day")} ${hour}:${pick("minute")}`;
}

interface MailForm {
  id?: string;
  provider: MailProvider;
  email: string;
  displayName: string;
  username: string;
  secret: string;
  imapHost: string;
  imapPort: string;
  smtpHost: string;
  smtpPort: string;
  charset: string;
  visibility: MailVisibility;
  initialWindowDays: string;
  /** 指定使用人；留空表示新建时默认当前登录人、编辑时保持原使用人 */
  ownerUserId: string;
}

const EMPTY_FORM: MailForm = {
  provider: "gmail",
  email: "",
  displayName: "",
  username: "",
  secret: "",
  imapHost: "imap.gmail.com",
  imapPort: "993",
  smtpHost: "smtp.gmail.com",
  smtpPort: "465",
  charset: "UTF-8",
  visibility: "private",
  initialWindowDays: "90",
  ownerUserId: "",
};

export function MailSettingsTab({
  accounts,
  shares,
  members,
  blocklist,
  suppressions,
  autoReplies,
  templates,
  signatures,
  quickReplies,
  canManage,
  canSuppression,
  canArchiveExport,
}: {
  accounts: MailAccountRow[];
  shares: MailShareRow[];
  members: MailMember[];
  blocklist: MailBlocklistEntry[];
  suppressions: MailSuppressionEntry[];
  autoReplies: MailAutoReplyConfig[];
  templates: MailTemplateItem[];
  signatures: MailSignatureItem[];
  quickReplies: MailQuickReplyItem[];
  canManage: boolean;
  canSuppression: boolean;
  canArchiveExport: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [tab, setTab] = useState<SettingsTabKey>("accounts");
  const [inline, setInline] = useState<string | null>(null);
  const [form, setForm] = useState<MailForm | null>(null);
  const [domainChecking, setDomainChecking] = useState(false);
  const [domainResult, setDomainResult] = useState<{ email: string; ok: boolean; message: string } | null>(
    null,
  );
  const [detailAccount, setDetailAccount] = useState<MailAccountRow | null>(null);
  const [shareTarget, setShareTarget] = useState<MailAccountRow | null>(null);
  const [shareGrantee, setShareGrantee] = useState("");
  const [shareCapability, setShareCapability] = useState<MailShareCapability>("read");
  const [shareValidUntil, setShareValidUntil] = useState("");
  const [shareReason, setShareReason] = useState("");
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [accountSearch, setAccountSearch] = useState("");
  const [domainFilter, setDomainFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<AccountStatusFilter>("all");

  const errorAccounts = accounts.filter((account) => account.status === "error");
  /** 自动回复等账号级配置只对可管理邮箱开放（L2 不能编辑子部门邮箱） */
  const manageableAccounts = accounts.filter((account) => account.canManage);
  const shareCount = (accountId: string) =>
    shares.filter((share) => share.accountId === accountId).length;
  /** 列表辅助文案：共享名单优先于可见范围，避免“仅本人使用”与已有共享冲突 */
  const accountAccessText = (account: MailAccountRow) => {
    const count = shareCount(account.id);
    if (count > 0) {
      return `已共享 ${count} 人`;
    }
    if (account.visibility === "department") {
      return "本部门可见";
    }
    if (account.visibility === "shared") {
      return "按共享名单（暂无成员）";
    }
    return "仅本人使用";
  };
  const targetShares = shareTarget
    ? shares.filter((share) => share.accountId === shareTarget.id)
    : [];

  /** 「指定使用人」候选：留空表示新建时默认当前登录人、编辑时保持原使用人 */
  const formAccount = form?.id ? (accounts.find((account) => account.id === form.id) ?? null) : null;
  const ownerOptions = [
    { value: "", label: form?.id ? "保持当前使用人" : "默认：当前登录人" },
    ...members.map((member) => ({
      value: member.id,
      label: `${member.name}（${member.departmentName}）`,
    })),
    ...(formAccount?.ownerUserId && !members.some((member) => member.id === formAccount.ownerUserId)
      ? [{ value: formAccount.ownerUserId, label: `${formAccount.ownerName}（当前使用人）` }]
      : []),
  ];

  /** 域名筛选项直接从已绑定邮箱里提取，新增域名后自动出现 */
  const accountDomains = useMemo(() => {
    const domains = new Set<string>();
    for (const account of accounts) {
      const domain = emailDomain(account.email);
      if (domain) {
        domains.add(domain);
      }
    }
    return [...domains].sort();
  }, [accounts]);

  const filteredAccounts = useMemo(() => {
    const keyword = accountSearch.trim().toLowerCase();
    return accounts.filter((account) => {
      if (domainFilter !== "all" && emailDomain(account.email) !== domainFilter) {
        return false;
      }
      if (statusFilter !== "all" && account.status !== statusFilter) {
        return false;
      }
      if (!keyword) {
        return true;
      }
      return (
        account.email.toLowerCase().includes(keyword) ||
        account.displayName.toLowerCase().includes(keyword) ||
        account.ownerName.toLowerCase().includes(keyword)
      );
    });
  }, [accounts, accountSearch, domainFilter, statusFilter]);

  const hasAccountFilter =
    Boolean(accountSearch.trim()) || domainFilter !== "all" || statusFilter !== "all";

  // 「…」菜单：点击空白处或 Esc 收起，避免遮住下一行
  useEffect(() => {
    if (!openMenuId) {
      return;
    }
    function onPointerDown(event: MouseEvent) {
      const target = event.target as HTMLElement | null;
      if (!target?.closest("[data-account-menu]")) {
        setOpenMenuId(null);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpenMenuId(null);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenuId]);

  function resetAccountFilters() {
    setAccountSearch("");
    setDomainFilter("all");
    setStatusFilter("all");
  }

  function openCreate() {
    setInline(null);
    setDomainResult(null);
    setForm({ ...EMPTY_FORM });
  }

  function openEdit(account: MailAccountRow) {
    setInline(null);
    setDomainResult(null);
    setForm({
      id: account.id,
      provider: account.provider,
      email: account.email,
      displayName: account.displayName,
      username: "",
      secret: "",
      imapHost: account.imapHost,
      imapPort: String(account.imapPort),
      smtpHost: account.smtpHost,
      smtpPort: String(account.smtpPort),
      charset: account.charset,
      visibility: account.visibility,
      initialWindowDays: String(account.initialWindowDays),
      ownerUserId: account.ownerUserId ?? "",
    });
  }

  function checkDomain() {
    if (!form || domainChecking) {
      return;
    }
    const email = form.email.trim();
    if (!email) {
      return;
    }
    setDomainChecking(true);
    startTransition(async () => {
      try {
        const result = await checkMailDomainAuth({ accountId: form.id, email });
        setDomainResult({ email, ok: result.ok, message: result.message });
        toast(result.message, result.ok ? "success" : "error");
      } catch (error) {
        const message = error instanceof Error ? error.message : "检查失败";
        setDomainResult({ email, ok: false, message });
        toast(message, "error");
      } finally {
        setDomainChecking(false);
      }
    });
  }

  function changeProvider(provider: MailProvider) {
    setForm((current) =>
      current
        ? {
            ...current,
            provider,
            imapHost: provider === "gmail" ? "imap.gmail.com" : current.imapHost,
            imapPort: provider === "gmail" ? "993" : current.imapPort,
            smtpHost: provider === "gmail" ? "smtp.gmail.com" : current.smtpHost,
            smtpPort: provider === "gmail" ? "465" : current.smtpPort,
          }
        : current,
    );
  }

  function submitForm() {
    if (!form) {
      return;
    }
    startTransition(async () => {
      const result = await saveMailAccount({
        id: form.id,
        provider: form.provider,
        email: form.email,
        displayName: form.displayName,
        username: form.username,
        secret: form.secret,
        imapHost: form.imapHost,
        imapPort: form.imapPort,
        smtpHost: form.smtpHost,
        smtpPort: form.smtpPort,
        charset: form.charset,
        visibility: form.visibility,
        initialWindowDays: form.initialWindowDays,
        ownerUserId: form.ownerUserId,
      });
      if (result.ok) {
        setForm(null);
        setInline(null);
        toast(result.message, "success");
        router.refresh();
      } else {
        setInline(result.message);
      }
    });
  }

  function runTest(account: MailAccountRow) {
    startTransition(async () => {
      const result = await testMailAccount({ accountId: account.id });
      toast(result.message, result.ok ? "success" : "error");
      router.refresh();
    });
  }

  function runSync(account: MailAccountRow) {
    startTransition(async () => {
      const result = await syncMailAccount({ accountId: account.id });
      toast(result.message, result.ok ? "success" : "error");
      router.refresh();
    });
  }

  function toggle(account: MailAccountRow) {
    startTransition(async () => {
      const result = await toggleMailAccount({
        accountId: account.id,
        enabled: account.status !== "active",
      });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    });
  }

  function disableErrored() {
    startTransition(async () => {
      const result = await disableErroredMailAccounts();
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    });
  }

  function openShare(account: MailAccountRow) {
    setInline(null);
    setShareGrantee("");
    setShareCapability("read");
    setShareValidUntil("");
    setShareReason("");
    setShareTarget(account);
  }

  function submitShare() {
    if (!shareTarget) {
      return;
    }
    startTransition(async () => {
      const result = await shareMailAccount({
        accountId: shareTarget.id,
        granteeUserId: shareGrantee,
        capability: shareCapability,
        validUntil: shareValidUntil,
        reason: shareReason,
      });
      if (result.ok) {
        setShareGrantee("");
        setShareReason("");
        setShareValidUntil("");
        setInline(null);
        toast(result.message, "success");
        router.refresh();
      } else {
        setInline(result.message);
      }
    });
  }

  function removeShare(shareId: string) {
    if (!shareTarget) {
      return;
    }
    startTransition(async () => {
      const result = await unshareMailAccount({ accountId: shareTarget.id, shareId });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    });
  }

  return (
    <>
      <div className={subNavScroll} role="tablist" aria-label="邮件设置分区">
        <div className={subNavTrack}>
          {SETTINGS_TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={item.key === tab}
              className={item.key === tab ? subNavActive : subNavIdle}
              onClick={() => {
                setTab(item.key);
                setInline(null);
                setOpenMenuId(null);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <section className={`mt-4 ${tab === "accounts" ? "" : "hidden"}`}>
        {/* 邮箱账号（精致设置列表，详情进弹窗） */}
        <div className={panel}>
          {/* 紧凑工具栏：检索 + 域名/状态筛选 + 绑定入口 */}
          <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                className={searchField}
                value={accountSearch}
                onChange={(event) => setAccountSearch(event.target.value)}
                placeholder="搜索邮箱、显示名或归属人"
                aria-label="搜索邮箱账号"
                maxLength={60}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium tabular-nums text-slate-500">
                共 {accounts.length} 个{hasAccountFilter ? ` · 筛出 ${filteredAccounts.length}` : ""}
              </span>
              <Select
                className="w-40"
                value={domainFilter}
                onValueChange={setDomainFilter}
                options={[
                  { value: "all", label: `全部域名（${accountDomains.length}）` },
                  ...accountDomains.map((domain) => ({ value: domain, label: `@${domain}` })),
                ]}
              />
              <Select
                className="w-28"
                value={statusFilter}
                onValueChange={(value) => setStatusFilter(value as AccountStatusFilter)}
                options={[
                  { value: "all", label: "全部状态" },
                  { value: "active", label: "运行中" },
                  { value: "disabled", label: "已停用" },
                  { value: "error", label: "异常" },
                ]}
              />
              {canManage ? (
                <button
                  type="button"
                  className={`${btnBlue} shrink-0`}
                  onClick={openCreate}
                  disabled={pending}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Plus className="h-3.5 w-3.5" />
                    绑定邮箱
                  </span>
                </button>
              ) : null}
            </div>
          </div>

          {canManage && errorAccounts.length > 0 ? (
            <div className="mt-2 flex items-center justify-between gap-2 rounded-xl bg-amber-50 px-2.5 py-1.5">
              <p className="min-w-0 truncate text-[11px] text-amber-700">
                有 {errorAccounts.length} 个账号连续同步失败
              </p>
              <button type="button" className={dangerAction} onClick={disableErrored} disabled={pending}>
                一键停用
              </button>
            </div>
          ) : null}

          {accounts.length === 0 ? (
            <p className="mt-3 flex items-center justify-center rounded-xl bg-slate-50/70 px-4 py-10 text-center text-[12px] leading-relaxed text-slate-500">
              还没有绑定邮箱。Gmail 请先在 Google 账号里生成「应用专用密码」，再到这里绑定。
            </p>
          ) : filteredAccounts.length === 0 ? (
            <div className="mt-3 flex flex-col items-center gap-2 rounded-xl bg-slate-50/70 px-4 py-8 text-center">
              <p className="text-[12px] leading-relaxed text-slate-500">没有符合筛选条件的邮箱。</p>
              <button
                type="button"
                className="rounded-lg px-2 py-1 text-[11px] font-medium text-slate-500 transition-colors hover:bg-white hover:text-slate-800"
                onClick={resetAccountFilters}
              >
                清除筛选
              </button>
            </div>
          ) : (
            <>
              <div
                className={`mt-3 hidden ${ACCOUNT_GRID} items-center gap-3 border-b border-slate-100 px-2 pb-1.5 text-[10px] font-medium text-slate-400 lg:grid`}
              >
                <span>邮箱与域名</span>
                <span>使用人</span>
                <span>运行与同步</span>
                <span className="text-right">操作</span>
              </div>
              <ul className="mt-1 divide-y divide-slate-100">
                {filteredAccounts.map((account) => {
                const menuOpen = openMenuId === account.id;
                return (
                  <li key={account.id} data-account-menu className="relative">
                    <div
                      role="button"
                      tabIndex={0}
                      title="查看服务器、凭据与同步详情"
                      onClick={() => setDetailAccount(account)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          setDetailAccount(account);
                        }
                      }}
                      className={`-mx-2 grid cursor-pointer grid-cols-1 items-start gap-2 rounded-xl px-2 py-3 transition-colors hover:bg-slate-50/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-apple-blue/25 lg:items-center lg:gap-3 ${ACCOUNT_GRID}`}
                    >
                      {/* 1 邮箱与域名 */}
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-500">
                          <Mail className="h-4 w-4" />
                        </span>
                        <div className="min-w-0">
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <p className="truncate text-[13px] font-semibold tracking-tight text-slate-900">
                              {account.email}
                            </p>
                            <span
                              className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${domainTone(
                                emailDomain(account.email),
                              )}`}
                            >
                              @{emailDomain(account.email)}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate text-[11px] text-slate-500">
                            {account.displayName || "未设置显示名称"}
                            <span className="text-slate-300"> · </span>
                            {account.departmentName}
                          </p>
                        </div>
                      </div>

                      {/* 2 使用人 / 共享 */}
                      <div className="min-w-0 pl-[2.875rem] lg:pl-0">
                        <p className="truncate text-[12px] text-slate-700">{account.ownerName}</p>
                        <p className="mt-0.5 truncate text-[11px] text-slate-400">
                          {accountAccessText(account)}
                        </p>
                      </div>

                      {/* 3 运行与同步 */}
                      <div className="min-w-0 pl-[2.875rem] lg:pl-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span
                            className={badgeClass(
                              account.status === "active"
                                ? "ok"
                                : account.status === "error"
                                  ? "warn"
                                  : "muted",
                            )}
                          >
                            {statusText(account.status)}
                          </span>
                          <span className="whitespace-nowrap text-[11px] tabular-nums text-slate-400">
                            收信 {formatTime(account.lastSyncAt, "未同步")}
                          </span>
                          <span className="whitespace-nowrap text-[11px] tabular-nums text-slate-400">
                            测试 {formatTime(account.lastTestedAt)}
                          </span>
                        </div>

                        {account.lastError ? (
                          <p className="mt-1 flex min-w-0 items-center gap-1 text-[10px] text-rose-600">
                            <AlertTriangle className="h-3 w-3 shrink-0" />
                            <span className="min-w-0 flex-1 truncate">{account.lastError}</span>
                            {account.syncFailCount > 0 ? (
                              <span className="shrink-0 tabular-nums">失败 {account.syncFailCount} 次</span>
                            ) : null}
                          </p>
                        ) : null}
                      </div>

                      {/* 4 操作 */}
                      <div className="flex items-center gap-1 pl-[2.875rem] lg:justify-end lg:pl-0">
                        {account.canManage ? (
                          <>
                            <button
                              type="button"
                              className={rowAction}
                              onClick={(event) => {
                                event.stopPropagation();
                                runSync(account);
                              }}
                              disabled={pending || account.status !== "active"}
                              title="立即收信"
                            >
                              <Inbox className="h-3.5 w-3.5" />
                              立即收信
                            </button>
                            <button
                              type="button"
                              className={iconAction}
                              onClick={(event) => {
                                event.stopPropagation();
                                setOpenMenuId(menuOpen ? null : account.id);
                              }}
                              aria-haspopup="menu"
                              aria-expanded={menuOpen}
                              aria-label="更多操作"
                            >
                              <MoreHorizontal className="h-4 w-4" />
                            </button>
                          </>
                        ) : null}
                      </div>
                    </div>

                    {menuOpen ? (
                      <div
                        role="menu"
                        className="absolute right-0 top-full z-30 mt-1 w-40 rounded-xl bg-white p-1 shadow-[0_16px_40px_-24px_rgba(0,0,0,0.45)] ring-1 ring-black/5"
                      >
                        <button
                          type="button"
                          role="menuitem"
                          className={menuItem}
                          onClick={() => {
                            setOpenMenuId(null);
                            runTest(account);
                          }}
                          disabled={pending}
                        >
                          <RefreshCw className="h-3.5 w-3.5 text-slate-400" />
                          测试连接
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className={menuItem}
                          onClick={() => {
                            setOpenMenuId(null);
                            openEdit(account);
                          }}
                          disabled={pending}
                        >
                          <Pencil className="h-3.5 w-3.5 text-slate-400" />
                          编辑账号
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className={menuItem}
                          onClick={() => {
                            setOpenMenuId(null);
                            openShare(account);
                          }}
                          disabled={pending}
                        >
                          <Share2 className="h-3.5 w-3.5 text-slate-400" />
                          共享设置
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className={`${menuItem} ${
                            account.status === "active" ? "text-rose-600 hover:bg-rose-50" : ""
                          }`}
                          onClick={() => {
                            setOpenMenuId(null);
                            toggle(account);
                          }}
                          disabled={pending}
                        >
                          <Power className="h-3.5 w-3.5" />
                          {account.status === "active" ? "停用账号" : "启用账号"}
                        </button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            </>
          )}
        </div>
      </section>

      <section className={`mt-4 ${tab === "blocklist" ? "" : "hidden"}`}>
        <MailBlocklistCard entries={blocklist} canManage={canSuppression} />
      </section>

      <section className={`mt-4 ${tab === "suppressions" ? "" : "hidden"}`}>
        <MailSuppressionCard
          entries={suppressions}
          canManage={canSuppression}
          canExport={canArchiveExport}
        />
      </section>

      <section className={`mt-4 ${tab === "autoReply" ? "" : "hidden"}`}>
        <MailAutoReplyCard
          accounts={manageableAccounts.map((account) => ({
            id: account.id,
            email: account.email,
            displayName: account.displayName,
          }))}
          replies={autoReplies.filter((row) =>
            manageableAccounts.some((account) => account.id === row.accountId),
          )}
          canManage={manageableAccounts.length > 0}
        />
      </section>

      <section className={`mt-4 ${tab === "templates" ? "" : "hidden"}`}>
        <MailTemplateCard templates={templates} canManage={canManage} />
      </section>

      <section className={`mt-4 ${tab === "signature" ? "" : "hidden"}`}>
        <MailSignatureCard
          signatures={signatures}
          accounts={accounts.map((account) => ({ id: account.id, email: account.email }))}
        />
      </section>

      <section className={`mt-4 ${tab === "quickReplies" ? "" : "hidden"}`}>
        <MailQuickReplyCard quickReplies={quickReplies} />
      </section>

      <Modal
        open={detailAccount !== null}
        title={detailAccount ? `邮箱详情 · ${detailAccount.email}` : "邮箱详情"}
        description="服务器与凭据仅展示脱敏信息"
        onClose={() => setDetailAccount(null)}
        footer={
          <>
            <button type="button" className={btnGhost} onClick={() => setDetailAccount(null)}>
              关闭
            </button>
            {detailAccount?.canManage ? (
              <button
                type="button"
                className={btnBlue}
                onClick={() => {
                  const account = detailAccount;
                  if (account) {
                    setDetailAccount(null);
                    openEdit(account);
                  }
                }}
              >
                编辑账号
              </button>
            ) : null}
          </>
        }
      >
        {detailAccount ? (
          <div className="grid gap-4">
            <dl className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
              <div className="rounded-xl bg-[#F5F5F7] px-3 py-2">
                <dt className="text-[10px] font-medium text-zinc-400">接入方式</dt>
                <dd className="mt-0.5 truncate font-medium text-zinc-800">
                  {PROVIDER_LABEL[detailAccount.provider]}
                </dd>
              </div>
              <div className="rounded-xl bg-[#F5F5F7] px-3 py-2">
                <dt className="text-[10px] font-medium text-zinc-400">可见范围</dt>
                <dd className="mt-0.5 truncate font-medium text-zinc-800">
                  {VISIBILITY_LABEL[detailAccount.visibility]}
                </dd>
              </div>
              <div className="rounded-xl bg-[#F5F5F7] px-3 py-2">
                <dt className="text-[10px] font-medium text-zinc-400">归属人</dt>
                <dd className="mt-0.5 truncate font-medium text-zinc-800">{detailAccount.ownerName}</dd>
              </div>
              <div className="rounded-xl bg-[#F5F5F7] px-3 py-2">
                <dt className="text-[10px] font-medium text-zinc-400">所属部门</dt>
                <dd className="mt-0.5 truncate font-medium text-zinc-800">{detailAccount.departmentName}</dd>
              </div>
            </dl>

            <div>
              <p className={fieldLabel}>服务器</p>
              <dl className="grid grid-cols-2 gap-2 text-[11px]">
                <div className="rounded-xl bg-[#F5F5F7] px-3 py-2">
                  <dt className="text-[10px] font-medium text-zinc-400">IMAP</dt>
                  <dd className="mt-0.5 truncate font-medium tabular-nums text-zinc-800">
                    {detailAccount.imapHost}:{detailAccount.imapPort}
                  </dd>
                </div>
                <div className="rounded-xl bg-[#F5F5F7] px-3 py-2">
                  <dt className="text-[10px] font-medium text-zinc-400">SMTP</dt>
                  <dd className="mt-0.5 truncate font-medium tabular-nums text-zinc-800">
                    {detailAccount.smtpHost}:{detailAccount.smtpPort}
                  </dd>
                </div>
                <div className="rounded-xl bg-[#F5F5F7] px-3 py-2">
                  <dt className="text-[10px] font-medium text-zinc-400">编码</dt>
                  <dd className="mt-0.5 font-medium text-zinc-800">{detailAccount.charset}</dd>
                </div>
                <div className="rounded-xl bg-[#F5F5F7] px-3 py-2">
                  <dt className="text-[10px] font-medium text-zinc-400">初始回拉</dt>
                  <dd className="mt-0.5 font-medium tabular-nums text-zinc-800">
                    {detailAccount.initialWindowDays} 天
                  </dd>
                </div>
              </dl>
            </div>

            <div>
              <p className={fieldLabel}>凭据与同步</p>
              <dl className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
                <div className="rounded-xl bg-[#F5F5F7] px-3 py-2">
                  <dt className="text-[10px] font-medium text-zinc-400">密码</dt>
                  <dd className="mt-0.5 font-medium tracking-[0.12em] tabular-nums text-zinc-800">
                    {detailAccount.secretLast4 ? `••••••••${detailAccount.secretLast4}` : "••••"}
                  </dd>
                </div>
                <div className="rounded-xl bg-[#F5F5F7] px-3 py-2">
                  <dt className="text-[10px] font-medium text-zinc-400">上次测试</dt>
                  <dd className="mt-0.5 font-medium tabular-nums text-zinc-800">
                    {formatTime(detailAccount.lastTestedAt)}
                  </dd>
                </div>
                <div className="rounded-xl bg-[#F5F5F7] px-3 py-2">
                  <dt className="text-[10px] font-medium text-zinc-400">上次收信</dt>
                  <dd className="mt-0.5 font-medium tabular-nums text-zinc-800">
                    {formatTime(detailAccount.lastSyncAt, "未同步")}
                  </dd>
                </div>
                <div className="rounded-xl bg-[#F5F5F7] px-3 py-2">
                  <dt className="text-[10px] font-medium text-zinc-400">连续失败</dt>
                  <dd className="mt-0.5 font-medium tabular-nums text-zinc-800">
                    {detailAccount.syncFailCount} 次
                  </dd>
                </div>
              </dl>
            </div>

            <div>
              <p className={fieldLabel}>上次收信摘要</p>
              {detailAccount.lastSyncSummary ? (
                <div className="rounded-xl bg-apple-canvas px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="min-w-0 truncate text-[10px] font-medium tabular-nums text-zinc-400">
                      {formatTime(detailAccount.lastSyncSummary.at, "未同步")}
                    </p>
                    {detailAccount.lastSyncSummary.hasMore ? (
                      <span className="shrink-0 whitespace-nowrap text-[10px] font-medium text-amber-600">
                        还有更多待拉取
                      </span>
                    ) : null}
                  </div>
                  <dl className="mt-1.5 grid grid-cols-4 gap-2 text-center">
                    <div className="min-w-0">
                      <dt className="text-[10px] font-medium text-zinc-400">新增</dt>
                      <dd className="mt-0.5 text-[13px] font-semibold tabular-nums text-zinc-800">
                        {detailAccount.lastSyncSummary.inserted}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-[10px] font-medium text-zinc-400">跳过</dt>
                      <dd className="mt-0.5 text-[13px] font-semibold tabular-nums text-amber-600">
                        {detailAccount.lastSyncSummary.skipped}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-[10px] font-medium text-zinc-400">黑名单</dt>
                      <dd className="mt-0.5 text-[13px] font-semibold tabular-nums text-rose-600">
                        {detailAccount.lastSyncSummary.blocked}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-[10px] font-medium text-zinc-400">归档</dt>
                      <dd className="mt-0.5 text-[13px] font-semibold tabular-nums text-emerald-600">
                        {detailAccount.lastSyncSummary.archived}
                      </dd>
                    </div>
                  </dl>
                </div>
              ) : (
                <p className={`${meta} rounded-xl bg-apple-canvas px-3 py-2`}>还没有成功同步记录。</p>
              )}
            </div>

            {detailAccount.lastError ? (
              <p className="flex items-start gap-1.5 rounded-xl bg-rose-50 px-3 py-2 text-[11px] leading-relaxed text-rose-600">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 break-words">{detailAccount.lastError}</span>
                {detailAccount.syncFailCount > 0 ? (
                  <span className="shrink-0 whitespace-nowrap tabular-nums text-rose-500">
                    连续失败 {detailAccount.syncFailCount} 次
                  </span>
                ) : null}
              </p>
            ) : null}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={form !== null}
        title={form?.id ? "编辑邮箱账号" : "绑定邮箱账号"}
        description="Gmail 使用应用专用密码；通用账号需开启 IMAP 与 SMTP 的 SSL/TLS"
        pending={pending}
        onClose={() => {
          if (!pending) {
            setForm(null);
          }
        }}
        footer={
          <>
            {inline ? (
              <p className="mr-auto max-w-[62%] text-[12px] leading-relaxed text-rose-600">{inline}</p>
            ) : null}
            <button type="button" className={btnGhost} onClick={() => setForm(null)} disabled={pending}>
              取消
            </button>
            <button
              type="button"
              className={btnBlue}
              onClick={submitForm}
              disabled={pending || !form?.email.trim() || (!form?.id && !form?.secret.trim())}
            >
              {pending ? "保存中…" : "保存"}
            </button>
          </>
        }
      >
        {form ? (
          <div className={formGrid}>
            <label>
              <span className={fieldLabel}>接入方式 *</span>
              <Select
                className="w-full"
                value={form.provider}
                onValueChange={(value) => changeProvider(value as MailProvider)}
                options={[
                  { value: "gmail", label: "Gmail（应用专用密码）" },
                  { value: "custom", label: "通用 IMAP / SMTP" },
                ]}
              />
            </label>
            <label>
              <span className={fieldLabel}>可见范围</span>
              <Select
                className="w-full"
                value={form.visibility}
                onValueChange={(value) =>
                  setForm((current) => current && { ...current, visibility: value as MailVisibility })
                }
                options={[
                  { value: "private", label: "仅本人" },
                  { value: "department", label: "本部门" },
                  { value: "shared", label: "按共享名单" },
                ]}
              />
            </label>
            <label>
              <span className={fieldLabel}>邮箱地址 *</span>
              <input
                className={input}
                value={form.email}
                onChange={(event) => {
                  setDomainResult(null);
                  setForm((current) => current && { ...current, email: event.target.value });
                }}
                placeholder="sales@example.com"
                autoComplete="off"
              />
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="text-[11px] font-medium text-apple-blue hover:underline disabled:cursor-not-allowed disabled:opacity-40"
                  onClick={checkDomain}
                  disabled={domainChecking || pending || !form.email.trim()}
                >
                  {domainChecking ? "检查中…" : "检查发件域"}
                </button>
                {domainResult && domainResult.email === form.email.trim() ? (
                  <span
                    className={`text-[11px] leading-relaxed ${
                      domainResult.ok ? "text-emerald-600" : "text-rose-600"
                    }`}
                  >
                    {domainResult.message}
                  </span>
                ) : null}
              </div>
            </label>
            <label>
              <span className={fieldLabel}>显示名称</span>
              <input
                className={input}
                value={form.displayName}
                maxLength={120}
                onChange={(event) =>
                  setForm((current) => current && { ...current, displayName: event.target.value })
                }
                placeholder="如：外贸销售公共邮箱"
              />
            </label>
            <label>
              <span className={fieldLabel}>指定使用人</span>
              <Select
                className="w-full"
                value={form.ownerUserId}
                onValueChange={(value) =>
                  setForm((current) => current && { ...current, ownerUserId: value })
                }
                options={ownerOptions}
              />
            </label>
            <label>
              <span className={fieldLabel}>登录账号</span>
              <input
                className={input}
                value={form.username}
                onChange={(event) =>
                  setForm((current) => current && { ...current, username: event.target.value })
                }
                placeholder="留空则使用邮箱地址"
                autoComplete="off"
              />
            </label>
            <label>
              <span className={fieldLabel}>
                {form.provider === "gmail" ? "应用专用密码" : "密码"} {form.id ? "" : "*"}
              </span>
              <input
                className={input}
                type="password"
                value={form.secret}
                onChange={(event) =>
                  setForm((current) => current && { ...current, secret: event.target.value })
                }
                placeholder={form.id ? "留空表示不修改" : "只加密存储，前端仅展示末 4 位"}
                autoComplete="new-password"
              />
            </label>
            <label>
              <span className={fieldLabel}>IMAP 服务器</span>
              <input
                className={input}
                value={form.imapHost}
                disabled={form.provider === "gmail"}
                onChange={(event) =>
                  setForm((current) => current && { ...current, imapHost: event.target.value })
                }
                placeholder="imap.example.com"
              />
            </label>
            <label>
              <span className={fieldLabel}>IMAP 端口</span>
              <input
                className={`${input} tabular-nums`}
                value={form.imapPort}
                disabled={form.provider === "gmail"}
                onChange={(event) =>
                  setForm((current) => current && { ...current, imapPort: event.target.value })
                }
                placeholder="993"
              />
            </label>
            <label>
              <span className={fieldLabel}>SMTP 服务器</span>
              <input
                className={input}
                value={form.smtpHost}
                disabled={form.provider === "gmail"}
                onChange={(event) =>
                  setForm((current) => current && { ...current, smtpHost: event.target.value })
                }
                placeholder="smtp.example.com"
              />
            </label>
            <label>
              <span className={fieldLabel}>SMTP 端口</span>
              <input
                className={`${input} tabular-nums`}
                value={form.smtpPort}
                disabled={form.provider === "gmail"}
                onChange={(event) =>
                  setForm((current) => current && { ...current, smtpPort: event.target.value })
                }
                placeholder="465 / 587"
              />
            </label>
            <label>
              <span className={fieldLabel}>编码</span>
              <input
                className={input}
                value={form.charset}
                maxLength={40}
                onChange={(event) =>
                  setForm((current) => current && { ...current, charset: event.target.value })
                }
                placeholder="UTF-8"
              />
            </label>
            <label>
              <span className={fieldLabel}>初始回拉窗口（天）</span>
              <input
                className={`${input} tabular-nums`}
                value={form.initialWindowDays}
                onChange={(event) =>
                  setForm((current) => current && { ...current, initialWindowDays: event.target.value })
                }
                placeholder="90"
              />
            </label>
            <p className={`${meta} sm:col-span-2`}>
              IMAP 固定 993（SSL），SMTP 仅允许 465（SSL）或 587（STARTTLS）；内网、回环与保留地址会被拒绝。
              指定使用人后，该成员可查看并使用此邮箱；如需多人共同使用，请在「共享设置」中添加成员。
            </p>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={shareTarget !== null}
        title={`共享邮箱 · ${shareTarget?.email ?? ""}`}
        description="账号密码始终加密保存，页面仅显示末 4 位；共享成员无法查看完整凭据"
        pending={pending}
        onClose={() => {
          if (!pending) {
            setShareTarget(null);
          }
        }}
        footer={
          <>
            {inline ? (
              <p className="mr-auto max-w-[62%] text-[12px] leading-relaxed text-rose-600">{inline}</p>
            ) : null}
            <button type="button" className={btnGhost} onClick={() => setShareTarget(null)} disabled={pending}>
              关闭
            </button>
            <button
              type="button"
              className={btnBlue}
              onClick={submitShare}
              disabled={pending || !shareGrantee}
            >
              {pending ? "保存中…" : "添加共享"}
            </button>
          </>
        }
      >
        <div className="grid gap-3.5">
          <div>
            <p className={fieldLabel}>已共享（{targetShares.length}）</p>
            {targetShares.length === 0 ? (
              <p className="mt-2 rounded-xl bg-apple-canvas px-3 py-3 text-[12px] text-zinc-500">
                还没有共享给任何人。
              </p>
            ) : (
              <ul className="mt-2 divide-y divide-black/[0.04] rounded-xl border border-black/[0.05]">
                {targetShares.map((share) => (
                  <li key={share.id} className="flex items-center gap-2 px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12px] text-zinc-900">{share.granteeName}</p>
                      <p className="mt-0.5 truncate text-[11px] text-zinc-400">
                        {CAPABILITY_LABEL[share.capability]}
                        {share.validUntil
                          ? ` · 有效期至 ${new Date(share.validUntil).toLocaleDateString("zh-CN")}`
                          : " · 长期有效"}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="shrink-0 rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                      onClick={() => removeShare(share.id)}
                      disabled={pending}
                    >
                      撤销
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className={formGrid}>
            <label>
              <span className={fieldLabel}>共享给 *</span>
              <Select
                className="w-full"
                value={shareGrantee}
                onValueChange={setShareGrantee}
                options={[
                  { value: "", label: "请选择成员" },
                  ...members.map((member) => ({
                    value: member.id,
                    label: `${member.name}（${member.departmentName}）`,
                  })),
                ]}
              />
            </label>
            <label>
              <span className={fieldLabel}>能力</span>
              <Select
                className="w-full"
                value={shareCapability}
                onValueChange={(value) => setShareCapability(value as MailShareCapability)}
                options={[
                  { value: "read", label: "只读（查看账号配置与邮件）" },
                  { value: "send", label: "可发信（使用该邮箱发信）" },
                  ...(shareTarget?.canGrantManage
                    ? [{ value: "manage", label: "可管理（编辑配置、共享与启停）" }]
                    : []),
                ]}
              />
              <p className={`${meta} mt-1`}>{CAPABILITY_HINT[shareCapability]}</p>
            </label>
            <label>
              <span className={fieldLabel}>有效期</span>
              <input
                className={input}
                type="date"
                value={shareValidUntil}
                onChange={(event) => setShareValidUntil(event.target.value)}
              />
            </label>
            <label>
              <span className={fieldLabel}>原因</span>
              <input
                className={input}
                value={shareReason}
                maxLength={200}
                onChange={(event) => setShareReason(event.target.value)}
                placeholder="如：休假期间临时接管"
              />
            </label>
          </div>
        </div>
      </Modal>
    </>
  );
}
