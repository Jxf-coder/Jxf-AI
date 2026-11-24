"use client";

import { useMemo, useState, useTransition } from "react";

import { useRouter } from "next/navigation";

import { ShieldAlert, Search } from "lucide-react";

import { toast } from "@/components/ui/toast";
import { fieldLabel, input } from "@/components/knowledge/tokens";
import type { MailBlocklistEntry } from "@/lib/mail/types";

import { addMailBlocklist, removeMailBlocklist } from "../actions";

const panel =
  "flex flex-col rounded-2xl border border-hairline bg-white p-4 shadow-card";
const searchInput =
  "h-9 w-full rounded-xl border-0 bg-apple-canvas pl-9 pr-3 text-[12px] text-zinc-900 outline-none transition-colors placeholder:text-zinc-400 focus:bg-white focus:ring-2 focus:ring-apple-blue/20";

/**
 * 收件黑名单：左侧已加入的邮箱/域名（可搜索、点击查看），右侧新增规则。
 * 命中规则的发件人在收信同步时直接进垃圾箱。
 */
export function MailBlocklistCard({
  entries,
  canManage,
}: {
  entries: MailBlocklistEntry[];
  canManage: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [pattern, setPattern] = useState("");
  const [note, setNote] = useState("");

  const selected = entries.find((entry) => entry.id === selectedId) ?? null;

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) {
      return entries;
    }
    return entries.filter(
      (entry) =>
        entry.pattern.toLowerCase().includes(keyword) ||
        entry.note.toLowerCase().includes(keyword),
    );
  }, [entries, search]);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pattern.trim()) {
      return;
    }
    startTransition(async () => {
      const result = await addMailBlocklist({ pattern, note });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setPattern("");
        setNote("");
        setSelectedId("");
        router.refresh();
      }
    });
  }

  function remove(id: string) {
    startTransition(async () => {
      const result = await removeMailBlocklist({ id });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        if (selectedId === id) {
          setSelectedId("");
        }
        router.refresh();
      }
    });
  }

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-12 lg:items-stretch">
      {/* 左：黑名单列表 */}
      <div className={`${panel} lg:col-span-7`}>
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-[13px] font-semibold tracking-tight text-zinc-900">黑名单列表</h2>
          <span className="shrink-0 text-[10px] tabular-nums text-zinc-400">
            {entries.length} 条
          </span>
        </div>
        <p className="mt-1 text-[12px] leading-relaxed text-zinc-500">
          命中的发件人在收信时直接进入垃圾箱，支持邮箱或整个域名。
        </p>

        <div className="relative mt-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
          <input
            className={searchInput}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索邮箱、域名或备注"
            aria-label="搜索黑名单"
            maxLength={60}
          />
        </div>

        {filtered.length === 0 ? (
          <p className="mt-3 flex min-h-[6rem] items-center justify-center rounded-xl bg-apple-canvas px-4 py-8 text-center text-[12px] leading-relaxed text-zinc-500">
            {entries.length === 0 ? "黑名单为空，在右侧添加。" : "没有匹配的黑名单。"}
          </p>
        ) : (
          <ul className="mt-2 max-h-[420px] overflow-y-auto pr-1">
            {filtered.map((entry) => (
              <li key={entry.id}>
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedId(entry.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      setSelectedId(entry.id);
                    }
                  }}
                  className={`flex cursor-pointer items-center gap-2.5 rounded-xl px-2 py-2.5 transition-colors hover:bg-apple-hover-tint ${
                    selectedId === entry.id ? "bg-apple-blue-soft/50" : ""
                  }`}
                >
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-rose-50 text-rose-500">
                    <ShieldAlert className="h-3.5 w-3.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[12px] font-medium text-zinc-800">{entry.pattern}</p>
                    {entry.note ? (
                      <p className="mt-0.5 inline-block max-w-full truncate rounded-md bg-apple-canvas px-1.5 py-0.5 text-[10px] text-zinc-500">
                        {entry.note}
                      </p>
                    ) : null}
                  </div>
                  <span className="shrink-0 text-[10px] tabular-nums text-zinc-400">
                    {new Date(entry.createdAt).toLocaleDateString("zh-CN")}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* 右：新增/查看规则 */}
      <div className={`${panel} lg:col-span-5`}>
        {selected ? (
          <>
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="text-[13px] font-semibold tracking-tight text-zinc-900">黑名单详情</h2>
              <button
                type="button"
                className="text-[11px] font-medium text-zinc-500 hover:text-zinc-800"
                onClick={() => setSelectedId("")}
                disabled={pending}
              >
                返回新增
              </button>
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-zinc-500">
              该规则命中的发件人来信会直接进入垃圾箱。
            </p>

            <dl className="mt-3 grid gap-2">
              <div className="rounded-xl bg-apple-canvas px-3 py-2">
                <dt className="text-[10px] font-medium text-zinc-400">邮箱 / 域名</dt>
                <dd className="mt-0.5 break-all text-[13px] font-medium text-zinc-800">
                  {selected.pattern}
                </dd>
              </div>
              <div className="rounded-xl bg-apple-canvas px-3 py-2">
                <dt className="text-[10px] font-medium text-zinc-400">备注</dt>
                <dd className="mt-0.5 break-words text-[12px] text-zinc-800">
                  {selected.note || "—"}
                </dd>
              </div>
              <div className="rounded-xl bg-apple-canvas px-3 py-2">
                <dt className="text-[10px] font-medium text-zinc-400">加入时间</dt>
                <dd className="mt-0.5 text-[12px] tabular-nums text-zinc-800">
                  {new Date(selected.createdAt).toLocaleString("zh-CN", {
                    year: "numeric",
                    month: "2-digit",
                    day: "2-digit",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </dd>
              </div>
            </dl>

            {canManage ? (
              <div className="mt-3 flex justify-end">
                <button
                  type="button"
                  className="shrink-0 whitespace-nowrap rounded-xl bg-rose-50 px-3 py-1.5 text-[12px] font-medium text-rose-600 transition-colors hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-40"
                  onClick={() => remove(selected.id)}
                  disabled={pending}
                >
                  移除该规则
                </button>
              </div>
            ) : (
              <p className="mt-3 text-[11px] text-zinc-500">只有具备邮箱配置管理权限的成员可以移除规则。</p>
            )}
          </>
        ) : (
          <>
            <h2 className="text-[13px] font-semibold tracking-tight text-zinc-900">新增黑名单</h2>
            <p className="mt-1 text-[12px] leading-relaxed text-zinc-500">
              填完整邮箱精准拦截，填域名则拦截该域名下所有来信。
            </p>

            {canManage ? (
              <form onSubmit={submit} className="mt-3 grid gap-3">
                <label>
                  <span className={fieldLabel}>邮箱或域名 *</span>
                  <input
                    className={input}
                    value={pattern}
                    onChange={(event) => setPattern(event.target.value)}
                    placeholder="spam@example.com 或 example.com"
                    maxLength={320}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>备注</span>
                  <input
                    className={input}
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                    placeholder="例如：展会名单里的无效域名"
                    maxLength={200}
                  />
                </label>
                <div className="mt-1 flex justify-end">
                  <button
                    type="submit"
                    className="inline-flex h-9 items-center justify-center rounded-xl bg-apple-blue px-4 text-[12px] font-medium text-white transition-colors hover:bg-apple-blue-hover disabled:cursor-not-allowed disabled:opacity-40"
                    disabled={pending || !pattern.trim()}
                  >
                    {pending ? "添加中…" : "添加到黑名单"}
                  </button>
                </div>
              </form>
            ) : (
              <p className="mt-3 rounded-xl bg-apple-canvas px-3 py-6 text-center text-[12px] leading-relaxed text-zinc-500">
                只有具备退信与黑名单管理权限的成员可以维护黑名单。
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
