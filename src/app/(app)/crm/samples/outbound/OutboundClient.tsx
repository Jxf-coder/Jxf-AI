"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Plus, Search, Trash2 } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import {
  badge,
  btnBlue,
  btnGhost,
  card,
  emptyState,
  fieldLabel,
  headerRow,
  input,
  pageSubtitle,
  pageTitle,
  pageWrap,
} from "@/components/knowledge/tokens";
import { tableStickyTd, tableStickyTh } from "@/components/knowledge/tokens";

import {
  confirmSampleOutbound,
  deleteSampleOutbound,
  returnSampleOutbound,
  saveSampleOutbound,
} from "../actions";
import { loadSampleOptions, loadSampleOutboundDetail } from "../form-actions";
import {
  SAMPLE_OUTBOUND_LABEL,
  outboundStatusTone,
  type SampleOptionItem,
  type SampleOptionMember,
  type SampleOutboundStatus,
} from "../types";

export interface OutboundFilters {
  q: string;
  from: string;
  to: string;
}

export interface OutboundRowView {
  id: string;
  code: string;
  borrowDate: string;
  borrowerName: string;
  warehouse: string;
  status: SampleOutboundStatus;
  remark: string;
  itemCount: number;
  totalQty: string;
}

interface EditorItem {
  key: string;
  sampleId: string;
  qty: string;
}

