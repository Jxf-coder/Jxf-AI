"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Modal } from "@/components/ui/modal";
import { Pagination } from "@/components/ui/pagination";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { EmptyState } from "@/components/knowledge/EmptyState";
import {
  badge,
  btnBlue,
  btnGhost,
  cardSurface,
  fieldLabel,
  headerRow,
  meta,
  pageSubtitle,
  pageTitle,
  pageWrap,
  type Tone,
} from "@/components/knowledge/tokens";
import { tableStickyTd, tableStickyTh } from "@/components/knowledge/tokens";

import { ackReminder, doneReminder, snoozeReminder, stopEscalation, urgeReminder } from "./actions";
import { requestBellRefresh } from "@/lib/shell/bell-events";
import {
  RULE_OPTIONS,
  SEVERITY_META,
  STATUS_META,
  STATUS_OPTIONS,
  type ReminderRow,
} from "./meta";

const SNOOZE_OPTIONS = [
  { hours: 1, label: "1 小时后" },
  { hours: 4, label: "4 小时后" },
  { hours: 24, label: "1 天后" },
  { hours: 72, label: "3 天后" },
];

const TH =
  "whitespace-nowrap px-3 py-2.5 text-left text-[10.5px] font-semibold uppercase tracking-[0.08em] text-zinc-400";
const TH_STICKY = `${TH} ${tableStickyTh} text-right`;
const TD = "truncate px-3 py-2.5 text-[12px] text-zinc-700 tabular-nums";
const TD_STICKY =
  `${tableStickyTd} px-2 py-2`;

