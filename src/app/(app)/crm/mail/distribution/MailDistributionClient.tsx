"use client";

import { useMemo, useState, useTransition } from "react";

import { useRouter } from "next/navigation";

import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  Settings2,
  Trash2,
  Users,
} from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { btnBlue, btnGhost, emptyState, fieldLabel, input, meta } from "@/components/knowledge/tokens";
import { EmptyState } from "@/components/knowledge/EmptyState";
import type {
  MailDistributionKeywordItem,
  MailDistributionMessageItem,
  MailDistributionMode,
  MailDistributionRuleItem,
} from "@/lib/mail/types";

import { moveMailMessages } from "../actions";
import {
  addDistributionKeyword,
  addRotationMember,
  deleteDistributionKeyword,
  distributeMails,
  moveRotationMember,
  removeRotationMember,
  saveDistributionRule,
  setRotationSkip,
  toggleDistributionKeyword,
  toggleRotationMember,
} from "./actions";

const panel =
  "overflow-hidden rounded-2xl border border-hairline bg-white shadow-card";
const searchField =
  "h-9 w-full rounded-xl border-0 bg-apple-canvas pl-9 pr-3 text-[12px] text-zinc-900 outline-none transition-colors placeholder:text-zinc-400 focus:bg-white focus:ring-2 focus:ring-apple-blue/20";
const rowAction =
  "inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[11px] font-medium text-zinc-600 transition-colors hover:bg-apple-canvas hover:text-zinc-900 disabled:cursor-not-allowed disabled:opacity-40";
const LIST_GRID =
  "grid-cols-[26px_minmax(0,1.05fr)_minmax(0,2.2fr)_6.5rem_7rem_11rem]";

const TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  const parts = TIME_FORMATTER.formatToParts(date);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const hour = pick("hour") === "24" ? "00" : pick("hour");
  return `${pick("month")}-${pick("day")} ${hour}:${pick("minute")}`;
}

const MODE_OPTIONS: { value: MailDistributionMode; label: string; desc: string }[] = [
  {
    value: "auto",
    label: "自动分发",
    desc: "命中客户交给客户负责人；未命中客户时按轮流顺序分派",
  },
  { value: "manual", label: "手动分发", desc: "收信不自动分派，在列表中逐封或批量分发" },
  { value: "assign", label: "按指定人员分发", desc: "该邮箱收到的所有来信都交给同一人" },
  { value: "keyword", label: "指定关键字分发", desc: "主题或正文包含关键字时按规则分派" },
];

