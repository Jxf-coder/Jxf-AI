"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Plus, Search } from "lucide-react";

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

import { deleteSample, saveSample } from "../actions";
import { loadSampleDetail, loadSampleOptions } from "../form-actions";
import {
  SAMPLE_SOURCE_LABEL,
  type SampleListItem,
  type SampleOptionAccount,
  type SampleSource,
} from "../types";

export interface InboundFilters {
  q: string;
  source: string;
  warehouse: string;
}

interface SampleForm {
  code: string;
  cnName: string;
  enName: string;
  spec: string;
  unit: string;
  warehouse: string;
  qtyOnHand: string;
  source: string;
  accountId: string;
  supplierName: string;
  barcode: string;
  unitPrice: string;
  currency: string;
  receivedAt: string;
  expiresAt: string;
  remark: string;
}

const EMPTY_FORM: SampleForm = {
  code: "",
  cnName: "",
  enName: "",
  spec: "",
  unit: "个",
  warehouse: "",
  qtyOnHand: "0",
  source: "customer",
  accountId: "",
  supplierName: "",
  barcode: "",
  unitPrice: "",
  currency: "CNY",
  receivedAt: "",
  expiresAt: "",
  remark: "",
};

const TH =
  "whitespace-nowrap px-3 py-2.5 text-left text-[10.5px] font-semibold uppercase tracking-[0.08em] text-zinc-400";
const TD = "whitespace-nowrap px-3 py-2.5 text-[12px] text-zinc-700 tabular-nums";
const STICKY_HEAD = `${TH} ${tableStickyTh} text-right`;
const STICKY_CELL =
  `${tableStickyTd} px-2 py-2`;
const rowAction =
  "whitespace-nowrap rounded-lg px-1.5 py-0.5 text-[12px] text-zinc-600 transition-colors hover:bg-apple-canvas hover:text-zinc-900";
const rowActionPrimary = `${rowAction} text-apple-blue hover:text-apple-blue`;
const rowActionDanger = `${rowAction} text-rose-600 hover:text-rose-700`;

