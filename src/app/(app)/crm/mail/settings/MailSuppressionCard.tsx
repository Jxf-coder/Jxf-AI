"use client";

import { useMemo, useState, useTransition } from "react";

import { useRouter } from "next/navigation";

import { Ban, Download, Search } from "lucide-react";

import { toast } from "@/components/ui/toast";
import { fieldLabel, input } from "@/components/knowledge/tokens";
import type { MailSuppressionEntry } from "@/lib/mail/types";

import { addMailSuppression, exportMailSuppressionsCsv, removeMailSuppression } from "./mail-actions";

const panel =
  "flex flex-col rounded-2xl border border-hairline bg-white p-4 shadow-card";
const searchInput =
  "h-9 w-full rounded-xl border-0 bg-apple-canvas pl-9 pr-3 text-[12px] text-zinc-900 outline-none transition-colors placeholder:text-zinc-400 focus:bg-white focus:ring-2 focus:ring-apple-blue/20";

const REASON_LABEL: Record<MailSuppressionEntry["reason"], string> = {
  hard_bounce: "硬退信",
  manual: "手动",
};

/**
 * 退信抑制：左侧名单（可搜索、点击查看），右侧手动新增。
 * 硬退信由收信同步自动写入；发信时命中名单会直接拦截。
 */
export function MailSuppressionCard({
  entries,
  canManage,
  canExport,
}: {
  entries: MailSuppressionEntry[];
  canManage: boolean;
  canExport: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");

  const selected = entries.find((entry) => entry.id === selectedId) ?? null;

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) {
      return entries;
    }
    return entries.filter(
      (entry) =>
        entry.email.toLowerCase().includes(keyword) ||
        entry.note.toLowerCase().includes(keyword) ||
        entry.sourceAccountEmail.toLowerCase().includes(keyword),
    );
  }, [entries, search]);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!email.trim()) {
      return;
    }
    startTransition(async () => {
      const result = await addMailSuppression({ email, note });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setEmail("");
        setNote("");
        setSelectedId("");
        router.refresh();
      }
    });
  }

  function remove(id: string) {
    startTransition(async () => {
      const result = await removeMailSuppression({ id });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        if (selectedId === id) {
          setSelectedId("");
        }
        router.refresh();
      }
    });
  }

  function exportCsv() {
    startTransition(async () => {
      const result = await exportMailSuppressionsCsv();
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      const blob = new Blob([result.csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = result.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast(result.message, "success");
    });
  }

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-12 lg:items-stretch">
      {/* 左：抑制名单 */}
      <div className={`${panel} lg:col-span-7`}>
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-[13px] font-semibold tracking-tight text-zinc-900">退信抑制列表</h2>
          <div className="flex shrink-0 items-center gap-2">
            <span className="text-[10px] tabular-nums text-zinc-400">{entries.length} 条</span>
            {canExport ? (
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-apple-canvas hover:text-zinc-800 disabled:opacity-40"
                onClick={exportCsv}
                disabled={pending}
              >
                <Download className="h-3 w-3" />
                导出 CSV
              </button>
            ) : null}
          </div>
        </div>
        <p className="mt-1 text-[12px] leading-relaxed text-zinc-500">
          硬退信的地址会自动加入这里；发信时命中名单会直接拦截，避免持续伤害发信信誉。
        </p>

        <div className="relative mt-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
          <input
            className={searchInput}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索邮箱、备注或来源邮箱"
            aria-label="搜索退信抑制名单"
            maxLength={60}
          />
        </div>

        {filtered.length === 0 ? (
          <p className="mt-3 flex min-h-[6rem] items-center justify-center rounded-xl bg-apple-canvas px-4 py-8 text-center text-[12px] leading-relaxed text-zinc-500">
            {entries.length === 0 ? "还没有抑制记录，硬退信会自动出现在这里。" : "没有匹配的抑制记录。"}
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
                  <span
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                      entry.reason === "hard_bounce"
                        ? "bg-rose-50 text-rose-500"
                        : "bg-apple-canvas text-zinc-500"
                    }`}
                  >
                    <Ban className="h-3.5 w-3.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <p className="truncate text-[12px] font-medium text-zinc-800">{entry.email}</p>
                      <span
                        className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                          entry.reason === "hard_bounce"
                            ? "bg-rose-50 text-rose-600"
                            : "bg-apple-canvas text-zinc-500"
                        }`}
                      >
                        {REASON_LABEL[entry.reason]}
                      </span>
                    </div>
                    {entry.note ? (
                      <p className="mt-0.5 truncate text-[10px] text-zinc-400">{entry.note}</p>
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

      {/* 右：新增/查看 */}
      <div className={`${panel} lg:col-span-5`}>
        {selected ? (
          <>
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="text-[13px] font-semibold tracking-tight text-zinc-900">抑制详情</h2>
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
              该地址在抑制期间不会被任何发件邮箱投递。
            </p>

            <dl className="mt-3 grid gap-2">
              <div className="rounded-xl bg-apple-canvas px-3 py-2">
                <dt className="text-[10px] font-medium text-zinc-400">邮箱</dt>
                <dd className="mt-0.5 break-all text-[13px] font-medium text-zinc-800">
                  {selected.email}
                </dd>
              </div>
              <div className="rounded-xl bg-apple-canvas px-3 py-2">
                <dt className="text-[10px] font-medium text-zinc-400">原因</dt>
                <dd className="mt-0.5 text-[12px] text-zinc-800">
                  {REASON_LABEL[selected.reason]}
                  {selected.sourceAccountEmail ? ` · 来自 ${selected.sourceAccountEmail}` : ""}
                </dd>
              </div>
              <div className="rounded-xl bg-apple-canvas px-3 py-2">
                <dt className="text-[10px] font-medium text-zinc-400">备注</dt>
                <dd className="mt-0.5 break-words text-[12px] text-zinc-800">{selected.note || "—"}</dd>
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
                  解除抑制
                </button>
              </div>
            ) : (
              <p className="mt-3 text-[11px] text-zinc-500">
                只有具备退信与黑名单管理权限的成员可以解除抑制。
              </p>
            )}
          </>
        ) : (
          <>
            <h2 className="text-[13px] font-semibold tracking-tight text-zinc-900">新增抑制</h2>
            <p className="mt-1 text-[12px] leading-relaxed text-zinc-500">
              用于手动屏蔽已确认不可用的地址；硬退信会自动加入，无需手工维护。
            </p>

            {canManage ? (
              <form onSubmit={submit} className="mt-3 grid gap-3">
                <label>
                  <span className={fieldLabel}>邮箱 *</span>
                  <input
                    className={input}
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="invalid@example.com"
                    maxLength={320}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>备注</span>
                  <input
                    className={input}
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                    placeholder="例如：对方公司已注销"
                    maxLength={200}
                  />
                </label>
                <div className="mt-1 flex justify-end">
                  <button
                    type="submit"
                    className="inline-flex h-9 items-center justify-center rounded-xl bg-apple-blue px-4 text-[12px] font-medium text-white transition-colors hover:bg-apple-blue-hover disabled:cursor-not-allowed disabled:opacity-40"
                    disabled={pending || !email.trim()}
                  >
                    {pending ? "添加中…" : "加入抑制名单"}
                  </button>
                </div>
              </form>
            ) : (
              <p className="mt-3 rounded-xl bg-apple-canvas px-3 py-6 text-center text-[12px] leading-relaxed text-zinc-500">
                只有具备退信与黑名单管理权限的成员可以维护抑制名单。
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
