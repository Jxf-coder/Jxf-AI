"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Plus, Search, Trash2 } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Modal } from "@/components/ui/modal";
import { Pagination } from "@/components/ui/pagination";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { EmptyState } from "@/components/knowledge/EmptyState";
import {
  badge,
  btnBlue,
  btnGhost,
  card,
  fieldLabel,
  headerRow,
  input,
  pageSubtitle,
  pageTitle,
  pageWrap,
  tabActive,
  tabIdle,
} from "@/components/knowledge/tokens";
import { tableStickyTd, tableStickyTh } from "@/components/knowledge/tokens";

import {
  deleteSampleShipment,
  saveSampleShipment,
  updateSampleShipmentStatus,
  type SampleShipmentAction,
} from "./actions";
import { submitSampleShipmentApproval } from "./approval-actions";
import { loadSampleOptions, loadSampleShipmentDetail } from "./form-actions";
import {
  SAMPLE_STATUS_LABEL,
  SAMPLE_TARGET_LABEL,
  sampleStatusTone,
  type SampleOptionAccount,
  type SampleOptionItem,
  type SampleOptionMember,
  type SampleShipmentItemRow,
  type SampleShipmentStatus,
  type SampleShipmentTarget,
} from "./types";

export interface SampleListFilters {
  q: string;
  status: string;
  target: string;
}

export interface SampleRowView {
  id: string;
  code: string;
  targetType: SampleShipmentTarget;
  status: SampleShipmentStatus;
  shipDate: string;
  accountName: string;
  supplierName: string;
  receiverName: string;
  courierCompany: string;
  courierType: string;
  trackingNo: string;
  courierFee: string;
  sampleFee: string;
  currency: string;
  itemCount: number;
  salesName: string;
  /** 审批驳回原因（仅 rejected 状态有值） */
  approvalNote: string;
}

interface ShipmentForm {
  targetType: string;
  accountId: string;
  contactId: string;
  supplierName: string;
  salesUserId: string;
  shipDate: string;
  courierCompany: string;
  courierType: string;
  payer: string;
  courierFee: string;
  trackingNo: string;
  senderName: string;
  senderPhone: string;
  senderAddress: string;
  receiverName: string;
  receiverPhone: string;
  receiverAddress: string;
  destination: string;
  postcode: string;
  currency: string;
  fxRate: string;
  sampleFee: string;
  grossWeight: string;
  remark: string;
}

interface EditorItem extends SampleShipmentItemRow {
  key: string;
}

const EMPTY_FORM: ShipmentForm = {
  targetType: "customer",
  accountId: "",
  contactId: "",
  supplierName: "",
  salesUserId: "",
  shipDate: "",
  courierCompany: "",
  courierType: "",
  payer: "寄方月结",
  courierFee: "0",
  trackingNo: "",
  senderName: "",
  senderPhone: "",
  senderAddress: "",
  receiverName: "",
  receiverPhone: "",
  receiverAddress: "",
  destination: "",
  postcode: "",
  currency: "USD",
  fxRate: "1",
  sampleFee: "0",
  grossWeight: "",
  remark: "",
};

