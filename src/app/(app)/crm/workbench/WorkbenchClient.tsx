"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

import { usePermission } from "@/components/permissions/usePermission";
import { SettingsIcon } from "@/components/ui/icons";
import { Modal } from "@/components/ui/modal";
import { toast } from "@/components/ui/toast";
import {
  badge,
  btnBlue,
  btnGhost,
  cardDesc,
  cardSurface,
  headerRow,
  pageSubtitle,
  pageTitle,
  pageWrap,
} from "@/components/knowledge/tokens";
import { EmptyState } from "@/components/knowledge/EmptyState";

import { saveWorkbenchPrefs } from "./prefs-actions";
import { WorkbenchTrend } from "./WorkbenchTrend";
import {
  WORKBENCH_WIDGETS,
  type WorkbenchFollowUp,
  type WorkbenchGradeBucket,
  type WorkbenchMyAccounts,
  type WorkbenchRedline,
  type WorkbenchTeam,
  type WorkbenchTodo,
  type WorkbenchTrendPoint,
} from "./widgets";

const QUICK_LINKS = [
  { label: "新增客户", href: "/crm/archives?new=1", permission: "crm:write" },
  { label: "客户档案管理", href: "/crm/archives", permission: "crm:read" },
  { label: "产品档案管理", href: "/crm/products", permission: "trade:product_read" },
  { label: "新建报价单", href: "/crm/quotes", permission: "trade:quote_read" },
  { label: "新建合同", href: "/crm/contracts", permission: "trade:contract_read" },
  { label: "寄样登记", href: "/crm/samples", permission: "trade:sample_read" },
  { label: "邮件管理", href: "/crm/mail", permission: "mail:account_read" },
  { label: "应收款查询", href: "/crm/contracts/receivables", permission: "trade:receivable_read" },
  { label: "客户统计", href: "/crm/stats/customers", permission: "crm:read" },
  { label: "我的审批", href: "/me/approvals" },
] as const;

const quickLinkClass =
  "rounded-xl bg-apple-canvas px-3 py-2.5 text-[12.5px] font-medium text-zinc-700 transition-colors hover:bg-apple-hover-tint hover:text-zinc-900";

const panel = `${cardSurface} p-4 sm:p-5`;

function Stat({ label, value, href }: { label: string; value: number | string; href?: string }) {
  const body = (
    <div className="rounded-xl bg-apple-canvas px-3 py-2.5">
      <p className="truncate text-[11px] text-zinc-500">{label}</p>
      <p className="mt-1 truncate text-[17px] font-semibold tabular-nums tracking-tight text-zinc-900">
        {value}
      </p>
    </div>
  );
  return href ? (
    <Link href={href} className="block transition-opacity hover:opacity-80">
      {body}
    </Link>
  ) : (
    body
  );
}

/** 轻量环形占比：纯 SVG，无图表库 */
function Ring({ value, total }: { value: number; total: number }) {
  const ratio = total > 0 ? Math.min(1, value / total) : 0;
  const radius = 46;
  const circumference = 2 * Math.PI * radius;
  return (
    <div className="flex items-center gap-4">
      <div className="relative h-[112px] w-[112px] shrink-0">
        <svg viewBox="0 0 112 112" className="h-full w-full -rotate-90">
          <circle cx="56" cy="56" r={radius} fill="none" stroke="#f1f2f4" strokeWidth="10" />
          <circle
            cx="56"
            cy="56"
            r={radius}
            fill="none"
            stroke="#0071e3"
            strokeWidth="10"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={circumference * (1 - ratio)}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-[18px] font-semibold tabular-nums tracking-tight text-zinc-900">
            {total > 0 ? `${Math.round(ratio * 100)}%` : "—"}
          </span>
          <span className="mt-0.5 text-[10px] text-zinc-400">重点占比</span>
        </div>
      </div>
      <div className="min-w-0">
        <p className="text-[11px] text-zinc-500">重点客户</p>
        <p className="mt-1 text-[20px] font-semibold tabular-nums tracking-tight text-zinc-900">
          {value}
        </p>
        <p className="mt-0.5 text-[11px] tabular-nums text-zinc-400">私海 {total}</p>
      </div>
    </div>
  );
}