function newItem(): EditorItem {
  return {
    key: `line-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    sampleId: "",
    qty: "1",
  };
}

const TH =
  "whitespace-nowrap px-3 py-2.5 text-left text-[10.5px] font-semibold uppercase tracking-[0.08em] text-zinc-400";
const TD = "whitespace-nowrap px-3 py-2.5 text-[12px] text-zinc-700 tabular-nums";
const STICKY_HEAD = `${TH} ${tableStickyTh} text-right`;
const STICKY_CELL =
  `${tableStickyTd} px-2 py-2`;
const rowAction =
  "whitespace-nowrap rounded-lg px-1.5 py-0.5 text-[12px] text-zinc-600 transition-colors hover:bg-apple-canvas hover:text-zinc-900";
const rowActionPrimary = `${rowAction} text-apple-blue hover:text-apple-blue`;
const rowActionOk = `${rowAction} text-emerald-600 hover:text-emerald-700`;
const rowActionDanger = `${rowAction} text-rose-600 hover:text-rose-700`;

export function OutboundClient({
  rows,
  filters,
  total,
  page,
  pageSize,
  canWrite,
}: {
  rows: OutboundRowView[];
  filters: OutboundFilters;
  total: number;
  page: number;
  pageSize: number;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState(filters);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "info" | "error"; text: string } | null>(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [borrowDate, setBorrowDate] = useState("");
  const [borrowerUserId, setBorrowerUserId] = useState("");
  const [warehouse, setWarehouse] = useState("");
  const [remark, setRemark] = useState("");
  const [items, setItems] = useState<EditorItem[]>([newItem()]);
  const [samples, setSamples] = useState<SampleOptionItem[]>([]);
  const [members, setMembers] = useState<SampleOptionMember[]>([]);

  const [confirm, setConfirm] = useState<{
    id: string;
    action: "confirm" | "return" | "delete";
    title: string;
    description: string;
    danger?: boolean;
  } | null>(null);

  function pushQuery(next: OutboundFilters, nextPage = 1) {
    const params = new URLSearchParams();
    if (next.q.trim()) params.set("q", next.q.trim());
    if (next.from) params.set("from", next.from);
    if (next.to) params.set("to", next.to);
    if (nextPage > 1) params.set("page", String(nextPage));
    const query = params.toString();
    router.push(query ? `/crm/samples/outbound?${query}` : "/crm/samples/outbound");
  }

  async function openEditor(id: string | null) {
    setNotice(null);
    setEditingId(id);
    setEditorOpen(true);
    setBusy(true);
    try {
      const [options, detail] = await Promise.all([
        loadSampleOptions(),
        id ? loadSampleOutboundDetail(id) : Promise.resolve(null),
      ]);
      setSamples(options.samples);
      setMembers(options.members);
      if (detail) {
        setBorrowDate(detail.borrowDate);
        setBorrowerUserId(detail.borrowerUserId);
        setWarehouse(detail.warehouse);
        setRemark(detail.remark);
        setItems(
          detail.items.map((item, index) => ({
            key: `line-${index}-${item.sampleId}`,
            sampleId: item.sampleId,
            qty: item.qty,
          })),
        );
      } else {
        setBorrowDate(new Date().toISOString().slice(0, 10));
        setBorrowerUserId("");
        setWarehouse("");
        setRemark("");
        setItems([newItem()]);
      }
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "加载失败" });
      setEditorOpen(false);
    } finally {
      setBusy(false);
    }
  }

  function sampleHint(sampleId: string): string {
    const hit = samples.find((item) => item.id === sampleId);
    if (!hit) {
      return "";
    }
    return `库存 ${hit.qtyOnHand} ${hit.unit}${hit.warehouse ? ` · ${hit.warehouse}` : ""}`;
  }

  async function submit() {
    setBusy(true);
    setNotice(null);
    const result = await saveSampleOutbound({
      id: editingId ?? undefined,
      borrowDate,
      borrowerUserId,
      warehouse,
      remark,
      items: items.map((item) => ({ sampleId: item.sampleId, qty: item.qty })),
    });
    setBusy(false);
    setNotice({ kind: result.ok ? "info" : "error", text: result.message });
    if (result.ok) {
      setEditorOpen(false);
      router.refresh();
    }
  }

  async function runConfirm() {
    if (!confirm) {
      return;
    }
    setBusy(true);
    const result =
      confirm.action === "delete"
        ? await deleteSampleOutbound(confirm.id)
        : confirm.action === "return"
          ? await returnSampleOutbound(confirm.id)
          : await confirmSampleOutbound(confirm.id);
    setBusy(false);
    setNotice({ kind: result.ok ? "info" : "error", text: result.message });
    setConfirm(null);
    if (result.ok) {
      router.refresh();
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <section className={pageWrap}>
      <div className={headerRow}>
        <div>
          <h1 className={pageTitle}>样品出库</h1>
          <p className={pageSubtitle}>
            登记样品借用与出库；草稿可多次修改，确认出库时按明细扣减库存，归还会把数量加回。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`${badge("muted")} tabular-nums`}>共 {total} 条</span>
          {canWrite ? (
            <button type="button" className={btnBlue} onClick={() => void openEditor(null)}>
              <Plus className="h-4 w-4" />
              新建出库单
            </button>
          ) : null}
        </div>
      </div>

      <div className={`${card} mt-4`}>
        <form
          className="flex flex-wrap items-end gap-2.5"
          onSubmit={(event) => {
            event.preventDefault();
            pushQuery(draft);
          }}
        >
          <label>
            <span className={fieldLabel}>开始日期</span>
            <input
              type="date"
              className={input}
              value={draft.from}
              onChange={(event) => setDraft((current) => ({ ...current, from: event.target.value }))}
            />
          </label>
          <label>
            <span className={fieldLabel}>结束日期</span>
            <input
              type="date"
              className={input}
              value={draft.to}
              onChange={(event) => setDraft((current) => ({ ...current, to: event.target.value }))}
            />
          </label>
          <label className="min-w-[220px] flex-1">
            <span className={fieldLabel}>关键字</span>
            <input
              className={input}
              value={draft.q}
              maxLength={80}
              placeholder="出库单号 / 借用人 / 仓库"
              onChange={(event) => setDraft((current) => ({ ...current, q: event.target.value }))}
            />
          </label>
          <div className="flex items-center gap-2 sm:ml-auto">
            <button type="submit" className={btnBlue}>
              <Search className="h-4 w-4" />
              查询
            </button>
            <button
              type="button"
              className={btnGhost}
              onClick={() => {
                const next = { q: "", from: "", to: "" };
                setDraft(next);
                router.push("/crm/samples/outbound");
              }}
            >
              重置
            </button>
          </div>
        </form>

        {notice ? (
          <p
            className={`mt-3 text-[12px] ${
              notice.kind === "error" ? "text-rose-600" : "text-emerald-600"
            }`}
          >
            {notice.text}
          </p>
        ) : null}

        <div className="mt-3 min-w-0 overflow-x-auto">
          <table className="w-full min-w-[900px] border-collapse">
              <thead>
                <tr className="border-b border-black/[0.06]">
                  <th className={TH}>出库单号</th>
                  <th className={TH}>借用日期</th>
                  <th className={TH}>借用人</th>
                  <th className={TH}>仓库</th>
                  <th className={`${TH} text-right`}>明细</th>
                  <th className={`${TH} text-right`}>数量合计</th>
                  <th className={TH}>单据状态</th>
                  <th className={TH}>备注</th>
                  <th className={STICKY_HEAD}>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-3 py-10">
                      <div className={emptyState}>暂无出库记录</div>
                    </td>
                  </tr>
                ) : null}
                {rows.map((row) => (
                  <tr
                    key={row.id}
                    className="group border-b border-black/[0.04] last:border-0 transition-colors hover:bg-apple-hover-tint"
                  >
                    <td className={TD}>
                      {canWrite && row.status === "draft" ? (
                        <button
                          type="button"
                          className="text-[13px] font-semibold text-zinc-900 transition-colors hover:text-apple-blue"
                          onClick={() => void openEditor(row.id)}
                        >
                          {row.code}
                        </button>
                      ) : (
                        <span className="text-[13px] font-semibold text-zinc-900">{row.code}</span>
                      )}
                    </td>
                    <td className={TD}>{row.borrowDate}</td>
                    <td className={TD}>{row.borrowerName || "—"}</td>
                    <td className={TD}>{row.warehouse || "—"}</td>
                    <td className={`${TD} text-right`}>{row.itemCount}</td>
                    <td className={`${TD} text-right font-medium text-zinc-900`}>{row.totalQty}</td>
                    <td className={TD}>
                      <span className={badge(outboundStatusTone(row.status))}>
                        {SAMPLE_OUTBOUND_LABEL[row.status] ?? row.status}
                      </span>
                    </td>
                    <td className={TD}>{row.remark || "—"}</td>
                    <td className={STICKY_CELL}>
                      <div className="flex flex-wrap items-center justify-end gap-0.5">
                        {canWrite && row.status === "draft" ? (
                          <>
                            <button
                              type="button"
                              className={rowActionPrimary}
                              onClick={() => void openEditor(row.id)}
                            >
                              编辑
                            </button>
                            <button
                              type="button"
                              className={rowActionOk}
                              onClick={() =>
                                setConfirm({
                                  id: row.id,
                                  action: "confirm",
                                  title: "确认出库",
                                  description: `确认按 ${row.code} 的明细扣减库存？库存不足会直接拒绝。`,
                                })
                              }
                            >
                              确认出库
                            </button>
                            <button
                              type="button"
                              className={rowActionDanger}
                              onClick={() =>
                                setConfirm({
                                  id: row.id,
                                  action: "delete",
                                  title: "删除出库单",
                                  description: `确定删除 ${row.code}？删除后不可恢复。`,
                                  danger: true,
                                })
                              }
                            >
                              删除
                            </button>
                          </>
                        ) : null}
                        {canWrite && row.status === "confirmed" ? (
                          <button
                            type="button"
                            className={rowActionOk}
                            onClick={() =>
                              setConfirm({
                                id: row.id,
                                action: "return",
                                title: "登记归还",
                                description: `确认 ${row.code} 的样品已归还？归还后会把数量加回库存。`,
                              })
                            }
                          >
                            归还
                          </button>
                        ) : null}
                        {!canWrite || row.status === "returned" ? (
                          <span className="px-2 text-[12px] text-zinc-400">只读</span>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-black/[0.04] pt-3">
          <span className="text-[11px] tabular-nums text-zinc-500">
            共 {total} 条 · 第 {page} / {totalPages} 页
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className={btnGhost}
              disabled={page <= 1}
              onClick={() => pushQuery(filters, page - 1)}
            >
              上一页
            </button>
            <button
              type="button"
              className={btnGhost}
              disabled={page >= totalPages}
              onClick={() => pushQuery(filters, page + 1)}
            >
              下一页
            </button>
          </div>
        </div>
      </div>

      <Modal
        open={editorOpen}
        title={editingId ? "编辑出库单" : "新建出库单"}
        description="草稿保存不扣库存，确认出库时才扣减"
        pending={busy}
        onClose={() => setEditorOpen(false)}
        footer={
          <>
            <button
              type="button"
              className={btnGhost}
              onClick={() => setEditorOpen(false)}
              disabled={busy}
            >
              取消
            </button>
            <button type="button" className={btnBlue} onClick={submit} disabled={busy}>
              {busy ? "保存中…" : "保存草稿"}
            </button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <label>
            <span className={fieldLabel}>借用日期</span>
            <input
              type="date"
              className={input}
              value={borrowDate}
              onChange={(event) => setBorrowDate(event.target.value)}
            />
          </label>
          <label>
            <span className={fieldLabel}>借用人</span>
            <Select
              value={borrowerUserId}
              onValueChange={setBorrowerUserId}
              options={[
                { value: "", label: "不指定" },
                ...members.map((member) => ({ value: member.id, label: member.name })),
              ]}
            />
          </label>
          <label>
            <span className={fieldLabel}>仓库</span>
            <input
              className={input}
              value={warehouse}
              maxLength={60}
              onChange={(event) => setWarehouse(event.target.value)}
            />
          </label>
          <label className="sm:col-span-2">
            <span className={fieldLabel}>备注</span>
            <input
              className={input}
              value={remark}
              maxLength={300}
              onChange={(event) => setRemark(event.target.value)}
            />
          </label>
        </div>

        <div className="mt-4">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[12px] font-semibold text-zinc-800">出库明细</span>
            <button
              type="button"
              className={btnGhost}
              onClick={() => setItems((current) => [...current, newItem()])}
            >
              <Plus className="h-3.5 w-3.5" />
              添加明细
            </button>
          </div>
          <div className="space-y-2">
            {items.map((item) => (
              <div key={item.key} className="flex flex-wrap items-end gap-2">
                <label className="min-w-[240px] flex-1">
                  <span className={fieldLabel}>样品</span>
                  <Select
                    value={item.sampleId}
                    onValueChange={(value) =>
                      setItems((current) =>
                        current.map((row) => (row.key === item.key ? { ...row, sampleId: value } : row)),
                      )
                    }
                    options={[
                      { value: "", label: "选择样品" },
                      ...samples.map((sample) => ({
                        value: sample.id,
                        label: `${sample.code} ${sample.cnName}`,
                      })),
                    ]}
                  />
                </label>
                <label className="w-[120px]">
                  <span className={fieldLabel}>数量</span>
                  <input
                    className={input}
                    value={item.qty}
                    onChange={(event) =>
                      setItems((current) =>
                        current.map((row) =>
                          row.key === item.key ? { ...row, qty: event.target.value } : row,
                        ),
                      )
                    }
                  />
                </label>
                <span className="pb-2.5 text-[11px] text-zinc-400">{sampleHint(item.sampleId)}</span>
                <button
                  type="button"
                  aria-label="删除明细"
                  className="mb-1 flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 hover:bg-white hover:text-rose-600"
                  onClick={() => setItems((current) => current.filter((row) => row.key !== item.key))}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(confirm)}
        title={confirm?.title ?? ""}
        description={confirm?.description ?? ""}
        danger={confirm?.danger}
        pending={busy}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void runConfirm()}
      />
    </section>
  );
}
