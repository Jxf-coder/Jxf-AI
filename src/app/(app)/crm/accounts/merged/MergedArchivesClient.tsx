"use client";

import { useEffect, useMemo, useState, useTransition, type ReactNode } from "react";

import { useRouter } from "next/navigation";

import { CheckCheck, Undo2 } from "lucide-react";

import { EmptyState } from "@/components/knowledge/EmptyState";
import { badge, input, linkBtn, meta } from "@/components/knowledge/tokens";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ColumnResizeTable,
  type ColumnResizeColumn,
} from "@/components/ui/column-resize-table";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Drawer } from "@/components/ui/drawer";
import { Pagination } from "@/components/ui/pagination";
import { toast } from "@/components/ui/toast";
import { useColumnResize } from "@/components/ui/use-column-resize";
import type { MergeArchiveAuditChange, MergedArchiveRow } from "@/lib/crm/merge-archive";

import {
  fetchMergeAuditChanges,
  markMergeArchiveChecked,
} from "./actions";

type ColumnKey =
  | "source"
  | "owner"
  | "mergedAt"
  | "mergedBy"
  | "target"
  | "status"
  | "final"
  | "moved"
  | "checked";

interface ColumnSetting {
  key: ColumnKey;
  label: string;
  width: number;
  visible: boolean;
}

const BASE_COLUMNS: ColumnSetting[] = [
  { key: "source", label: "源档案（已归档）", width: 210, visible: true },
  { key: "owner", label: "原归属人", width: 100, visible: true },
  { key: "mergedAt", label: "合并时间", width: 150, visible: true },
  { key: "mergedBy", label: "合并人", width: 100, visible: true },
  { key: "target", label: "目标档案", width: 210, visible: true },
  { key: "status", label: "目标状态", width: 90, visible: true },
  { key: "final", label: "最终目标", width: 180, visible: true },
  { key: "moved", label: "迁移结果", width: 140, visible: true },
  { key: "checked", label: "核对状态", width: 120, visible: true },
];

const MOVED_LABELS: Array<[string, string]> = [
  ["contacts", "联系人"],
  ["contact_duplicates", "去重跳过"],
  ["interactions", "联系记录"],
  ["mail_messages", "邮件"],
  ["documents", "文档"],
  ["quotes", "报价"],
  ["contracts", "合同"],
  ["samples", "样品"],
  ["sample_shipments", "寄样出库"],
  ["complaints", "投诉"],
  ["bank_accounts", "银行账户"],
  ["credit_insurances", "信用保险"],
  ["customer_products", "关注产品"],
  ["social_links", "社媒链接"],
];

