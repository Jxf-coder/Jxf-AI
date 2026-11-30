"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import {
  badge,
  btnGhost,
  cardSurface,
  headerRow,
  pageSubtitle,
  pageTitle,
  pageWrap,
} from "@/components/knowledge/tokens";

import { refreshReminderBoard } from "./actions";
import type { ReminderBoard } from "./types";

const POLL_MS = 30_000;
const SLOW_POLL_MS = 60_000;

const TH =
  "whitespace-nowrap px-3 py-2.5 text-left text-[10.5px] font-semibold uppercase tracking-[0.08em] text-zinc-400";
const TD = "truncate px-3 py-2.5 text-[12px] text-zinc-700 tabular-nums";

const SEVERITY_LABEL: Record<string, string> = { critical: "红线", high: "重要", normal: "普通" };
const SEVERITY_TONE: Record<string, "error" | "warn" | "muted"> = {
  critical: "error",
  high: "warn",
  normal: "muted",
};

function formatClock(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}

function SummaryCard({
  label,
  value,
  tone,
  hint,
}: {
  label: string;
  value: number;
  tone: "muted" | "warn" | "error" | "blue";
  hint?: string;
}) {
  return (
    <section className={`${cardSurface} px-4 py-3.5`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] text-zinc-500">{label}</span>
        <span className={badge(tone)}>{hint ?? "实时"}</span>
      </div>
      <p className="mt-1.5 text-[26px] font-semibold leading-none tabular-nums text-zinc-900">{value}</p>
    </section>
  );
}

