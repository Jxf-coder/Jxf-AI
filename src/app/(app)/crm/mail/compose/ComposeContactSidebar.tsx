"use client";

import { useEffect, useState } from "react";

import { Loader2, Search } from "lucide-react";

import { input } from "@/components/knowledge/tokens";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";

import {
  loadComposeAccountMethods,
  searchComposeAccounts,
  type ComposeAccountCandidate,
  type ComposeAccountContact,
  type ComposeAccountMethods,
} from "./actions";

interface ComposeContactSidebarProps {
  /** 从客户档案进入时带入的客户 ID；直接写邮件时为空 */
  initialAccountId: string;
  /** 当前收件人邮箱（小写），用于双向高亮 */
  selectedEmails: string[];
  /** 当前抄送邮箱（小写），用于双向高亮 */
  selectedCcEmails: string[];
  /** L1：可检索租户全部客户；否则只显示本人私海与共享客户 */
  allCustomers: boolean;
  /** 追加收件人：不覆盖已有收件人，重复邮箱由父组件去重 */
  onAddRecipient: (email: string, name?: string) => void;
  /** 追加抄送：不覆盖已有抄送，重复邮箱由父组件去重 */
  onAddCc: (email: string) => void;
}

function ContactRow({
  name,
  jobTitle,
  email,
  phone,
  isPrimary,
  inTo,
  inCc,
  onAddTo,
  onAddCc,
}: {
  name: string;
  jobTitle?: string;
  email: string;
  phone?: string;
  isPrimary?: boolean;
  inTo: boolean;
  inCc: boolean;
  onAddTo: () => void;
  onAddCc: () => void;
}) {
  return (
    <li
      className={`rounded-xl border px-2.5 py-2 transition-colors ${
        inTo || inCc
          ? "border-apple-blue/30 bg-apple-blue-soft/50"
          : "border-black/[0.05] bg-white hover:border-black/[0.1]"
      }`}
    >
      <div className="flex items-center gap-1.5">
        <span className="truncate text-[12px] font-medium text-zinc-900" title={name}>
          {name}
        </span>
        {isPrimary ? (
          <span className="shrink-0 rounded-full bg-apple-blue-soft px-1.5 py-0.5 text-[10px] font-medium text-apple-blue">
            主
          </span>
        ) : null}
      </div>
      {jobTitle ? <p className="mt-0.5 truncate text-[10.5px] text-zinc-400">{jobTitle}</p> : null}
      {email ? (
        <button
          type="button"
          disabled={inTo}
          onClick={onAddTo}
          title={inTo ? `${email}（已在收件人中）` : `添加 ${email} 到收件人`}
          className={`mt-1 block w-full truncate text-left text-[11.5px] ${
            inTo ? "cursor-default text-apple-blue" : "text-zinc-600 hover:text-apple-blue"
          }`}
        >
          {email}
        </button>
      ) : null}
      {email ? (
        <div className="mt-1 flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={inTo}
            onClick={onAddTo}
            title={inTo ? "已在收件人中" : "添加到收件人"}
            className={`rounded-full px-2 py-0.5 text-[10.5px] transition-colors ${
              inTo
                ? "cursor-default bg-apple-blue text-white"
                : "bg-apple-canvas text-zinc-600 hover:bg-apple-blue-soft hover:text-apple-blue"
            }`}
          >
            {inTo ? "收件人已添加" : "+ 收件人"}
          </button>
          <button
            type="button"
            disabled={inCc}
            onClick={onAddCc}
            title={inCc ? "已在抄送中" : "添加到抄送"}
            className={`rounded-full px-2 py-0.5 text-[10.5px] transition-colors ${
              inCc
                ? "cursor-default bg-zinc-700 text-white"
                : "bg-apple-canvas text-zinc-600 hover:bg-apple-blue-soft hover:text-apple-blue"
            }`}
          >
            {inCc ? "抄送已添加" : "+ 抄送"}
          </button>
        </div>
      ) : null}
      {phone ? (
        <p className="mt-1 truncate text-[11px] tabular-nums text-zinc-500" title={phone}>
          {phone}
        </p>
      ) : null}
    </li>
  );
}