function formatTime(value: string | null): string {
  if (!value) {
    return "—";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  // 固定业务时区：服务端容器默认 UTC，浏览器在东八区，
  // 不固定 timeZone 会让 SSR 与客户端输出不同时间，触发 hydration 错误。
  return date.toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" });
}

function movedSummary(row: MergedArchiveRow): string {
  const counts = row.movedCounts ?? {};
  const parts: string[] = [];
  for (const [key, label] of MOVED_LABELS) {
    const value = counts[key];
    if (typeof value === "number" && value > 0) {
      parts.push(`${label} ${value}`);
    }
  }
  if (parts.length === 0 && row.movedContacts > 0) {
    parts.push(`联系人 ${row.movedContacts}`);
  }
  return parts.length ? parts.join(" · ") : "—";
}

function movedDetails(row: MergedArchiveRow): Array<[string, number]> {
  const counts = row.movedCounts ?? {};
  const items: Array<[string, number]> = [];
  for (const [key, label] of MOVED_LABELS) {
    const value = counts[key];
    if (typeof value === "number" && value > 0) {
      items.push([label, value]);
    }
  }
  return items;
}

export interface MergedArchivesClientProps {
  rows: MergedArchiveRow[];
  total: number;
  page: number;
  pageCount: number;
  query: string;
  onlyUnchecked: boolean;
  prevHref: string | null;
  nextHref: string | null;
}

export function MergedArchivesClient({
  rows,
  total,
  page,
  pageCount,
  query,
  onlyUnchecked,
  prevHref,
  nextHref,
}: MergedArchivesClientProps) {
  const router = useRouter();
  const [settings, setSettings] = useState<ColumnSetting[]>(BASE_COLUMNS);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ row: MergedArchiveRow; undo: boolean } | null>(null);
  const [note, setNote] = useState("");
  const [pending, startTransition] = useTransition();

  const [auditState, setAuditState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [auditChanges, setAuditChanges] = useState<MergeArchiveAuditChange[]>([]);

  const clamp = (_key: ColumnKey, width: number): number => Math.min(Math.max(width, 80), 420);
  const onResize = useColumnResize(settings, setSettings, clamp, { minWidthFor: () => 80 });
  const columns = useMemo<ColumnResizeColumn<ColumnKey>[]>(
    () =>
      settings
        .filter((item) => item.visible)
        .map((item) => ({ key: item.key, label: item.label, width: item.width })),
    [settings],
  );

  const selected = useMemo(
    () => rows.find((row) => row.id === selectedId) ?? null,
    [rows, selectedId],
  );

  useEffect(() => {
    if (!selected) {
      setAuditState("idle");
      setAuditChanges([]);
      return;
    }
    let cancelled = false;
    setAuditState("loading");
    setAuditChanges([]);
    fetchMergeAuditChanges(selected.id).then((result) => {
      if (cancelled) {
        return;
      }
      if (result.ok) {
        setAuditChanges(result.changes);
        setAuditState("ready");
      } else {
        setAuditChanges([]);
        setAuditState("error");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selected]);

  function openConfirm(row: MergedArchiveRow, undo: boolean) {
    setNote("");
    setConfirm({ row, undo });
  }

  function submitConfirm() {
    if (!confirm) {
      return;
    }
    const { row, undo } = confirm;
    startTransition(async () => {
      const result = await markMergeArchiveChecked({
        sourceAccountId: row.id,
        note: undo ? undefined : note,
        undo,
      });
      if (result.ok) {
        toast(result.message);
        setConfirm(null);
        setNote("");
        router.refresh();
      } else {
        toast(result.message, "error");
      }
    });
  }

  function renderCell(row: MergedArchiveRow, column: ColumnResizeColumn<ColumnKey>) {
    switch (column.key) {
      case "source":
        return (
          <div className="min-w-0">
            <span className="block truncate font-medium text-zinc-900">{row.sourceName}</span>
            <span className="block truncate text-[11px] text-zinc-500 tabular-nums">
              {row.sourceCode}
            </span>
          </div>
        );
      case "owner":
        return <span className="block truncate">{row.sourceOwnerName ?? "未分配"}</span>;
      case "mergedAt":
        return <span className="block truncate tabular-nums">{formatTime(row.mergedAt)}</span>;
      case "mergedBy":
        return <span className="block truncate">{row.mergedByName ?? "—"}</span>;
      case "target":
        return (
          <div className="min-w-0">
            <span className="block truncate font-medium text-zinc-900">{row.targetName}</span>
            <span className="block truncate text-[11px] text-zinc-500 tabular-nums">
              {row.targetCode}
            </span>
          </div>
        );
      case "status":
        return row.targetArchived ? (
          <Badge tone="neutral" className="shrink-0">
            已归档
          </Badge>
        ) : (
          <Badge tone="ok" className="shrink-0">
            正常
          </Badge>
        );
      case "final":
        return (
          <span className="block truncate">
            {row.finalTargetCode && row.finalTargetCode !== row.targetCode
              ? `${row.finalTargetName ?? "—"}（${row.finalTargetCode}）`
              : "同目标"}
          </span>
        );
      case "moved":
        return <span className="block truncate">{movedSummary(row)}</span>;
      case "checked":
        return row.checkedAt ? (
          <Badge tone="ok" className="shrink-0">
            已核对
          </Badge>
        ) : (
          <Badge tone="neutral" className="shrink-0">
            未核对
          </Badge>
        );
      default:
        return null;
    }
  }

  return (
    <>
      <form
        action="/crm/accounts/merged"
        method="get"
        className="mb-4 flex flex-wrap items-center gap-2"
      >
        <input
          name="q"
          defaultValue={query}
          aria-label="搜索源或目标档案的编码与名称"
          placeholder="搜索源 / 目标编码或名称"
          className={`${input} w-full max-w-xs`}
        />
        <label className={`${meta} inline-flex h-9 items-center gap-2 rounded-xl bg-apple-canvas px-3`}>
          <input
            type="checkbox"
            name="unchecked"
            value="1"
            defaultChecked={onlyUnchecked}
            className="h-3.5 w-3.5"
          />
          只看未核对
        </label>
        <Button type="submit" variant="secondary" className="h-9">
          筛选
        </Button>
        {query || onlyUnchecked ? (
          <a href="/crm/accounts/merged" className={linkBtn}>
            重置
          </a>
        ) : null}
        <span className={`${meta} ml-auto tabular-nums`}>共 {total} 条</span>
      </form>

      <ColumnResizeTable<ColumnKey, MergedArchiveRow>
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        renderCell={renderCell}
        onResize={onResize}
        action={{
          width: 84,
          label: "操作",
          render: (row) => (
            <button type="button" className={linkBtn} onClick={() => setSelectedId(row.id)}>
              详情
            </button>
          ),
        }}
        empty={
          <EmptyState>
            {query || onlyUnchecked ? "没有符合筛选条件的已合并档案。" : "还没有已合并的档案。"}
          </EmptyState>
        }
      />

      <Pagination
        page={page}
        pageCount={pageCount}
        prevHref={prevHref ?? undefined}
        nextHref={nextHref ?? undefined}
        summary={`共 ${total} 条`}
        bordered
        className="mt-4"
      />

      {selected ? (
        <Drawer
          title="合并核对详情"
          description="只读信息，来自合并记录与审计日志；不会展示邮箱、电话等联系方式。"
          onClose={() => setSelectedId(null)}
          size="lg"
          zClassName="z-drawer"
          pending={pending}
          footer={
            <>
              {selected.checkedAt ? (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => openConfirm(selected, true)}
                  disabled={pending}
                >
                  <Undo2 className="h-4 w-4" />
                  撤销核对标记
                </Button>
              ) : (
                <Button
                  type="button"
                  onClick={() => openConfirm(selected, false)}
                  disabled={pending}
                >
                  <CheckCheck className="h-4 w-4" />
                  标记已核对
                </Button>
              )}
            </>
          }
        >
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <DetailField label="源档案">
              {selected.sourceName}
              <span className="ml-1 text-[11px] text-zinc-500 tabular-nums">
                {selected.sourceCode}
              </span>
            </DetailField>
            <DetailField label="原归属人">{selected.sourceOwnerName ?? "未分配"}</DetailField>
            <DetailField label="合并时间">{formatTime(selected.mergedAt)}</DetailField>
            <DetailField label="合并人">{selected.mergedByName ?? "—"}</DetailField>
            <DetailField label="目标档案">
              {selected.targetName}
              <span className="ml-1 text-[11px] text-zinc-500 tabular-nums">
                {selected.targetCode}
              </span>
            </DetailField>
            <DetailField label="目标当前状态">
              {selected.targetArchived ? "已归档" : "正常"}
            </DetailField>
            <DetailField label="最终目标">
              {selected.finalTargetCode && selected.finalTargetCode !== selected.targetCode
                ? `${selected.finalTargetName ?? "—"}（${selected.finalTargetCode}）`
                : "同目标档案"}
            </DetailField>
            <DetailField label="核对状态">
              {selected.checkedAt
                ? `${formatTime(selected.checkedAt)} · ${selected.checkedByName ?? "—"}`
                : "未核对"}
            </DetailField>
            <DetailField label="合并原因" className="sm:col-span-2">
              {selected.reason ?? "—"}
            </DetailField>
            {selected.note ? (
              <DetailField label="核对备注" className="sm:col-span-2">
                {selected.note}
              </DetailField>
            ) : null}
          </dl>

          <div className="mt-5">
            <h3 className="mb-2 text-[12px] font-semibold text-zinc-900">合并链路</h3>
            <div className="flex flex-wrap items-center gap-2 text-[12px] text-zinc-700">
              <span className={badge("muted")}>{selected.sourceCode}</span>
              <span className="text-zinc-400">→</span>
              <span className={badge("blue")}>{selected.targetCode}</span>
              {selected.finalTargetCode && selected.finalTargetCode !== selected.targetCode ? (
                <>
                  <span className="text-zinc-400">→</span>
                  <span className={badge("muted")}>{selected.finalTargetCode}</span>
                </>
              ) : null}
            </div>
          </div>

          <div className="mt-5">
            <h3 className="mb-2 text-[12px] font-semibold text-zinc-900">迁移结果</h3>
            {movedDetails(selected).length ? (
              <div className="flex flex-wrap gap-1.5">
                {movedDetails(selected).map(([label, value]) => (
                  <span key={label} className={badge("muted")}>
                    {label} {value}
                  </span>
                ))}
              </div>
            ) : (
              <p className={meta}>该次合并没有记录迁移数量。</p>
            )}
          </div>

          <div className="mt-5">
            <h3 className="mb-2 text-[12px] font-semibold text-zinc-900">合并前的字段选择</h3>
            {auditState === "loading" ? (
              <p className={meta}>正在读取审计记录…</p>
            ) : auditState === "error" || auditChanges.length === 0 ? (
              <p className={meta}>审计记录不可用或已被裁剪，只能以上面的迁移数量作为核对依据。</p>
            ) : (
              <ul className="divide-y divide-black/[0.04] rounded-xl bg-apple-canvas px-3">
                {auditChanges.map((change, index) => (
                  <li
                    key={`${change.field}-${index}`}
                    className="flex flex-wrap items-baseline gap-x-2 gap-y-1 py-2 text-[12px]"
                  >
                    <span className="w-24 shrink-0 font-medium text-zinc-700">{change.label}</span>
                    <span className="min-w-0 break-words text-zinc-500">{change.from || "—"}</span>
                    <span className="text-zinc-400">→</span>
                    <span className="min-w-0 break-words text-zinc-900">{change.to || "—"}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Drawer>
      ) : null}

      <ConfirmDialog
        open={Boolean(confirm)}
        title={confirm?.undo ? "撤销核对标记" : "标记为已核对"}
        description={
          confirm?.undo
            ? "撤销后该记录会重新出现在「只看未核对」筛选结果中。"
            : `确认已经核对 ${confirm?.row.sourceCode ?? ""} 的合并结果？`
        }
        confirmLabel={confirm?.undo ? "撤销" : "标记已核对"}
        cancelLabel="取消"
        danger={Boolean(confirm?.undo)}
        pending={pending}
        onConfirm={submitConfirm}
        onCancel={() => {
          if (!pending) {
            setConfirm(null);
          }
        }}
      >
        {confirm && !confirm.undo ? (
          <label className="mt-1 block text-left">
            <span className={`${meta} mb-1.5 block`}>核对备注（选填，最多 200 字）</span>
            <textarea
              value={note}
              onChange={(event) => setNote(event.target.value.slice(0, 200))}
              className={`${input} min-h-[72px] resize-y`}
              placeholder="例如：已核对合并字段与迁移数量无误"
              disabled={pending}
            />
          </label>
        ) : null}
      </ConfirmDialog>
    </>
  );
}

function DetailField({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <dt className="text-[11px] font-medium text-zinc-500">{label}</dt>
      <dd className="mt-1 break-words text-[13px] text-zinc-900">{children}</dd>
    </div>
  );
}