export function InboundClient({
  samples,
  filters,
  warehouses,
  total,
  page,
  pageSize,
  canWrite,
}: {
  samples: SampleListItem[];
  filters: InboundFilters;
  warehouses: string[];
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
  const [form, setForm] = useState<SampleForm>(EMPTY_FORM);
  const [accounts, setAccounts] = useState<SampleOptionAccount[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<SampleListItem | null>(null);

  function pushQuery(next: InboundFilters, nextPage = 1) {
    const params = new URLSearchParams();
    if (next.q.trim()) params.set("q", next.q.trim());
    if (next.source) params.set("source", next.source);
    if (next.warehouse) params.set("warehouse", next.warehouse);
    if (nextPage > 1) params.set("page", String(nextPage));
    const query = params.toString();
    router.push(query ? `/crm/samples/inbound?${query}` : "/crm/samples/inbound");
  }

  async function openEditor(sample: SampleListItem | null) {
    setNotice(null);
    setEditingId(sample?.id ?? null);
    setEditorOpen(true);
    setBusy(true);
    try {
      const [options, detail] = await Promise.all([
        loadSampleOptions(),
        sample ? loadSampleDetail(sample.id) : Promise.resolve(null),
      ]);
      setAccounts(options.accounts);
      if (detail) {
        setForm({
          code: detail.code,
          cnName: detail.cnName,
          enName: detail.enName,
          spec: detail.spec,
          unit: detail.unit,
          warehouse: detail.warehouse,
          qtyOnHand: detail.qtyOnHand,
          source: detail.source,
          accountId: detail.accountId,
          supplierName: detail.supplierName,
          barcode: detail.barcode,
          unitPrice: detail.unitPrice,
          currency: detail.currency,
          receivedAt: detail.receivedAt,
          expiresAt: detail.expiresAt,
          remark: detail.remark,
        });
      } else {
        setForm(EMPTY_FORM);
      }
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "加载失败" });
      setEditorOpen(false);
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    setBusy(true);
    setNotice(null);
    const result = await saveSample({ id: editingId ?? undefined, ...form });
    setBusy(false);
    setNotice({ kind: result.ok ? "info" : "error", text: result.message });
    if (result.ok) {
      setEditorOpen(false);
      router.refresh();
    }
  }

  async function runDelete() {
    if (!deleteTarget) {
      return;
    }
    setBusy(true);
    const result = await deleteSample(deleteTarget.id);
    setBusy(false);
    setNotice({ kind: result.ok ? "info" : "error", text: result.message });
    setDeleteTarget(null);
    if (result.ok) {
      router.refresh();
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <section className={pageWrap}>
      <div className={headerRow}>
        <div>
          <h1 className={pageTitle}>来样登记 · 样品查询</h1>
          <p className={pageSubtitle}>
            维护样品的代码、中英文品名、规格、来源与库存数量；客户来样可关联客户，供应商来样可填写供应商。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`${badge("muted")} tabular-nums`}>共 {total} 条</span>
          {canWrite ? (
            <button type="button" className={btnBlue} onClick={() => void openEditor(null)}>
              <Plus className="h-4 w-4" />
              新增样品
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
          <label className="min-w-[220px] flex-1">
            <span className={fieldLabel}>样品代码 / 名称</span>
            <input
              className={input}
              value={draft.q}
              maxLength={80}
              placeholder="支持中文品名、英文名称与条码"
              onChange={(event) => setDraft((current) => ({ ...current, q: event.target.value }))}
            />
          </label>
          <label className="w-[150px]">
            <span className={fieldLabel}>样品来源</span>
            <Select
              value={draft.source}
              onValueChange={(value) => setDraft((current) => ({ ...current, source: value }))}
              options={[
                { value: "", label: "全部来源" },
                ...(Object.keys(SAMPLE_SOURCE_LABEL) as SampleSource[]).map((key) => ({
                  value: key,
                  label: SAMPLE_SOURCE_LABEL[key],
                })),
              ]}
            />
          </label>
          <label className="w-[150px]">
            <span className={fieldLabel}>仓库</span>
            <Select
              value={draft.warehouse}
              onValueChange={(value) => setDraft((current) => ({ ...current, warehouse: value }))}
              options={[
                { value: "", label: "全部仓库" },
                ...warehouses.map((warehouse) => ({ value: warehouse, label: warehouse })),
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
                const next = { q: "", source: "", warehouse: "" };
                setDraft(next);
                router.push("/crm/samples/inbound");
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
          <table className="w-full min-w-[1100px] border-collapse">
              <thead>
                <tr className="border-b border-black/[0.06]">
                  <th className={TH}>样品代码</th>
                  <th className={TH}>中文品名</th>
                  <th className={TH}>英文名称</th>
                  <th className={TH}>来源</th>
                  <th className={TH}>客户 / 供应商</th>
                  <th className={TH}>规格</th>
                  <th className={TH}>单位</th>
                  <th className={TH}>仓库</th>
                  <th className={`${TH} text-right`}>库存数量</th>
                  <th className={TH}>来样时间</th>
                  <th className={TH}>到期时间</th>
                  <th className={STICKY_HEAD}>操作</th>
                </tr>
              </thead>
              <tbody>
                {samples.length === 0 ? (
                  <tr>
                    <td colSpan={12} className="px-3 py-10">
                      <div className={emptyState}>暂无样品记录，先登记一条来样。</div>
                    </td>
                  </tr>
                ) : null}
                {samples.map((sample) => (
                  <tr
                    key={sample.id}
                    className="group border-b border-black/[0.04] last:border-0 transition-colors hover:bg-apple-hover-tint"
                  >
                    <td className={TD}>
                      {canWrite ? (
                        <button
                          type="button"
                          className="text-[13px] font-semibold text-zinc-900 transition-colors hover:text-apple-blue"
                          onClick={() => void openEditor(sample)}
                        >
                          {sample.code}
                        </button>
                      ) : (
                        <span className="text-[13px] font-semibold text-zinc-900">{sample.code}</span>
                      )}
                    </td>
                    <td className={TD}>{sample.cnName}</td>
                    <td className={TD}>{sample.enName || "—"}</td>
                    <td className={TD}>
                      <span className={badge("muted")}>
                        {SAMPLE_SOURCE_LABEL[sample.source] ?? sample.source}
                      </span>
                    </td>
                    <td className={TD}>{sample.accountName || sample.supplierName || "—"}</td>
                    <td className={TD}>{sample.spec || "—"}</td>
                    <td className={TD}>{sample.unit}</td>
                    <td className={TD}>{sample.warehouse || "—"}</td>
                    <td className={`${TD} text-right font-medium text-zinc-900`}>{sample.qtyOnHand}</td>
                    <td className={TD}>{sample.receivedAt || "—"}</td>
                    <td className={TD}>{sample.expiresAt || "—"}</td>
                    <td className={STICKY_CELL}>
                      <div className="flex items-center justify-end gap-0.5">
                        {canWrite ? (
                          <>
                            <button
                              type="button"
                              className={rowActionPrimary}
                              onClick={() => void openEditor(sample)}
                            >
                              编辑
                            </button>
                            <button
                              type="button"
                              className={rowActionDanger}
                              onClick={() => setDeleteTarget(sample)}
                            >
                              删除
                            </button>
                          </>
                        ) : (
                          <span className="px-2 text-[12px] text-zinc-400">只读</span>
                        )}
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
        title={editingId ? "编辑样品" : "新增样品"}
        description="代码留空时按编号规则自动生成"
        pending={busy}
        wide={false}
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
        <div className="grid gap-3 sm:grid-cols-2">
          <label>
            <span className={fieldLabel}>样品代码</span>
            <input
              className={input}
              value={form.code}
              maxLength={48}
              placeholder="留空自动生成"
              onChange={(event) => setForm((current) => ({ ...current, code: event.target.value }))}
            />
          </label>
          <label>
            <span className={fieldLabel}>中文品名</span>
            <input
              className={input}
              value={form.cnName}
              maxLength={120}
              onChange={(event) => setForm((current) => ({ ...current, cnName: event.target.value }))}
            />
          </label>
          <label>
            <span className={fieldLabel}>英文名称</span>
            <input
              className={input}
              value={form.enName}
              maxLength={120}
              onChange={(event) => setForm((current) => ({ ...current, enName: event.target.value }))}
            />
          </label>
          <label>
            <span className={fieldLabel}>规格</span>
            <input
              className={input}
              value={form.spec}
              maxLength={200}
              onChange={(event) => setForm((current) => ({ ...current, spec: event.target.value }))}
            />
          </label>
          <label>
            <span className={fieldLabel}>样品来源</span>
            <Select
              value={form.source}
              onValueChange={(value) => setForm((current) => ({ ...current, source: value }))}
              options={(
                Object.keys(SAMPLE_SOURCE_LABEL) as SampleSource[]
              ).map((key) => ({ value: key, label: SAMPLE_SOURCE_LABEL[key] }))}
            />
          </label>
          <label>
            <span className={fieldLabel}>客户</span>
            <Select
              value={form.accountId}
              onValueChange={(value) => setForm((current) => ({ ...current, accountId: value }))}
              options={[
                { value: "", label: "不关联客户" },
                ...accounts.map((account) => ({ value: account.id, label: account.name })),
              ]}
            />
          </label>
          <label>
            <span className={fieldLabel}>供应商</span>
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
            <span className={fieldLabel}>条码</span>
            <input
              className={input}
              value={form.barcode}
              maxLength={60}
              onChange={(event) => setForm((current) => ({ ...current, barcode: event.target.value }))}
            />
          </label>
          <label>
            <span className={fieldLabel}>单位</span>
            <input
              className={input}
              value={form.unit}
              maxLength={20}
              onChange={(event) => setForm((current) => ({ ...current, unit: event.target.value }))}
            />
          </label>
          <label>
            <span className={fieldLabel}>仓库</span>
            <input
              className={input}
              value={form.warehouse}
              maxLength={60}
              onChange={(event) =>
                setForm((current) => ({ ...current, warehouse: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>库存数量</span>
            <input
              className={input}
              value={form.qtyOnHand}
              onChange={(event) =>
                setForm((current) => ({ ...current, qtyOnHand: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>单价</span>
            <input
              className={input}
              value={form.unitPrice}
              onChange={(event) =>
                setForm((current) => ({ ...current, unitPrice: event.target.value }))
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
            <span className={fieldLabel}>来样时间</span>
            <input
              type="date"
              className={input}
              value={form.receivedAt}
              onChange={(event) =>
                setForm((current) => ({ ...current, receivedAt: event.target.value }))
              }
            />
          </label>
          <label>
            <span className={fieldLabel}>到期时间</span>
            <input
              type="date"
              className={input}
              value={form.expiresAt}
              onChange={(event) =>
                setForm((current) => ({ ...current, expiresAt: event.target.value }))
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
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除样品"
        description={`确定删除样品 ${deleteTarget?.code ?? ""}？已确认出库的样品需要先归还。`}
        danger
        pending={busy}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void runDelete()}
      />
    </section>
  );
}