/**
 * 写邮件页「客户联系方式」侧边栏。
 *
 * - 有 accountId：直接加载该客户的全部已建档联系方式；
 * - 无 accountId：顶部搜索框，按客户名称 / 邮箱 / 客户编号检索后带出联系方式；
 * - 点击邮箱只追加收件人并回写高亮，不影响主题、正文、签名与附件；
 * - 数据范围由服务端强制过滤：L1 为租户全部客户，其他等级为「本人私海 + 共享客户」。
 */
export function ComposeContactSidebar({
  initialAccountId,
  selectedEmails,
  selectedCcEmails,
  allCustomers,
  onAddRecipient,
  onAddCc,
}: ComposeContactSidebarProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ComposeAccountCandidate[]>([]);
  const [searching, setSearching] = useState(false);
  const [account, setAccount] = useState<ComposeAccountMethods["account"] | null>(null);
  const [contacts, setContacts] = useState<ComposeAccountContact[]>([]);
  const [loadingAccount, setLoadingAccount] = useState(Boolean(initialAccountId));
  const [hint, setHint] = useState("");

  const selected = new Set(selectedEmails.map((email) => email.trim().toLowerCase()));
  const selectedCc = new Set(selectedCcEmails.map((email) => email.trim().toLowerCase()));

  async function pickAccount(id: string, email?: { email: string; name?: string }) {
    setQuery("");
    setResults([]);
    setHint("");
    setLoadingAccount(true);
    const result = await loadComposeAccountMethods({ accountId: id });
    setLoadingAccount(false);
    if (!result.ok) {
      setHint(result.message);
      return;
    }
    if (!result.data) {
      setAccount(null);
      setContacts([]);
      setHint(
        allCustomers
          ? "该客户不存在、已归档或无权访问，无法带出联系方式。"
          : "该客户不在你的私海或共享范围内，无法带出联系方式。",
      );
      return;
    }
    setAccount(result.data.account);
    setContacts(result.data.contacts);
    if (email?.email) {
      onAddRecipient(email.email, email.name ?? "");
    }
  }

  // 携带 accountId 进入：首屏直接加载该客户联系方式
  useEffect(() => {
    if (!initialAccountId) {
      return;
    }
    let cancelled = false;
    setLoadingAccount(true);
    void (async () => {
      const result = await loadComposeAccountMethods({ accountId: initialAccountId });
      if (cancelled) {
        return;
      }
      setLoadingAccount(false);
      if (!result.ok) {
        setHint(result.message);
        return;
      }
      if (!result.data) {
        setHint(
          allCustomers
            ? "该客户不存在、已归档或无权访问，无法带出联系方式。"
            : "该客户不在你的私海或共享范围内，无法带出联系方式。",
        );
        return;
      }
      setAccount(result.data.account);
      setContacts(result.data.contacts);
    })();
    return () => {
      cancelled = true;
    };
  }, [initialAccountId]);

  // 关键词实时检索（防抖 240ms）
  useEffect(() => {
    const keyword = query.trim();
    if (keyword.length < 1) {
      setResults([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      const result = await searchComposeAccounts({ keyword });
      if (cancelled) {
        return;
      }
      setSearching(false);
      if (!result.ok) {
        setHint(result.message);
        setResults([]);
        return;
      }
      setHint("");
      setResults(result.items);
    }, 240);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  return (
    <aside className="flex flex-col gap-3 rounded-2xl border border-hairline bg-white p-4 shadow-card xl:sticky xl:top-4">
      <div>
        <h2 className="text-[13px] font-semibold tracking-tight text-zinc-900">客户联系方式</h2>
        <p className="mt-0.5 text-[11px] text-zinc-400">
          {allCustomers
            ? "显示当前租户全部客户"
            : "仅显示本人负责的私海客户与共享给我的客户"}
        </p>
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索客户名称 / 邮箱 / 客户编号"
          aria-label="搜索客户名称 / 邮箱 / 客户编号"
          className={`${input} ui-search-both`}
        />
        {searching ? (
          <Loader2 className="absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-zinc-400" />
        ) : null}
      </div>

      {results.length > 0 ? (
        <ul className="max-h-72 divide-y divide-black/[0.04] overflow-y-auto rounded-xl border border-black/[0.06]">
          {results.map((item) => (
            <li key={item.id} className="px-2.5 py-2">
              <button
                type="button"
                onClick={() => void pickAccount(item.id)}
                className="block w-full text-left"
              >
                <span className="block truncate text-[12.5px] font-medium text-zinc-900" title={item.name}>
                  {item.name}
                </span>
                <span className="mt-0.5 block truncate text-[11px] text-zinc-400">
                  {item.code}
                  {item.contactCount > 0 ? ` · ${item.contactCount} 位联系人` : ""}
                </span>
              </button>
              {item.emails.length > 0 ? (
                <div className="mt-1 flex flex-wrap gap-1">
                  {item.emails.map((entry) => (
                    <button
                      key={entry.email}
                      type="button"
                      onClick={() => void pickAccount(item.id, entry)}
                      title={entry.email}
                      className="max-w-full truncate rounded-full bg-apple-canvas px-2 py-0.5 text-[10.5px] text-zinc-600 transition-colors hover:bg-apple-blue-soft hover:text-apple-blue"
                    >
                      {entry.email}
                    </button>
                  ))}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {query.trim() && !searching && results.length === 0 ? (
        <p className="text-[11.5px] leading-relaxed text-zinc-400">
          {allCustomers
            ? "没有匹配的客户，可直接在收件人栏手动输入邮箱。"
            : "没有匹配的客户。公海未领用或其他同事私海不会出现在结果中；可直接在收件人栏手动输入邮箱。"}
        </p>
      ) : null}

      {hint ? (
        <p className="rounded-xl bg-amber-50 px-2.5 py-2 text-[11.5px] leading-relaxed text-amber-700">
          {hint}
        </p>
      ) : null}

      {loadingAccount ? (
        <SkeletonGroup label="正在加载客户信息" className="space-y-2">
          <Skeleton className="h-9 rounded-xl bg-apple-canvas" />
          <Skeleton className="h-9 rounded-xl bg-apple-canvas" />
          <Skeleton className="h-9 rounded-xl bg-apple-canvas" />
        </SkeletonGroup>
      ) : null}

      {!loadingAccount && account ? (
        <div className="min-w-0">
          <div className="rounded-xl bg-apple-canvas px-2.5 py-2">
            <p className="truncate text-[12.5px] font-semibold text-zinc-900" title={account.name}>
              {account.name}
            </p>
            <p className="mt-0.5 truncate text-[11px] text-zinc-500">{account.code}</p>
            {account.phone ? (
              <p className="mt-0.5 truncate text-[11px] tabular-nums text-zinc-500">{account.phone}</p>
            ) : null}
          </div>

          <div className="mt-2 flex items-center justify-between">
            <span className="text-[10.5px] font-semibold uppercase tracking-wide text-zinc-400">
              联系方式
            </span>
            <button
              type="button"
              className="text-[11px] text-apple-blue hover:underline"
              onClick={() => {
                setAccount(null);
                setContacts([]);
              }}
            >
              切换客户
            </button>
          </div>

          <ul className="mt-1.5 space-y-2">
            {account.email && !contacts.some((item) => item.email === account.email.toLowerCase()) ? (
              <ContactRow
                name={`${account.name}（客户档案）`}
                email={account.email}
                phone={account.phone}
                inTo={selected.has(account.email.toLowerCase())}
                inCc={selectedCc.has(account.email.toLowerCase())}
                onAddTo={() => onAddRecipient(account.email, account.name)}
                onAddCc={() => onAddCc(account.email)}
              />
            ) : null}
            {contacts.map((contact) => (
              <ContactRow
                key={contact.id}
                name={contact.name}
                jobTitle={contact.jobTitle}
                email={contact.email}
                phone={contact.phone}
                isPrimary={contact.isPrimary}
                inTo={Boolean(contact.email) && selected.has(contact.email)}
                inCc={Boolean(contact.email) && selectedCc.has(contact.email)}
                onAddTo={() => onAddRecipient(contact.email, contact.name)}
                onAddCc={() => onAddCc(contact.email)}
              />
            ))}
          </ul>

          {contacts.length === 0 && !account.email ? (
            <p className="mt-2 text-[11.5px] leading-relaxed text-zinc-400">
              该客户还没有可用的联系方式，可在档案里补录联系人后再带回。
            </p>
          ) : null}
        </div>
      ) : null}

      {!loadingAccount && !account && !hint ? (
        <p className="text-[11.5px] leading-relaxed text-zinc-400">
          输入关键词搜索客户，选中后展示该客户档案下的全部联系方式；邮箱可一键添加到收件人或抄送，不影响已编辑的正文与附件。
        </p>
      ) : null}
    </aside>
  );
}