export function ReminderBoardClient({ initial }: { initial: ReminderBoard }) {
  const [board, setBoard] = useState<ReminderBoard>(initial);
  const [refreshing, setRefreshing] = useState(false);
  const [failures, setFailures] = useState(0);
  const inFlight = useRef(false);
  const failuresRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;

    function schedule(delay: number) {
      if (cancelled) return;
      timer = window.setTimeout(() => {
        void run();
      }, delay);
    }

    async function run() {
      if (cancelled) return;
      if (document.visibilityState !== "visible" || inFlight.current) {
        schedule(POLL_MS);
        return;
      }
      inFlight.current = true;
      setRefreshing(true);
      try {
        const result = await refreshReminderBoard();
        if (cancelled) return;
        if (result.ok) {
          setBoard(result.board);
          failuresRef.current = 0;
          setFailures(0);
        } else {
          failuresRef.current += 1;
          setFailures(failuresRef.current);
        }
      } catch {
        if (!cancelled) {
          failuresRef.current += 1;
          setFailures(failuresRef.current);
        }
      } finally {
        inFlight.current = false;
        if (!cancelled) {
          setRefreshing(false);
          schedule(failuresRef.current >= 2 ? SLOW_POLL_MS : POLL_MS);
        }
      }
    }

    function onVisibilityChange() {
      if (document.visibilityState === "visible") {
        if (timer !== null) {
          window.clearTimeout(timer);
          timer = null;
        }
        void run();
      } else if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    }

    document.addEventListener("visibilitychange", onVisibilityChange);
    schedule(POLL_MS);
    return () => {
      cancelled = true;
      if (timer !== null) {
        window.clearTimeout(timer);
      }
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  const trendMax = Math.max(1, ...board.trend.map((point) => Math.max(point.created, point.closed)));

  return (
    <section className={pageWrap}>
      <div className={headerRow}>
        <div>
          <h1 className={pageTitle}>团队看板</h1>
          <p className={pageSubtitle}>
            按升级层级、停留时长与严重度加权排序；每 30 秒自动刷新，页面隐藏时暂停，刷新失败两次后降到 60 秒。
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <span className={badge("muted")}>更新于 {formatClock(board.generatedAt)}</span>
          {refreshing ? <span className={badge("blue")}>刷新中…</span> : null}
          <Link href="/crm/reminders" className={btnGhost}>
            提醒中心
          </Link>
        </div>
      </div>

      {failures >= 2 ? (
        <p className="mt-2 text-[11px] text-amber-600">
          刷新失败 {failures} 次，已降频到 60 秒重试；期间展示的是最近一次成功的数据。
        </p>
      ) : null}

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <SummaryCard label="未处理" value={board.counts.open} tone="warn" />
        <SummaryCard label="红线" value={board.counts.critical} tone="error" />
        <SummaryCard label="升级中" value={board.counts.escalated} tone="blue" />
        <SummaryCard label="已逾期" value={board.counts.overdue} tone="muted" />
      </div>

      <div className="mt-4 grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
        <section className={`overflow-hidden ${cardSurface}`}>
          <div className="border-b border-black/[0.04] px-4 py-3">
            <h2 className="text-[13px] font-semibold text-zinc-900">加权置顶</h2>
            <p className="mt-0.5 text-[11px] text-zinc-400">升级层级 × 100 + 停留天数 × 10 + 严重度；同分按到期与创建时间。</p>
          </div>
          {board.rows.length === 0 ? (
            <p className="px-4 py-10 text-center text-[12px] text-zinc-400">当前没有未处理提醒。</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] table-fixed border-collapse">
                <thead>
                  <tr className="border-b border-black/[0.04] bg-apple-canvas/60">
                    <th className={`${TH} w-[64px]`}>加权分</th>
                    <th className={TH}>提醒内容</th>
                    <th className={`${TH} w-[110px]`}>负责人</th>
                    <th className={`${TH} w-[92px]`}>升级</th>
                    <th className={`${TH} w-[86px]`}>停留</th>
                    <th className={`${TH} w-[118px]`}>到期</th>
                    <th className={`${TH} w-[76px]`}>级别</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.04]">
                  {board.rows.map((row) => (
                    <tr key={row.id} className="hover:bg-apple-canvas/50">
                      <td className={TD}>
                        <span className="font-semibold text-zinc-900">{row.score}</span>
                      </td>
                      <td className={TD}>
                        <Link href={row.href} className="block min-w-0">
                          <span className="block truncate font-medium text-zinc-900">{row.summary}</span>
                          <span className="mt-0.5 block truncate text-[11px] text-zinc-400">{row.ruleLabel}</span>
                        </Link>
                      </td>
                      <td className={TD}>{row.assigneeName}</td>
                      <td className={TD}>{row.escalationLevel > 0 ? `第 ${row.escalationLevel} 级` : "—"}</td>
                      <td className={TD}>{row.daysOpen} 天</td>
                      <td className={TD}>{row.dueAt || "—"}</td>
                      <td className={TD}>
                        <span className={badge(SEVERITY_TONE[row.severity] ?? "muted")}>
                          {SEVERITY_LABEL[row.severity] ?? row.severity}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <aside className="space-y-4">
          <section className={`${cardSurface} p-4`}>
            <h2 className="text-[13px] font-semibold text-zinc-900">按人员分布</h2>
            {board.people.length === 0 ? (
              <p className="mt-3 text-[12px] text-zinc-400">暂无未处理提醒。</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {board.people.map((person) => (
                  <li key={person.name} className="flex items-center justify-between gap-2 text-[12px]">
                    <span className="min-w-0 truncate text-zinc-700">{person.name}</span>
                    <span className="shrink-0 tabular-nums text-zinc-500">
                      {person.open} 条 · 最久 {person.maxDays} 天
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className={`${cardSurface} p-4`}>
            <h2 className="text-[13px] font-semibold text-zinc-900">近 7 天</h2>
            <p className="mt-0.5 text-[11px] text-zinc-400">新增 / 完成</p>
            <ul className="mt-3 space-y-2">
              {board.trend.map((point) => (
                <li key={point.day} className="text-[11px] text-zinc-500">
                  <div className="flex items-center justify-between gap-2">
                    <span className="tabular-nums text-zinc-600">{point.day}</span>
                    <span className="tabular-nums">
                      +{point.created} / −{point.closed}
                    </span>
                  </div>
                  <div className="mt-1 flex h-1.5 overflow-hidden rounded-full bg-black/[0.04]">
                    <span
                      className="h-full bg-apple-blue"
                      style={{ width: `${Math.round((point.created / trendMax) * 100)}%` }}
                    />
                    <span
                      className="h-full bg-emerald-400"
                      style={{ width: `${Math.round((point.closed / trendMax) * 100)}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </aside>
      </div>
    </section>
  );
}