function newItem(): EditorItem {
  return {
    key: `item-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    sampleId: "",
    name: "",
    spec: "",
    qty: "1",
    unit: "个",
    unitPrice: "",
    remark: "",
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

export function SamplesClient({
  rows,
  filters,
  counts,
  total,
  page,
  pageSize,
  canWrite,
}: {
  rows: SampleRowView[];
  filters: SampleListFilters;
  counts: Record<string, number>;
  total: number;
  page: number;
  pageSize: number;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState(filters);
  const [busy, setBusy] = useState(false);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<ShipmentForm>(EMPTY_FORM);
  const [items, setItems] = useState<EditorItem[]>([]);
  const [options, setOptions] = useState<{
    accounts: SampleOptionAccount[];
    members: SampleOptionMember[];
    samples: SampleOptionItem[];
  }>({ accounts: [], members: [], samples: [] });

  const [confirm, setConfirm] = useState<{
    id: string;
    action: SampleShipmentAction | "delete" | "submit";
    title: string;
    description: string;
    danger?: boolean;
  } | null>(null);

  function pushQuery(next: SampleListFilters, nextPage = 1) {
    const params = new URLSearchParams();
    if (next.q.trim()) params.set("q", next.q.trim());
    if (next.status) params.set("status", next.status);
    if (next.target) params.set("target", next.target);
    if (nextPage > 1) params.set("page", String(nextPage));
    const query = params.toString();
    router.push(query ? `/crm/samples?${query}` : "/crm/samples");
  }

  async function openEditor(id: string | null) {
    setEditingId(id);
    setEditorOpen(true);
    setBusy(true);
    try {
      const [opts, detail] = await Promise.all([
        loadSampleOptions(),
        id ? loadSampleShipmentDetail(id) : Promise.resolve(null),
      ]);
      setOptions(opts);
      if (detail) {
        setForm({
          targetType: detail.targetType,
          accountId: detail.accountId,
          contactId: detail.contactId,
          supplierName: detail.supplierName,
          salesUserId: detail.salesUserId,
          shipDate: detail.shipDate,
          courierCompany: detail.courierCompany,
          courierType: detail.courierType,
          payer: detail.payer,
          courierFee: detail.courierFee,
          trackingNo: detail.trackingNo,
          senderName: detail.senderName,
          senderPhone: detail.senderPhone,
          senderAddress: detail.senderAddress,
          receiverName: detail.receiverName,
          receiverPhone: detail.receiverPhone,
          receiverAddress: detail.receiverAddress,
          destination: detail.destination,
          postcode: detail.postcode,
          currency: detail.currency,
          fxRate: detail.fxRate,
          sampleFee: detail.sampleFee,
          grossWeight: detail.grossWeight,
          remark: detail.remark,
        });
        setItems(
          detail.items.map((item, index) => ({
            ...item,
            key: `item-${index}-${item.id ?? Date.now()}`,
          })),
        );
      } else {
        setForm({ ...EMPTY_FORM, salesUserId: "" });
        setItems([newItem()]);
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : "加载失败", "error");
      setEditorOpen(false);
    } finally {
      setBusy(false);
    }
  }

  function updateItem(key: string, patch: Partial<EditorItem>) {
    setItems((current) => current.map((item) => (item.key === key ? { ...item, ...patch } : item)));
  }

  function pickSample(key: string, sampleId: string) {
    const hit = options.samples.find((item) => item.id === sampleId);
    updateItem(key, {
      sampleId,
      name: hit?.cnName ?? "",
      unit: hit ? hit.unit : "个",
    });
  }

  async function submit() {
    setBusy(true);
    const result = await saveSampleShipment({
      id: editingId ?? undefined,
      ...form,
      items: items.map((item) => ({
        id: item.id,
        sampleId: item.sampleId,
        name: item.name,
        spec: item.spec,
        qty: item.qty,
        unit: item.unit,
        unitPrice: item.unitPrice,
        remark: item.remark,
      })),
    });
    setBusy(false);
    toast(result.message, result.ok ? "success" : "error");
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
        ? await deleteSampleShipment(confirm.id)
        : confirm.action === "submit"
          ? await submitSampleShipmentApproval(confirm.id)
          : await updateSampleShipmentStatus(confirm.id, confirm.action);
    setBusy(false);
    toast(result.message, result.ok ? "success" : "error");
    setConfirm(null);
    if (result.ok) {
      router.refresh();
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const statusTabs: { key: string; label: string }[] = [
    { key: "", label: `全部(${Object.values(counts).reduce((sum, value) => sum + value, 0)})` },
    ...(
      [
        "requested",
        "pending_approval",
        "approved",
        "rejected",
        "preparing",
        "shipped",
        "received",
        "returned",
        "cancelled",
      ] as SampleShipmentStatus[]
    ).map((key) => ({ key, label: `${SAMPLE_STATUS_LABEL[key]}(${counts[key] ?? 0})` })),
  ];

  return (
    <section className={pageWrap}>
      <div className={headerRow}>
        <div>
          <h1 className={pageTitle}>样品寄样</h1>
          <p className={pageSubtitle}>
            登记给客户、给供应商与普通寄件；支持快递单号、费用与样品明细，状态可推进到寄出、签收与退回。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`${badge("muted")} tabular-nums`}>共 {total} 条</span>
          {canWrite ? (
            <button type="button" className={btnBlue} onClick={() => void openEditor(null)}>
              <Plus className="h-4 w-4" />
              新建寄样
            </button>
          ) : null}
        </div>
      </div>

      <div className="mt-4 flex max-w-full flex-wrap items-center gap-1 rounded-2xl bg-apple-canvas p-1 sm:flex-nowrap sm:overflow-x-auto sm:rounded-full [scrollbar-width:none]">
        {statusTabs.map((tab) => {
          const active = draft.status === tab.key;
          return (
            <button
              key={tab.key || "all"}
              type="button"
              className={`${active ? tabActive : tabIdle} whitespace-nowrap`}
              onClick={() => {
                const next = { ...draft, status: tab.key };
                setDraft(next);
                pushQuery(next);
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className={`${card} mt-2`}>
        <form
          className="flex flex-wrap items-end gap-2.5"
          onSubmit={(event) => {
            event.preventDefault();
            pushQuery(draft);
          }}
        >
          <label className="min-w-[220px] flex-1">
            <span className={fieldLabel}>关键字</span>
            <input
              className={input}
              value={draft.q}
              maxLength={80}
              placeholder="快递登记编号 / 快递单号 / 收件人 / 客户"
              onChange={(event) => setDraft((current) => ({ ...current, q: event.target.value }))}
            />
          </label>
          <label className="w-[160px]">
            <span className={fieldLabel}>寄样类型</span>
            <Select
              value={draft.target}
              onValueChange={(value) => setDraft((current) => ({ ...current, target: value }))}
              options={[
                { value: "", label: "全部类型" },
                ...(
                  Object.keys(SAMPLE_TARGET_LABEL) as SampleShipmentTarget[]
                ).map((key) => ({ value: key, label: SAMPLE_TARGET_LABEL[key] })),
              ]}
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
                const next = { q: "", status: "", target: "" };
                setDraft(next);
                router.push("/crm/samples");
              }}
            >
              重置
            </button>
          </div>
        </form>

        <div className="mt-3 min-w-0 overflow-x-auto">
          <table className="w-full min-w-[1100px] border-collapse">
              <thead>
                <tr className="border-b border-black/[0.06]">
                  <th className={TH}>快递登记编号</th>
                  <th className={TH}>寄出日期</th>
                  <th className={TH}>寄样类型</th>
                  <th className={TH}>客户 / 供应商</th>
                  <th className={TH}>收件人</th>
                  <th className={TH}>快递公司</th>
                  <th className={TH}>快递单号</th>
                  <th className={`${TH} text-right`}>快递费</th>
                  <th className={`${TH} text-right`}>样品费</th>
                  <th className={TH}>状态</th>
                  <th className={STICKY_HEAD}>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="px-3 py-10">
                      <EmptyState>暂无寄样记录</EmptyState>
                    </td>
                  </tr>
                ) : null}
                {rows.map((row) => (
                  <tr
                    key={row.id}
                    className="group border-b border-black/[0.04] last:border-0 transition-colors hover:bg-apple-hover-tint"
                  >
                    <td className={TD}>
                      <button
                        type="button"
                        className="text-[13px] font-semibold text-zinc-900 transition-colors hover:text-apple-blue"
                        onClick={() => void openEditor(row.id)}
                      >
                        {row.code}
                      </button>
                      {row.itemCount > 0 ? (
                        <span className="ml-1.5 text-[11px] text-zinc-400">{row.itemCount} 项</span>
                      ) : null}
                    </td>
                    <td className={TD}>{row.shipDate || "—"}</td>
                    <td className={TD}>{SAMPLE_TARGET_LABEL[row.targetType] ?? row.targetType}</td>
                    <td className={TD}>{row.accountName || row.supplierName || "—"}</td>
                    <td className={TD}>{row.receiverName || "—"}</td>
                    <td className={TD}>{row.courierCompany || "—"}</td>
                    <td className={TD}>{row.trackingNo || "—"}</td>
                    <td className={`${TD} text-right`}>{row.courierFee}</td>
                    <td className={`${TD} text-right`}>
                      {row.sampleFee} {row.currency}
                    </td>
                    <td className={TD}>
                      <span className={badge(sampleStatusTone(row.status))}>
                        {SAMPLE_STATUS_LABEL[row.status] ?? row.status}
                      </span>
                      {row.status === "rejected" && row.approvalNote ? (
                        <p
                          className="mt-1 max-w-[180px] truncate text-[11px] text-rose-600"
                          title={row.approvalNote}
                        >
                          {row.approvalNote}
                        </p>
                      ) : null}
                    </td>
                    <td className={STICKY_CELL}>
                      <div className="flex flex-wrap items-center justify-end gap-0.5">
                        {canWrite && ["requested", "preparing", "rejected"].includes(row.status) ? (
                          <button
                            type="button"
                            className={rowActionPrimary}
                            onClick={() => void openEditor(row.id)}
                          >
                            编辑
                          </button>
                        ) : null}
                        {canWrite && ["requested", "rejected"].includes(row.status) ? (
                          <button
                            type="button"
                            className={rowActionOk}
                            onClick={() =>
                              setConfirm({
                                id: row.id,
                                action: "submit",
                                title: "提交寄样审批",
                                description: `提交 ${row.code} 给上级审批？L1 提交将免审直接通过。`,
                              })
                            }
                          >
                            提交审批
                          </button>
                        ) : null}
                        {canWrite && ["approved", "preparing"].includes(row.status) ? (
                          <button
                            type="button"
                            className={rowActionOk}
                            onClick={() =>
                              setConfirm({
                                id: row.id,
                                action: "ship",
                                title: "标记寄出",
                                description: `确认将 ${row.code} 标记为已寄出？寄出日期为空时会自动填今天。`,
                              })
                            }
                          >
                            寄出
                          </button>
                        ) : null}
                        {row.status === "pending_approval" ? (
                          <span className="px-1 text-[11px] text-zinc-400">等待审批</span>
                        ) : null}
                        {canWrite && row.status === "shipped" ? (
                          <button
                            type="button"
                            className={rowActionOk}
                            onClick={() =>
                              setConfirm({
                                id: row.id,
                                action: "receive",
                                title: "登记签收",
                                description: `确认 ${row.code} 已被收件方签收？`,
                              })
                            }
                          >
                            签收
                          </button>
                        ) : null}
                        {canWrite && ["shipped", "received"].includes(row.status) ? (
                          <button
                            type="button"
                            className={rowAction}
                            onClick={() =>
                              setConfirm({
                                id: row.id,
                                action: "return",
                                title: "登记退回",
                                description: `确认 ${row.code} 的样品已退回？`,
                              })
                            }
                          >
                            退回
                          </button>
                        ) : null}
                        {canWrite &&
                        ["requested", "pending_approval", "approved", "rejected", "preparing"].includes(
                          row.status,
                        ) ? (
                          <button
                            type="button"
                            className={rowAction}
                            onClick={() =>
                              setConfirm({
                                id: row.id,
                                action: "cancel",
                                title: "作废寄样单",
                                description: `确定作废 ${row.code}？作废后仍可在列表中查看。`,
                                danger: true,
                              })
                            }
                          >
                            作废
                          </button>
                        ) : null}
                        {canWrite &&
                        ["requested", "preparing", "cancelled", "rejected"].includes(row.status) ? (
                          <button
                            type="button"
                            className={rowActionDanger}
                            onClick={() =>
                              setConfirm({
                                id: row.id,
                                action: "delete",
                                title: "删除寄样单",
                                description: `确定删除 ${row.code}？删除后不可恢复。`,
                                danger: true,
                              })
                            }
                          >
                            删除
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
        </div>

        <Pagination
          page={page}
          pageCount={totalPages}
          summary={`共 ${total} 条`}
          bordered
          className="mt-3"
          onPrev={() => pushQuery(filters, page - 1)}
          onNext={() => pushQuery(filters, page + 1)}
        />
      </div>

      <Modal
        open={editorOpen}
        title={editingId ? "编辑寄样单" : "新建寄样"}
        description={form.targetType ? SAMPLE_TARGET_LABEL[form.targetType as SampleShipmentTarget] : ""}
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
              {busy ? "保存中…" : "保存"}
            </button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <label>
            <span className={fieldLabel}>寄样类型</span>
            <Select
              value={form.targetType}
              onValueChange={(value) => setForm((current) => ({ ...current, targetType: value }))}
              options={(
                Object.keys(SAMPLE_TARGET_LABEL) as SampleShipmentTarget[]
              ).map((key) => ({ value: key, label: SAMPLE_TARGET_LABEL[key] }))}
            />
          </label>
          <label>
            <span className={fieldLabel}>客户</span>
            <Select
              value={form.accountId}
              onValueChange={(value) => setForm((current) => ({ ...current, accountId: value }))}
              options={[
                { value: "", label: "不关联客户" },
                ...options.accounts.map((account) => ({ value: account.id, label: account.name })),
              ]}
            />
          </label>
          <label>
            <span className={fieldLabel}>供应商名称</span>
            <input
              className={input}
              value={form.supplierName}
              maxLength={120}
              onChange={(event) =>
                setForm((current) => ({ ...current, supplierName: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>业务员</span>
            <Select
              value={form.salesUserId}
              onValueChange={(value) => setForm((current) => ({ ...current, salesUserId: value }))}
              options={[
                { value: "", label: "默认本人" },
                ...options.members.map((member) => ({ value: member.id, label: member.name })),
              ]}
            />
          </label>
          <label>
            <span className={fieldLabel}>寄出日期</span>
            <input
              type="date"
              className={input}
              value={form.shipDate}
              onChange={(event) =>
                setForm((current) => ({ ...current, shipDate: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>快递公司</span>
            <input
              className={input}
              value={form.courierCompany}
              maxLength={80}
              onChange={(event) =>
                setForm((current) => ({ ...current, courierCompany: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>快递类型</span>
            <input
              className={input}
              value={form.courierType}
              maxLength={40}
              placeholder="如 国际快递 / 国内快递"
              onChange={(event) =>
                setForm((current) => ({ ...current, courierType: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>快递单号</span>
            <input
              className={input}
              value={form.trackingNo}
              maxLength={80}
              onChange={(event) =>
                setForm((current) => ({ ...current, trackingNo: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>付款方式</span>
            <input
              className={input}
              value={form.payer}
              maxLength={40}
              onChange={(event) => setForm((current) => ({ ...current, payer: event.target.value }))}
            />
          </label>
          <label>
            <span className={fieldLabel}>快递费</span>
            <input
              className={input}
              value={form.courierFee}
              onChange={(event) =>
                setForm((current) => ({ ...current, courierFee: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>币种</span>
            <input
              className={input}
              value={form.currency}
              maxLength={3}
              onChange={(event) =>
                setForm((current) => ({ ...current, currency: event.target.value.toUpperCase() }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>汇率</span>
            <input
              className={input}
              value={form.fxRate}
              onChange={(event) => setForm((current) => ({ ...current, fxRate: event.target.value }))}
            />
          </label>
          <label>
            <span className={fieldLabel}>样品费（外币）</span>
            <input
              className={input}
              value={form.sampleFee}
              onChange={(event) =>
                setForm((current) => ({ ...current, sampleFee: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>重量（kg）</span>
            <input
              className={input}
              value={form.grossWeight}
              onChange={(event) =>
                setForm((current) => ({ ...current, grossWeight: event.target.value }))
              }
            />
          </label>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label>
            <span className={fieldLabel}>寄件人</span>
            <input
              className={input}
              value={form.senderName}
              maxLength={80}
              onChange={(event) =>
                setForm((current) => ({ ...current, senderName: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>寄件电话</span>
            <input
              className={input}
              value={form.senderPhone}
              maxLength={40}
              onChange={(event) =>
                setForm((current) => ({ ...current, senderPhone: event.target.value }))
              }
            />
          </label>
          <label className="sm:col-span-2">
            <span className={fieldLabel}>寄件地址</span>
            <input
              className={input}
              value={form.senderAddress}
              maxLength={300}
              onChange={(event) =>
                setForm((current) => ({ ...current, senderAddress: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>收件人</span>
            <input
              className={input}
              value={form.receiverName}
              maxLength={120}
              onChange={(event) =>
                setForm((current) => ({ ...current, receiverName: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>收件电话</span>
            <input
              className={input}
              value={form.receiverPhone}
              maxLength={40}
              onChange={(event) =>
                setForm((current) => ({ ...current, receiverPhone: event.target.value }))
              }
            />
          </label>
          <label className="sm:col-span-2">
            <span className={fieldLabel}>收件地址</span>
            <input
              className={input}
              value={form.receiverAddress}
              maxLength={300}
              onChange={(event) =>
                setForm((current) => ({ ...current, receiverAddress: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>目的地</span>
            <input
              className={input}
              value={form.destination}
              maxLength={120}
              onChange={(event) =>
                setForm((current) => ({ ...current, destination: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>邮编</span>
            <input
              className={input}
              value={form.postcode}
              maxLength={20}
              onChange={(event) =>
                setForm((current) => ({ ...current, postcode: event.target.value }))
              }
            />
          </label>
          <label className="sm:col-span-2">
            <span className={fieldLabel}>备注</span>
            <input
              className={input}
              value={form.remark}
              maxLength={500}
              onChange={(event) => setForm((current) => ({ ...current, remark: event.target.value }))}
            />
          </label>
        </div>

        <div className="mt-4">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[12px] font-semibold text-zinc-800">寄样明细</span>
            <button
              type="button"
              className={btnGhost}
              onClick={() => setItems((current) => [...current, newItem()])}
            >
              <Plus className="h-3.5 w-3.5" />
              添加明细
            </button>
          </div>
          <div className="min-w-0 overflow-x-auto rounded-xl border border-hairline">
            <table className="w-full min-w-[860px] border-collapse">
              <thead>
                <tr className="border-b border-black/[0.06] bg-apple-canvas/60">
                  <th className={TH}>样品</th>
                  <th className={TH}>品名</th>
                  <th className={TH}>规格</th>
                  <th className={TH}>数量</th>
                  <th className={TH}>单位</th>
                  <th className={TH}>单价</th>
                  <th className={TH}>备注</th>
                  <th className={TH} />
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.key} className="border-b border-black/[0.04] last:border-0">
                    <td className="px-2 py-1.5">
                      <Select
                        value={item.sampleId}
                        onValueChange={(value) => pickSample(item.key, value)}
                        options={[
                          { value: "", label: "手工填写" },
                          ...options.samples.map((sample) => ({
                            value: sample.id,
                            label: `${sample.code} ${sample.cnName}`,
                          })),
                        ]}
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        className={input}
                        value={item.name}
                        maxLength={200}
                        onChange={(event) => updateItem(item.key, { name: event.target.value })}
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        className={input}
                        value={item.spec}
                        maxLength={200}
                        onChange={(event) => updateItem(item.key, { spec: event.target.value })}
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        className={input}
                        value={item.qty}
                        onChange={(event) => updateItem(item.key, { qty: event.target.value })}
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        className={input}
                        value={item.unit}
                        maxLength={20}
                        onChange={(event) => updateItem(item.key, { unit: event.target.value })}
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        className={input}
                        value={item.unitPrice}
                        onChange={(event) => updateItem(item.key, { unitPrice: event.target.value })}
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        className={input}
                        value={item.remark}
                        maxLength={300}
                        onChange={(event) => updateItem(item.key, { remark: event.target.value })}
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <button
                        type="button"
                        aria-label="删除明细"
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 hover:bg-white hover:text-rose-600"
                        onClick={() =>
                          setItems((current) => current.filter((row) => row.key !== item.key))
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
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