/** 胶囊轨道 + 单强调色填充，用于占比与分布 */
function Bar({ value, max }: { value: number; max: number }) {
  const width = max > 0 ? Math.min(100, Math.max(value > 0 ? 3 : 0, Math.round((value / max) * 100))) : 0;
  return (
    <span className="block h-1.5 w-full overflow-hidden rounded-full bg-apple-canvas">
      <span className="block h-full rounded-full bg-apple-blue" style={{ width: `${width}%` }} />
    </span>
  );
}

function GradeBars({ buckets }: { buckets: WorkbenchGradeBucket[] }) {
  const total = buckets.reduce((sum, item) => sum + item.total, 0);
  const max = buckets.reduce((value, item) => Math.max(value, item.total), 0);
  if (buckets.length === 0) {
    return <p className="mt-2 text-[11px] text-zinc-400">暂无客户等级数据。</p>;
  }
  return (
    <ul className="mt-2 space-y-2.5">
      {buckets.map((item) => (
        <li key={item.label}>
          <div className="flex items-baseline justify-between gap-2 text-[11px]">
            <span className="truncate text-zinc-600">{item.label}</span>
            <span className="shrink-0 tabular-nums text-zinc-500">
              {item.total} · {total > 0 ? `${Math.round((item.total / total) * 100)}%` : "—"}
            </span>
          </div>
          <div className="mt-1">
            <Bar value={item.total} max={max} />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function WorkbenchClient({
  widgets,
  myAccounts,
  todo,
  redline,
  followUps,
  team,
  trendDaily,
  gradeBuckets,
  todayKey,
}: {
  widgets: string[];
  myAccounts: WorkbenchMyAccounts | null;
  todo: WorkbenchTodo;
  redline: WorkbenchRedline | null;
  followUps: WorkbenchFollowUp[];
  team: WorkbenchTeam | null;
  trendDaily: WorkbenchTrendPoint[];
  gradeBuckets: WorkbenchGradeBucket[];
  todayKey: string;
}) {
  const router = useRouter();
  const { can } = usePermission();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draft, setDraft] = useState<string[]>(widgets);
  const [busy, setBusy] = useState(false);

  const visible = new Set(widgets);
  const quickLinks = QUICK_LINKS.filter((link) => !("permission" in link) || can(link.permission));
  const showQuick = visible.has("quick");
  const showRedline = visible.has("redline") && redline !== null;
  const canTrend = can("trade:contract_read");

  const todoItems = [
    { key: "contractApprovals", label: "待审批合同", href: "/crm/contracts/approvals" },
    { key: "claimRequests", label: "客户领用申请", href: "/me/approvals" },
    { key: "reminders", label: "提醒中心", href: "/crm/reminders" },
    { key: "overdueReceivables", label: "逾期应收", href: "/crm/contracts/receivables" },
    { key: "unrepliedMails", label: "超 24h 未回复邮件", href: "/crm/mail" },
  ].filter((item) => todo[item.key as keyof WorkbenchTodo] !== null);

  const maxTodo = Math.max(
    1,
    ...todoItems.map((item) => Number(todo[item.key as keyof WorkbenchTodo] ?? 0)),
  );

  const channelCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of followUps) {
      map.set(item.channel, (map.get(item.channel) ?? 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [followUps]);

  const showMyAccounts = visible.has("myAccounts");
  const showTeam = visible.has("team");
  const showTodo = visible.has("todo");
  const showFollowUps = visible.has("followUps");

  function spanFor(left: boolean, right: boolean): string {
    if (left && right) {
      return "lg:col-span-7";
    }
    return "lg:col-span-12";
  }

  async function save() {
    setBusy(true);
    const result = await saveWorkbenchPrefs(draft);
    setBusy(false);
    toast(result.message, result.ok ? "info" : "error");
    if (result.ok) {
      setSettingsOpen(false);
      router.refresh();
    }
  }

  return (
    <section className={pageWrap}>
      <div className={headerRow}>
        <div>
          <h1 className={pageTitle}>工作台</h1>
          <p className={pageSubtitle}>
            我的客户、成交趋势、待办提醒与今日跟进集中在一页；展示项按人保存在个人偏好里，不影响他人。
          </p>
        </div>
        <button
          type="button"
          className={btnGhost}
          onClick={() => {
            setDraft(widgets);
            setSettingsOpen(true);
          }}
        >
          <SettingsIcon className="h-4 w-4" />
          工作台设置
        </button>
      </div>

      {widgets.length === 0 ? (
        <EmptyState className="mt-5">
          所有展示项都已隐藏，点右上「工作台设置」重新勾选。
        </EmptyState>
      ) : (
        <div className="mt-5 grid gap-4 lg:grid-cols-12">
          {showQuick ? (
            <section className={`${panel} ${showRedline ? "lg:col-span-5" : "lg:col-span-12"}`}>
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="text-base font-semibold tracking-tight text-zinc-900">快捷入口</h2>
                <span className="text-[11px] text-zinc-400">常用页面与新建动作</span>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-2">
                {quickLinks.map((link) => (
                  <Link key={link.href + link.label} href={link.href} className={quickLinkClass}>
                    {link.label}
                  </Link>
                ))}
              </div>
            </section>
          ) : null}

          {showRedline ? (
            <section className={`${panel} ${showQuick ? "lg:col-span-7" : "lg:col-span-12"}`}>
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="text-base font-semibold tracking-tight text-zinc-900">红线告警</h2>
                <Link href="/crm/reminders?status=open" className="text-[12px] text-apple-blue hover:underline">
                  进入提醒中心
                </Link>
              </div>
              {redline.total === 0 ? (
                <p className={cardDesc}>当前没有需要 L1 关注的红线告警。</p>
              ) : (
                <>
                  <p className="mt-2 text-[11px] text-zinc-500">
                    共{" "}
                    <span className="font-semibold tabular-nums text-zinc-800">{redline.total}</span>{" "}
                    条未处理红线告警，显示前 {redline.items.length} 条。
                  </p>
                  <ul className="mt-2 divide-y divide-black/[0.04]">
                    {redline.items.map((item) => (
                      <li key={item.id}>
                        <Link
                          href="/crm/reminders?status=open"
                          className="flex items-start justify-between gap-3 rounded-xl px-2 py-2.5 transition-colors hover:bg-apple-hover-tint"
                        >
                          <span className="min-w-0">
                            <span className="block truncate text-[12px] font-medium text-zinc-900">
                              {item.summary}
                            </span>
                            <span className="mt-0.5 block truncate text-[11px] text-zinc-500">
                              {item.ruleLabel}
                              {item.dueAt ? ` · 到期 ${item.dueAt.slice(0, 16).replace("T", " ")}` : ""}
                            </span>
                          </span>
                          <span className={badge(item.severity === "critical" ? "warn" : "muted")}>
                            {item.severity === "critical" ? "红线" : "升级"}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          ) : null}

          {showMyAccounts ? (
            <section className={`${panel} ${spanFor(showMyAccounts, showTodo)}`}>
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="text-base font-semibold tracking-tight text-zinc-900">我的客户</h2>
                <Link href="/crm/accounts" className="text-[12px] text-apple-blue hover:underline">
                  进入客户查询
                </Link>
              </div>
              {myAccounts ? (
                <>
                  <div className="mt-3 grid gap-4 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center">
                    <Ring value={myAccounts.keyCount} total={myAccounts.privateCount} />
                    <div className="grid grid-cols-2 gap-2.5">
                      <Stat label="私海客户" value={myAccounts.privateCount} href="/crm/accounts" />
                      <Stat label="本月新增" value={myAccounts.newThisMonth} />
                      <Stat label="公共池可领用" value={myAccounts.poolAvailable} href="/crm/pool" />
                      <Stat label="客户总数" value={myAccounts.total} href="/crm/archives" />
                    </div>
                  </div>
                  <div className="mt-4 border-t border-black/[0.05] pt-3">
                    <p className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-zinc-400">
                      客户等级分布
                    </p>
                    <GradeBars buckets={gradeBuckets} />
                  </div>
                </>
              ) : (
                <p className={cardDesc}>当前账号没有客户读取权限。</p>
              )}
            </section>
          ) : null}

          {showTodo ? (
            <section className={`${panel} ${showMyAccounts ? "lg:col-span-5" : "lg:col-span-12"}`}>
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="text-base font-semibold tracking-tight text-zinc-900">待办提醒</h2>
                <span className="text-[11px] tabular-nums text-zinc-400">{todoItems.length} 类</span>
              </div>
              {todoItems.length === 0 ? (
                <p className={cardDesc}>当前没有可见的待办项。</p>
              ) : (
                <ul className="mt-3 space-y-1">
                  {todoItems.map((item) => {
                    const count = Number(todo[item.key as keyof WorkbenchTodo] ?? 0);
                    return (
                      <li key={item.key}>
                        <Link
                          href={item.href}
                          className="block rounded-xl px-2.5 py-2 transition-colors hover:bg-apple-hover-tint"
                        >
                          <span className="flex items-center justify-between gap-2">
                            <span className="min-w-0 truncate text-[12.5px] text-zinc-700">
                              {item.label}
                            </span>
                            <span className={badge(count > 0 ? "warn" : "muted")}>{count}</span>
                          </span>
                          <span className="mt-2 block">
                            <Bar value={count} max={maxTodo} />
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          ) : null}

          {showTeam ? (
            <section className={`${panel} ${showFollowUps ? "lg:col-span-5" : "lg:col-span-12"}`}>
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="text-base font-semibold tracking-tight text-zinc-900">团队概览</h2>
                <span className="text-[11px] text-zinc-400">按当前可见范围</span>
              </div>
              {team ? (
                <>
                  <div className="mt-3 grid grid-cols-2 gap-2.5">
                    <Stat label="在岗成员" value={team.members} />
                    <Stat label="可见客户" value={team.accounts} />
                    <Stat label="本月合同" value={team.monthContracts} />
                    <Stat label="本月成交（RMB）" value={team.monthAmount} />
                  </div>
                  <p className="mt-2 text-[11px] leading-relaxed text-zinc-400">
                    数字按当前部门与权限可见范围统计，不是全租户口径。
                  </p>
                </>
              ) : (
                <p className={cardDesc}>团队概览仅 L1 / L2 可查看。</p>
              )}
            </section>
          ) : null}

          {showFollowUps ? (
            <section className={`${panel} ${showTeam ? "lg:col-span-7" : "lg:col-span-12"}`}>
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="text-base font-semibold tracking-tight text-zinc-900">今日跟进</h2>
                <span className="text-[11px] tabular-nums text-zinc-500">共 {followUps.length} 条</span>
              </div>
              {followUps.length === 0 ? (
                <p className={cardDesc}>今天没有到期或已过期的跟进计划。</p>
              ) : (
                <>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {channelCounts.map(([channel, count]) => (
                      <span key={channel} className={badge("muted")}>
                        {channel}
                        <span className="ml-1 tabular-nums text-zinc-700">{count}</span>
                      </span>
                    ))}
                  </div>
                  <ul className="mt-2 divide-y divide-black/[0.04]">
                    {followUps.map((item) => (
                      <li key={item.id}>
                        <Link
                          href={`/crm/archives/${item.accountId}`}
                          className="flex items-start justify-between gap-3 rounded-xl px-2 py-2.5 transition-colors hover:bg-apple-hover-tint"
                        >
                          <span className="min-w-0">
                            <span className="block truncate text-[12.5px] font-medium text-zinc-900">
                              {item.accountName}
                            </span>
                            <span className="mt-0.5 block truncate text-[11px] text-zinc-500">
                              {item.channel} · {item.subject}
                            </span>
                          </span>
                          <span className="shrink-0 text-[11px] tabular-nums text-zinc-500">
                            {item.nextFollowAt}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          ) : null}

          {canTrend ? (
            <div className="lg:col-span-12">
              <WorkbenchTrend points={trendDaily} todayKey={todayKey} />
            </div>
          ) : null}
        </div>
      )}

      <Modal
        open={settingsOpen}
        title="工作台设置"
        description="选择要展示的组件，保存后立即生效"
        pending={busy}
        wide={false}
        onClose={() => setSettingsOpen(false)}
        footer={
          <>
            <button
              type="button"
              className={btnGhost}
              onClick={() => setSettingsOpen(false)}
              disabled={busy}
            >
              取消
            </button>
            <button type="button" className={btnBlue} onClick={save} disabled={busy}>
              {busy ? "保存中…" : "保存"}
            </button>
          </>
        }
      >
        <ul className="space-y-2">
          {WORKBENCH_WIDGETS.filter((widget) => widget.key !== "redline" || redline !== null).map(
            (widget) => {
            const checked = draft.includes(widget.key);
            return (
              <li key={widget.key}>
                <label className="flex cursor-pointer items-start gap-3 rounded-xl bg-apple-canvas px-3.5 py-3">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 rounded border-black/10"
                    checked={checked}
                    onChange={(event) =>
                      setDraft((current) =>
                        event.target.checked
                          ? [...current, widget.key]
                          : current.filter((item) => item !== widget.key),
                      )
                    }
                  />
                  <span>
                    <span className="block text-[12.5px] font-medium text-zinc-900">
                      {widget.label}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-zinc-500">{widget.desc}</span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </Modal>
    </section>
  );
}