export function MailDistributionClient({
  accounts,
  rules,
  keywords,
  members,
  rotationMembers,
  rotationSkipAccounts,
  messages,
  canDistribute,
}: {
  accounts: { id: string; email: string; displayName: string; canManage: boolean }[];
  rules: MailDistributionRuleItem[];
  keywords: MailDistributionKeywordItem[];
  members: { id: string; name: string; departmentName: string }[];
  rotationMembers: { accountId: string; userId: string; name: string; paused: boolean }[];
  rotationSkipAccounts: string[];
  messages: MailDistributionMessageItem[];
  canDistribute: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [accountFilter, setAccountFilter] = useState("");
  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [activeId, setActiveId] = useState("");
  const [distributeOpen, setDistributeOpen] = useState(false);
  const [assignee, setAssignee] = useState("");
  const [rulesOpen, setRulesOpen] = useState(false);
  const [mode, setMode] = useState<MailDistributionMode>("manual");
  const [modeAssignee, setModeAssignee] = useState("");
  const [newPattern, setNewPattern] = useState("");
  const [newKeywordAssignee, setNewKeywordAssignee] = useState("");
  const [rotationUser, setRotationUser] = useState("");
  const [pendingTrash, setPendingTrash] = useState<MailDistributionMessageItem | null>(null);

  const memberOptions = members.map((member) => ({
    value: member.id,
    label: `${member.name}（${member.departmentName}）`,
  }));

  const ruleByAccount = useMemo(() => {
    const map = new Map<string, MailDistributionRuleItem>();
    for (const item of rules) {
      map.set(item.accountId, item);
    }
    return map;
  }, [rules]);

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return messages.filter((message) => {
      if (accountFilter && message.accountId !== accountFilter) {
        return false;
      }
      if (!keyword) {
        return true;
      }
      return (
        message.fromAddr.toLowerCase().includes(keyword) ||
        message.subject.toLowerCase().includes(keyword) ||
        message.snippet.toLowerCase().includes(keyword) ||
        message.distributedName.toLowerCase().includes(keyword)
      );
    });
  }, [messages, accountFilter, search]);

  const active = filtered.find((message) => message.id === activeId) ?? null;
  const selectedSet = new Set(selectedIds);
  const activeAccount = accounts.find((account) => account.id === accountFilter) ?? null;
  const accountKeywords = keywords.filter((item) => item.accountId === accountFilter);
  const accountRotation = rotationMembers.filter((item) => item.accountId === accountFilter);
  const rotationSkip = rotationSkipAccounts.includes(accountFilter);
  const availableRotationMembers = members.filter(
    (member) => !accountRotation.some((item) => item.userId === member.id),
  );
  const distributedCount = filtered.filter((message) => message.distributedTo).length;

  function toggleSelected(id: string) {
    setSelectedIds((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  }

  function toggleAll() {
    const visibleIds = filtered.map((message) => message.id);
    setSelectedIds((current) =>
      visibleIds.length > 0 && visibleIds.every((id) => current.includes(id)) ? [] : visibleIds,
    );
  }

  function openDistribute(ids: string[]) {
    if (!canDistribute) {
      toast("没有邮件分发权限", "error");
      return;
    }
    if (ids.length === 0) {
      return;
    }
    setSelectedIds(ids);
    setAssignee("");
    setDistributeOpen(true);
  }

  function submitDistribute() {
    startTransition(async () => {
      const result = await distributeMails({ messageIds: selectedIds, assigneeUserId: assignee });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setDistributeOpen(false);
        setSelectedIds([]);
        router.refresh();
      }
    });
  }

  function openRules() {
    if (!accountFilter) {
      toast("请先在顶部选择要配置的发件邮箱", "error");
      return;
    }
    const rule = ruleByAccount.get(accountFilter);
    setMode(rule?.mode ?? "manual");
    setModeAssignee(rule?.assigneeUserId ?? "");
    setNewPattern("");
    setNewKeywordAssignee("");
    setRulesOpen(true);
  }

  function saveRule() {
    if (!accountFilter) {
      return;
    }
    startTransition(async () => {
      const result = await saveDistributionRule({
        accountId: accountFilter,
        mode,
        assigneeUserId: modeAssignee,
      });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    });
  }

  function addKeyword() {
    if (!accountFilter || !newPattern.trim() || !newKeywordAssignee) {
      return;
    }
    startTransition(async () => {
      const result = await addDistributionKeyword({
        accountId: accountFilter,
        pattern: newPattern,
        assigneeUserId: newKeywordAssignee,
      });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setNewPattern("");
        router.refresh();
      }
    });
  }

  function toggleKeyword(item: MailDistributionKeywordItem) {
    startTransition(async () => {
      const result = await toggleDistributionKeyword({ id: item.id, enabled: !item.enabled });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    });
  }

  function removeKeyword(item: MailDistributionKeywordItem) {
    startTransition(async () => {
      const result = await deleteDistributionKeyword({ id: item.id });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    });
  }

  function addRotation() {
    if (!accountFilter || !rotationUser) {
      return;
    }
    startTransition(async () => {
      const result = await addRotationMember({ accountId: accountFilter, userId: rotationUser });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setRotationUser("");
        router.refresh();
      }
    });
  }

  function toggleRotation(item: { userId: string; paused: boolean }) {
    if (!accountFilter) {
      return;
    }
    startTransition(async () => {
      const result = await toggleRotationMember({
        accountId: accountFilter,
        userId: item.userId,
        paused: !item.paused,
      });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    });
  }

  function moveRotation(item: { userId: string }, direction: "up" | "down") {
    if (!accountFilter) {
      return;
    }
    startTransition(async () => {
      const result = await moveRotationMember({
        accountId: accountFilter,
        userId: item.userId,
        direction,
      });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    });
  }

  function removeRotation(item: { userId: string }) {
    if (!accountFilter) {
      return;
    }
    startTransition(async () => {
      const result = await removeRotationMember({ accountId: accountFilter, userId: item.userId });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    });
  }

  function toggleSkip(skip: boolean) {
    if (!accountFilter) {
      return;
    }
    startTransition(async () => {
      const result = await setRotationSkip({ accountId: accountFilter, skip });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    });
  }

  function moveToTrash() {
    if (!pendingTrash) {
      return;
    }
    const target = pendingTrash;
    startTransition(async () => {
      const result = await moveMailMessages({ ids: [target.id], folder: "trash" });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        if (activeId === target.id) {
          setActiveId("");
        }
        setSelectedIds((current) => current.filter((id) => id !== target.id));
        setPendingTrash(null);
        router.refresh();
      }
    });
  }

  function openInMailCenter(message: MailDistributionMessageItem) {
    router.push(
      `/crm/mail?folder=inbox&account=${message.accountId}&message=${message.id}`,
    );
  }

  return (
    <>
      <div className={`mt-4 ${panel}`}>
        {/* 工具栏：邮箱筛选、检索、分发规则 */}
        <div className="flex flex-col gap-2 border-b border-black/[0.05] p-4 lg:flex-row lg:items-center">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <Select
              className="w-56"
              value={accountFilter}
              onValueChange={(value) => {
                setAccountFilter(value);
                setSelectedIds([]);
                setActiveId("");
              }}
              options={[
                { value: "", label: "全部邮箱" },
                ...accounts.map((account) => ({
                  value: account.id,
                  label: account.displayName ? `${account.email} · ${account.displayName}` : account.email,
                })),
              ]}
            />
            <div className="relative min-w-[12rem] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
              <input
                className={searchField}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="搜索发件人、主题或正文"
                aria-label="搜索邮件"
                maxLength={80}
              />
            </div>
            <span className="shrink-0 rounded-full bg-apple-canvas px-2 py-0.5 text-[10px] font-medium tabular-nums text-zinc-500">
              共 {filtered.length} 封 · 已分发 {distributedCount}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              className={rowAction}
              onClick={() => router.refresh()}
              disabled={pending}
              title="刷新列表"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${pending ? "animate-spin" : ""}`} />
              刷新
            </button>
            <button
              type="button"
              className={`${btnGhost} h-9`}
              onClick={openRules}
              disabled={!accountFilter}
              title={accountFilter ? "配置当前邮箱的分发规则" : "请先选择发件邮箱"}
            >
              <Settings2 className="h-3.5 w-3.5" />
              分发规则
            </button>
          </div>
        </div>

        {/* 批量操作条 */}
        {selectedIds.length > 0 ? (
          <div className="flex items-center justify-between gap-2 border-b border-black/[0.05] bg-apple-canvas px-4 py-2">
            <p className="min-w-0 truncate text-[11px] tabular-nums text-zinc-600">
              已选 {selectedIds.length} 封
            </p>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                className={rowAction}
                onClick={() => setSelectedIds([])}
                disabled={pending}
              >
                取消选择
              </button>
              <button
                type="button"
                className={`${btnBlue} h-8 text-[11px]`}
                onClick={() => openDistribute(selectedIds)}
                disabled={pending || !canDistribute}
              >
                <Send className="h-3.5 w-3.5" />
                批量分发
              </button>
            </div>
          </div>
        ) : null}

        {/* 列表表头 */}
        <div
          className={`hidden ${LIST_GRID} items-center gap-3 border-b border-black/[0.05] bg-apple-canvas/60 px-4 py-2.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-400 lg:grid`}
        >
          <input
            type="checkbox"
            className="h-3.5 w-3.5 accent-apple-blue"
            checked={filtered.length > 0 && filtered.every((message) => selectedSet.has(message.id))}
            onChange={toggleAll}
            aria-label="全选当前列表"
          />
          <span>发件人</span>
          <span>主题</span>
          <span>分派</span>
          <span>时间</span>
          <span className="text-right">操作</span>
        </div>

        {filtered.length === 0 ? (
          <EmptyState className="m-4 min-h-[10rem]">
            {messages.length === 0
              ? "收件箱还没有来信；同步邮箱后会出现在这里。"
              : "没有符合筛选条件的邮件。"}
          </EmptyState>
        ) : (
          <ul className="max-h-[520px] divide-y divide-black/[0.05] overflow-y-auto">
            {filtered.map((message) => {
              const selected = selectedIds.includes(message.id);
              const isActive = activeId === message.id;
              return (
                <li key={message.id}>
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => setActiveId(isActive ? "" : message.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        setActiveId(message.id);
                      }
                    }}
                    className={`grid cursor-pointer grid-cols-1 items-start gap-2 px-4 py-2.5 transition-colors hover:bg-apple-hover-tint lg:items-center lg:gap-3 ${LIST_GRID} ${
                      isActive ? "bg-apple-blue-soft/50" : ""
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5 h-3.5 w-3.5 accent-apple-blue lg:mt-0"
                      checked={selected}
                      onClick={(event) => event.stopPropagation()}
                      onChange={() => toggleSelected(message.id)}
                      aria-label={`选择 ${message.subject}`}
                    />

                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          message.isRead ? "bg-zinc-200" : "bg-apple-blue"
                        }`}
                        aria-hidden
                      />
                      <span className="truncate text-[12px] text-zinc-700">{message.fromAddr || "—"}</span>
                      {message.hasAttachments ? (
                        <Paperclip className="h-3 w-3 shrink-0 text-zinc-300" />
                      ) : null}
                    </div>

                    <div className="min-w-0">
                      <p className="truncate text-[12px] font-medium text-zinc-800">{message.subject}</p>
                      <p className="mt-0.5 truncate text-[11px] text-zinc-400">
                        {message.crmAccountName
                          ? `${message.crmAccountCode ? `${message.crmAccountCode} · ` : ""}${message.crmAccountName}`
                          : message.accountEmail}
                        {message.snippet ? <span className="text-zinc-300"> · </span> : null}
                        {message.crmAccountName ? message.snippet : null}
                      </p>
                    </div>

                    <div className="min-w-0">
                      {message.distributedTo ? (
                        <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                          <CheckCircle2 className="h-3 w-3 shrink-0" />
                          <span className="truncate">{message.distributedName || "已分发"}</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-apple-canvas px-1.5 py-0.5 text-[10px] font-medium text-zinc-500">
                          <AlertCircle className="h-3 w-3" />
                          未分发
                        </span>
                      )}
                    </div>

                    <span className="whitespace-nowrap text-[11px] tabular-nums text-zinc-400">
                      {formatTime(message.receivedAt)}
                    </span>

                    <div className="flex items-center gap-0.5 lg:justify-end">
                      <button
                        type="button"
                        className={rowAction}
                        onClick={(event) => {
                          event.stopPropagation();
                          openDistribute([message.id]);
                        }}
                        disabled={pending || !canDistribute}
                      >
                        分发
                      </button>
                      <button
                        type="button"
                        className={rowAction}
                        onClick={(event) => {
                          event.stopPropagation();
                          openInMailCenter(message);
                        }}
                      >
                        回复
                      </button>
                      <button
                        type="button"
                        className={`${rowAction} hover:bg-rose-50 hover:text-rose-600`}
                        onClick={(event) => {
                          event.stopPropagation();
                          setPendingTrash(message);
                        }}
                        disabled={pending}
                      >
                        垃圾
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {/* 底栏：选中邮件的收发件人，对应原邮件分发页的底部信息区 */}
        <div className="border-t border-black/[0.05] bg-apple-canvas/60 px-4 py-3">
          {active ? (
            <div className="grid gap-2 lg:grid-cols-[1.1fr_1.4fr_1fr]">
              <div className="min-w-0">
                <p className="text-[10px] font-medium text-zinc-400">发件人</p>
                <p className="mt-0.5 truncate text-[12px] text-zinc-700">{active.fromAddr || "—"}</p>
              </div>
              <div className="min-w-0">
                <p className="text-[10px] font-medium text-zinc-400">收件人</p>
                <p className="mt-0.5 truncate text-[12px] text-zinc-700">
                  {active.toAddrs.length > 0 ? active.toAddrs.join("，") : active.accountEmail}
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-[10px] font-medium text-zinc-400">抄送人</p>
                <p className="mt-0.5 truncate text-[12px] text-zinc-700">
                  {active.ccAddrs.length > 0 ? active.ccAddrs.join("，") : "—"}
                </p>
              </div>
            </div>
          ) : (
            <p className="text-[11px] text-zinc-400">点击任意一封邮件，在底部查看发件人、收件人与抄送人。</p>
          )}
        </div>
      </div>

      {/* 分发弹窗 */}
      <Modal
        open={distributeOpen}
        title="分发邮件"
        description={`将选中的 ${selectedIds.length} 封邮件分派给一位成员`}
        pending={pending}
        onClose={() => {
          if (!pending) {
            setDistributeOpen(false);
          }
        }}
        footer={
          <>
            <button type="button" className={btnGhost} onClick={() => setDistributeOpen(false)} disabled={pending}>
              取消
            </button>
            <button
              type="button"
              className={btnBlue}
              onClick={submitDistribute}
              disabled={pending || !assignee}
            >
              {pending ? "分发中…" : "确认分发"}
            </button>
          </>
        }
      >
        <div className="grid gap-3">
          <label>
            <span className={fieldLabel}>分派给 *</span>
            <Select
              className="w-full"
              value={assignee}
              onValueChange={setAssignee}
              options={[{ value: "", label: "选择成员" }, ...memberOptions]}
            />
          </label>
          <p className={`${meta} leading-relaxed`}>
            分发只更新「分派人」标记，邮件仍在原邮箱收件箱，客户归属与归档不受影响。
          </p>
        </div>
      </Modal>

      {/* 分发规则弹窗（对应原系统「分发规则」） */}
      <Modal
        open={rulesOpen}
        title={activeAccount ? `分发规则 · ${activeAccount.email}` : "分发规则"}
        description="规则只影响新到邮件的自动分派，不会追溯修改已收邮件"
        pending={pending}
        onClose={() => {
          if (!pending) {
            setRulesOpen(false);
          }
        }}
        footer={
          <>
            <button type="button" className={btnGhost} onClick={() => setRulesOpen(false)} disabled={pending}>
              关闭
            </button>
            <button type="button" className={btnBlue} onClick={saveRule} disabled={pending}>
              {pending ? "保存中…" : "保存规则"}
            </button>
          </>
        }
      >
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            {MODE_OPTIONS.map((item) => (
              <label
                key={item.value}
                className={`flex cursor-pointer items-start gap-2 rounded-xl px-3 py-2 transition-colors ${
                  mode === item.value ? "bg-apple-canvas" : "hover:bg-apple-canvas"
                }`}
              >
                <input
                  type="radio"
                  name="distribution-mode"
                  className="mt-0.5 h-3.5 w-3.5 accent-apple-blue"
                  checked={mode === item.value}
                  onChange={() => setMode(item.value)}
                />
                <span className="min-w-0">
                  <span className="block text-[12px] font-medium text-zinc-800">{item.label}</span>
                  <span className="mt-0.5 block text-[11px] leading-relaxed text-zinc-500">
                    {item.desc}
                  </span>
                </span>
              </label>
            ))}
          </div>

          {mode === "assign" ? (
            <label>
              <span className={fieldLabel}>分派给 *</span>
              <Select
                className="w-full"
                value={modeAssignee}
                onValueChange={setModeAssignee}
                options={[{ value: "", label: "选择成员" }, ...memberOptions]}
              />
            </label>
          ) : null}

          {mode === "keyword" ? (
            <div>
              <div className="flex items-center justify-between gap-2">
                <p className={fieldLabel}>关键字规则（主题或正文包含即命中）</p>
                <span className="text-[10px] tabular-nums text-zinc-400">
                  {accountKeywords.length} 条
                </span>
              </div>

              {accountKeywords.length === 0 ? (
                <p className="mt-2 rounded-xl bg-apple-canvas px-3 py-4 text-center text-[11px] text-zinc-500">
                  还没有关键字规则，命中顺序为先建先用。
                </p>
              ) : (
                <ul className="mt-2 divide-y divide-black/[0.05] rounded-xl border border-black/[0.05]">
                  {accountKeywords.map((item) => (
                    <li key={item.id} className="flex items-center gap-2 px-3 py-2">
                      <span className="min-w-0 flex-1 truncate text-[12px] text-zinc-700">
                        {item.pattern}
                      </span>
                      <span className="shrink-0 text-[11px] text-zinc-500">{item.assigneeName}</span>
                      <label className="flex shrink-0 items-center gap-1 text-[10px] text-zinc-500">
                        <input
                          type="checkbox"
                          className="h-3.5 w-3.5 accent-apple-blue"
                          checked={item.enabled}
                          onChange={() => toggleKeyword(item)}
                          disabled={pending}
                        />
                        启用
                      </label>
                      <button
                        type="button"
                        className="shrink-0 rounded-lg p-1 text-zinc-400 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                        onClick={() => removeKeyword(item)}
                        disabled={pending}
                        aria-label={`删除关键字 ${item.pattern}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_10rem_auto]">
                <input
                  className={input}
                  value={newPattern}
                  onChange={(event) => setNewPattern(event.target.value)}
                  placeholder="关键字，如 Inquiry / PI / 报价"
                  maxLength={120}
                />
                <Select
                  className="w-full"
                  value={newKeywordAssignee}
                  onValueChange={setNewKeywordAssignee}
                  options={[{ value: "", label: "分派给" }, ...memberOptions]}
                />
                <button
                  type="button"
                  className={`${btnGhost} h-9`}
                  onClick={addKeyword}
                  disabled={pending || !newPattern.trim() || !newKeywordAssignee}
                >
                  添加
                </button>
              </div>
            </div>
          ) : null}

          {mode === "auto" ? (
            <div>
              <div className="flex items-center justify-between gap-2">
                <p className={fieldLabel}>轮流成员（按顺序依次分派）</p>
                <span className="text-[10px] tabular-nums text-zinc-400">
                  {accountRotation.length} 人
                </span>
              </div>

              {accountRotation.length === 0 ? (
                <p className="mt-2 rounded-xl bg-apple-canvas px-3 py-4 text-center text-[11px] leading-relaxed text-zinc-500">
                  还没有轮流成员；未配置时，未命中客户的来信默认分给邮箱负责人。
                </p>
              ) : (
                <ul className="mt-2 divide-y divide-black/[0.05] rounded-xl border border-black/[0.05]">
                  {accountRotation.map((item, index) => (
                    <li key={item.userId} className="flex items-center gap-1.5 px-3 py-2">
                      <span className="w-4 shrink-0 text-[10px] tabular-nums text-zinc-400">
                        {index + 1}
                      </span>
                      <span
                        className={`min-w-0 flex-1 truncate text-[12px] ${
                          item.paused ? "text-zinc-400 line-through" : "text-zinc-700"
                        }`}
                      >
                        {item.name}
                      </span>
                      <label className="flex shrink-0 items-center gap-1 text-[10px] text-zinc-500">
                        <input
                          type="checkbox"
                          className="h-3.5 w-3.5 accent-apple-blue"
                          checked={item.paused}
                          onChange={() => toggleRotation(item)}
                          disabled={pending}
                        />
                        暂停
                      </label>
                      <button
                        type="button"
                        className="shrink-0 rounded-lg p-1 text-zinc-400 transition-colors hover:bg-apple-canvas hover:text-zinc-700 disabled:pointer-events-none disabled:opacity-30"
                        onClick={() => moveRotation(item, "up")}
                        disabled={pending || index === 0}
                        aria-label={`上移 ${item.name}`}
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        className="shrink-0 rounded-lg p-1 text-zinc-400 transition-colors hover:bg-apple-canvas hover:text-zinc-700 disabled:pointer-events-none disabled:opacity-30"
                        onClick={() => moveRotation(item, "down")}
                        disabled={pending || index === accountRotation.length - 1}
                        aria-label={`下移 ${item.name}`}
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        className="shrink-0 rounded-lg p-1 text-zinc-400 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                        onClick={() => removeRotation(item)}
                        disabled={pending}
                        aria-label={`移除 ${item.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_auto]">
                <Select
                  className="w-full"
                  value={rotationUser}
                  onValueChange={setRotationUser}
                  options={[
                    { value: "", label: "添加轮流成员" },
                    ...availableRotationMembers.map((member) => ({
                      value: member.id,
                      label: `${member.name}（${member.departmentName}）`,
                    })),
                  ]}
                />
                <button
                  type="button"
                  className={`${btnGhost} h-9`}
                  onClick={addRotation}
                  disabled={pending || !rotationUser}
                >
                  添加
                </button>
              </div>

              <label className="mt-2 flex cursor-pointer items-start gap-2 rounded-xl px-3 py-2 transition-colors hover:bg-apple-canvas">
                <input
                  type="checkbox"
                  className="mt-0.5 h-3.5 w-3.5 accent-apple-blue"
                  checked={rotationSkip}
                  onChange={(event) => toggleSkip(event.target.checked)}
                  disabled={pending}
                />
                <span className="min-w-0">
                  <span className="block text-[12px] font-medium text-zinc-800">跳过分发</span>
                  <span className="mt-0.5 block text-[11px] leading-relaxed text-zinc-500">
                    开启后，未命中客户的来信不再自动分派，留在列表里手动处理。
                  </span>
                </span>
              </label>
            </div>
          ) : null}

          <p className={`${meta} flex items-start gap-1.5 leading-relaxed`}>
            <Users className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-400" />
            分发对象必须是本租户在职成员；离职成员的关键字规则会自动失效，需要重新指定。
          </p>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(pendingTrash)}
        title="移入垃圾箱"
        description={pendingTrash ? `「${pendingTrash.subject}」将从收件箱移入垃圾箱。` : undefined}
        confirmLabel="移入垃圾箱"
        danger
        pending={pending}
        onConfirm={moveToTrash}
        onCancel={() => {
          if (!pending) {
            setPendingTrash(null);
          }
        }}
      />
    </>
  );
}