export function RemindersClient({
  rows,
  filters,
  canManage,
  canUrge,
  canStopEscalation,
  canViewBoard,
  total,
  openCount,
  criticalCount,
  escalatedCount,
  page,
  pageCount,
}: {
  rows: ReminderRow[];
  filters: { status: string; rule: string };
  canManage: boolean;
  canUrge: boolean;
  canStopEscalation: boolean;
  canViewBoard: boolean;
  total: number;
  openCount: number;
  criticalCount: number;
  escalatedCount: number;
  page: number;
  pageCount: number;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [snoozeTarget, setSnoozeTarget] = useState<ReminderRow | null>(null);
  const [hours, setHours] = useState(4);

  /** 保留筛选条件的分页链接 */
  function pageHref(nextPage: number): string {
    const params = new URLSearchParams();
    if (filters.status && filters.status !== "open") params.set("status", filters.status);
    if (filters.rule) params.set("rule", filters.rule);
    if (nextPage > 1) params.set("page", String(nextPage));
    const query = params.toString();
    return query ? `/crm/reminders?${query}` : "/crm/reminders";
  }

  function run(action: () => Promise<{ ok: boolean; message: string }>) {
    startTransition(async () => {
      const result = await action();
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setSnoozeTarget(null);
        router.refresh();
        // 铃铛在共享 layout 中，revalidate 当前页不会重渲染它；通知客户端立即刷新角标
        requestBellRefresh();
      }
    });
  }

  return (
    <section className={pageWrap}>
      <div className={headerRow}>
        <div>
          <h1 className={pageTitle}>提醒中心</h1>
          <p className={pageSubtitle}>
            入站邮件未回复、应收到期与计划跟进到期会在这里形成提醒；处理后自动收口，不需要逐条手工关闭。
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <span className={badge("muted")}>
            共 <span className="ml-1 tabular-nums">{total}</span> 条
          </span>
          <span className={badge("warn")}>
            未处理 <span className="ml-1 tabular-nums">{openCount}</span>
          </span>
          {criticalCount > 0 ? (
            <span className={badge("error")}>
              红线 <span className="ml-1 tabular-nums">{criticalCount}</span>
            </span>
          ) : null}
          {escalatedCount > 0 ? (
            <span className={badge("warn")}>
              升级中 <span className="ml-1 tabular-nums">{escalatedCount}</span>
            </span>
          ) : null}
          {canViewBoard ? (
            <Link href="/crm/reminders/board" className={btnGhost}>
              团队看板
            </Link>
          ) : null}
          {canManage ? (
            <Link href="/crm/settings?tab=reminder" className={btnGhost}>
              提醒规则
            </Link>
          ) : null}
        </div>
      </div>

      <form
        method="get"
        className="mt-4 flex flex-wrap items-end gap-2.5 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5"
      >
        <label className="w-[150px]">
          <span className={fieldLabel}>状态</span>
          <Select
            field
            className="w-full"
            name="status"
            defaultValue={filters.status}
            options={STATUS_OPTIONS.map((item) => ({ value: item.key, label: item.label }))}
          />
        </label>
        <label className="w-[190px]">
          <span className={fieldLabel}>提醒类型</span>
          <Select
            field
            className="w-full"
            name="rule"
            defaultValue={filters.rule}
            options={[
              { value: "", label: "全部类型" },
              ...RULE_OPTIONS.map((item) => ({ value: item.key, label: item.label })),
            ]}
          />
        </label>
        <div className="ml-auto flex items-center gap-2">
          <a href="/crm/reminders" className={btnGhost}>
            重置
          </a>
          <button type="submit" className={btnBlue}>
            查询
          </button>
        </div>
      </form>

      <section className={`mt-3 overflow-hidden ${cardSurface}`}>
        <div className="overflow-x-auto">
            <table className="w-full min-w-[1080px] table-fixed border-collapse">
              <thead>
                <tr className="border-b border-black/[0.05] bg-apple-canvas/60">
                  <th className={`${TH} w-[90px]`}>级别</th>
                  <th className={`${TH} w-[130px]`}>提醒类型</th>
                  <th className={TH}>内容</th>
                  <th className={`${TH} w-[100px]`}>负责人</th>
                  <th className={`${TH} w-[130px]`}>到期时间</th>
                  <th className={`${TH} w-[90px]`}>状态</th>
                  <th className={`${TH_STICKY} w-[280px]`}>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-3 py-10">
                      <EmptyState>当前没有符合条件的提醒。</EmptyState>
                    </td>
                  </tr>
                ) : null}
                {rows.map((row) => {
                  const severity = SEVERITY_META[row.severity] ?? {
                    label: row.severity,
                    tone: "muted" as Tone,
                  };
                  const status = STATUS_META[row.status] ?? {
                    label: row.status,
                    tone: "muted" as Tone,
                  };
                  const actionable = row.status !== "done";
                  return (
                    <tr
                      key={row.id}
                      className="group border-b border-black/[0.04] transition-colors last:border-0 hover:bg-apple-hover-tint"
                    >
                      <td className={TD}>
                        <span className={badge(severity.tone)}>{severity.label}</span>
                        {row.escalationStopped ? (
                          <div className="mt-1">
                            <span className={badge("muted")}>升级已终止</span>
                          </div>
                        ) : row.escalationLevel > 0 ? (
                          <div className="mt-1">
                            <span className={badge("warn")}>已升级 {row.escalationLevel} 级</span>
                          </div>
                        ) : null}
                      </td>
                      <td className={TD}>{row.ruleLabel}</td>
                      <td className={`${TD} font-medium text-zinc-900`} title={row.summary}>
                        <Link className="hover:underline" href={row.href}>
                          {row.summary}
                        </Link>
                      </td>
                      <td className={TD}>{row.assigneeName || "—"}</td>
                      <td className={TD}>{row.dueAt || "—"}</td>
                      <td className={TD}>
                        <span className={badge(status.tone)}>{status.label}</span>
                      </td>
                      <td className={`${TD_STICKY} text-right`}>
                        {actionable ? (
                          <div className="flex justify-end gap-1">
                            <button
                              type="button"
                              className="rounded-lg px-2 py-1 text-[11px] font-medium text-apple-blue transition-colors hover:bg-apple-blue-soft disabled:opacity-40"
                              disabled={pending || row.status === "acked"}
                              onClick={() => run(() => ackReminder(row.id))}
                            >
                              确认
                            </button>
                            <button
                              type="button"
                              className="rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-600 transition-colors hover:bg-apple-canvas hover:text-zinc-900 disabled:opacity-40"
                              disabled={pending}
                              onClick={() => {
                                setHours(4);
                                setSnoozeTarget(row);
                              }}
                            >
                              稍后
                            </button>
                            {canUrge ? (
                              <button
                                type="button"
                                className="rounded-lg px-2 py-1 text-[11px] font-medium text-amber-600 transition-colors hover:bg-amber-50 disabled:opacity-40"
                                disabled={pending}
                                onClick={() => run(() => urgeReminder(row.id))}
                              >
                                督办
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="rounded-lg px-2 py-1 text-[11px] font-medium text-emerald-600 transition-colors hover:bg-emerald-50 disabled:opacity-40"
                              disabled={pending}
                              onClick={() => run(() => doneReminder(row.id))}
                            >
                              完成
                            </button>
                            {canStopEscalation &&
                            row.escalationLevel > 0 &&
                            !row.escalationStopped ? (
                              <button
                                type="button"
                                className="rounded-lg px-2 py-1 text-[11px] font-medium text-rose-600 transition-colors hover:bg-rose-50 disabled:opacity-40"
                                disabled={pending}
                                onClick={() => run(() => stopEscalation(row.id))}
                              >
                                终止升级
                              </button>
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-[11px] text-zinc-300">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
        </div>
        <Pagination
          page={page}
          pageCount={pageCount}
          summary={`共 ${total} 条`}
          className="border-t border-black/[0.04] px-3 py-2.5"
          prevHref={pageHref(page - 1)}
          nextHref={pageHref(page + 1)}
        />
      </section>

      <Modal
        open={snoozeTarget !== null}
        title={`稍后提醒 · ${snoozeTarget?.ruleLabel ?? ""}`}
        description="到点后重新出现在未处理列表"
        wide={false}
        pending={pending}
        onClose={() => {
          if (!pending) setSnoozeTarget(null);
        }}
        footer={
          <>
            <button type="button" className={btnGhost} onClick={() => setSnoozeTarget(null)} disabled={pending}>
              取消
            </button>
            <button
              type="button"
              className={btnBlue}
              disabled={pending}
              onClick={() => {
                if (snoozeTarget) {
                  run(() => snoozeReminder(snoozeTarget.id, hours));
                }
              }}
            >
              {pending ? "保存中…" : "确定"}
            </button>
          </>
        }
      >
        <div className="grid gap-2">
          {SNOOZE_OPTIONS.map((item) => (
            <label
              key={item.hours}
              className="flex cursor-pointer items-center gap-2.5 rounded-xl bg-apple-canvas px-3.5 py-2.5 text-[12.5px] text-zinc-800"
            >
              <input
                type="radio"
                name="snooze-hours"
                checked={hours === item.hours}
                onChange={() => setHours(item.hours)}
              />
              {item.label}
            </label>
          ))}
        </div>
      </Modal>
    </section>
  );
}
