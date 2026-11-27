import Link from "next/link";

import { EmptyState } from "@/components/knowledge/EmptyState";
import { badge, btnGhost, inputInline, meta, segmented, segmentedActive, segmentedIdle } from "@/components/knowledge/tokens";

import type { MailUnmergeRecord } from "./records";

export const RANGE_OPTIONS = [
  { key: "7", label: "近 7 天", days: 7 },
  { key: "30", label: "近 30 天", days: 30 },
  { key: "90", label: "近 90 天", days: 90 },
  { key: "all", label: "全部", days: 0 },
] as const;

function rangeHref(key: string, keyword: string): string {
  const params = new URLSearchParams({ range: key });
  if (keyword) {
    params.set("q", keyword);
  }
  return `/crm/mail/unmerge?${params.toString()}`;
}

/** 最近撤销记录：只读列表 + 按邮箱/时间简单筛选，数据来自审计日志 */
export function UnmergeRecordsCard({
  records,
  keyword,
  rangeKey,
  rangeLabel,
}: {
  records: MailUnmergeRecord[];
  keyword: string;
  rangeKey: string;
  rangeLabel: string;
}) {
  return (
    <div className="flex min-h-0 flex-col rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5 lg:h-full">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <p className="text-[13px] font-semibold text-zinc-900">最近撤销记录</p>
          <span className={meta}>
            {rangeLabel} · {records.length} 条
          </span>
        </div>

        <div className={segmented}>
          {RANGE_OPTIONS.map((option) => (
            <Link
              key={option.key}
              href={rangeHref(option.key, keyword)}
              className={option.key === rangeKey ? segmentedActive : segmentedIdle}
            >
              {option.label}
            </Link>
          ))}
        </div>
      </div>

      <form action="/crm/mail/unmerge" method="get" className="mt-3 flex flex-wrap items-center gap-2">
        <input type="hidden" name="range" value={rangeKey} />
        <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-2">
          <input
            name="q"
            defaultValue={keyword}
            placeholder="按邮箱筛选，如 buyer@example.com"
            maxLength={320}
            className={`${inputInline} min-w-0 flex-1`}
            aria-label="按邮件地址筛选撤销记录"
          />
          <button type="submit" className={`${btnGhost} shrink-0 whitespace-nowrap`}>
            查询
          </button>
        </div>
        {keyword ? (
          <Link
            href={rangeHref(rangeKey, "")}
            className="shrink-0 whitespace-nowrap text-[12px] text-apple-blue hover:underline"
          >
            清除筛选
          </Link>
        ) : null}
      </form>

      <div className="mt-2 min-h-0 flex-1 lg:overflow-y-auto lg:pr-1">
        {records.length === 0 ? (
          <EmptyState>
            {keyword ? `没有包含「${keyword}」的撤销记录。` : `${rangeLabel}还没有撤销记录。`}
            执行一次邮件归并撤销后，这里会保留操作人、时间与各项影响数量。
          </EmptyState>
        ) : (
          <ul className="divide-y divide-black/[0.04]">
            {records.map((row) => (
              <li key={row.id} className="flex min-w-0 flex-wrap items-start justify-between gap-2 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-medium text-zinc-900" title={row.address}>
                    {row.address || "—"}
                  </p>
                  <p className="mt-0.5 text-[11px] tabular-nums text-zinc-500">
                    {row.occurredAt} · {row.actorName}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className={badge("ok")}>已执行</span>
                  <span className={badge("blue")}>命中邮件 {row.messages}</span>
                  <span className={badge("warn")}>联系记录 {row.interactions}</span>
                  <span className={badge("warn")}>分发 {row.distributions}</span>
                  <span className={badge("ok")}>恢复未归并 {row.reset}</span>
                  <span className={badge("muted")}>抄送目的 {row.ccDerived}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className={`${meta} mt-3`}>
        记录存放在审计日志；可见范围遵循审计分级：上级管理员全租户、部门管理者本部门、普通成员仅本人操作。
      </p>
    </div>
  );
}
