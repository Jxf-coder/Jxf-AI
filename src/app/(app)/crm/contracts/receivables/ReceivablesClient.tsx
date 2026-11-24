"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { BadgeDollarSign } from "lucide-react";

import { Modal } from "@/components/ui/modal";
import { toast } from "@/components/ui/toast";
import {
  badge,
  btnBlue,
  btnGhost,
  card,
  emptyState,
  meta,
  pageSubtitle,
  pageTitle,
  pageWrap,
  type Tone,
} from "@/components/knowledge/tokens";
import { tableStickyTd, tableStickyTh } from "@/components/knowledge/tokens";

import { registerReceivablePayment } from "../actions";

export interface ReceivableRow {
  id: string;
  invoiceNo: string;
  invoiceDate: string;
  contractCode: string;
  accountName: string;
  country: string;
  currency: string;
  amount: string;
  receivedAmount: string;
  status: string;
  exporter: string;
  paymentTerm: string;
  salesName: string;
}

const STATUS_META: Record<string, { label: string; tone: Tone }> = {
  open: { label: "未收款", tone: "warn" },
  partial: { label: "部分收款", tone: "warn" },
  paid: { label: "已收清", tone: "ok" },
  overdue: { label: "已逾期", tone: "error" },
};

const TH =
  "whitespace-nowrap px-3 py-2.5 text-left text-[10.5px] font-semibold uppercase tracking-[0.08em] text-zinc-400";
const TD = "truncate px-3 py-2.5 text-[12px] text-zinc-700 tabular-nums";
const STICKY_HEAD = `${TH} ${tableStickyTh} text-right`;
const STICKY_CELL =
  `${tableStickyTd} px-2 py-2`;
const field =
  "w-full rounded-2xl border-0 bg-apple-canvas px-3.5 py-2.5 text-[13px] text-zinc-900 outline-none transition-all duration-200 placeholder:text-zinc-400 focus:bg-white focus:ring-2 focus:ring-apple-blue/20";

function money(value: string): string {
  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? parsed.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : "0.00";
}

export function ReceivablesClient({
  rows,
  filters,
  canWrite,
  total,
  totalReceivable,
  totalReceived,
  page,
  pageCount,
}: {
  rows: ReceivableRow[];
  filters: {
    invoiceNo: string;
    contractCode: string;
    account: string;
    currency: string;
    status: string;
    dateFrom: string;
    dateTo: string;
  };
  canWrite: boolean;
  /** 全部筛选结果的总笔数与合计金额（不受分页影响） */
  total: number;
  totalReceivable: number;
  totalReceived: number;
  page: number;
  pageCount: number;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [target, setTarget] = useState<ReceivableRow | null>(null);
  const [amount, setAmount] = useState("");
  const [paidAt, setPaidAt] = useState(() => new Date().toISOString().slice(0, 10));
  const [method, setMethod] = useState("");
  const [note, setNote] = useState("");

  function openPayment(row: ReceivableRow) {
    setTarget(row);
    const outstanding = Math.max(Number(row.amount) - Number(row.receivedAmount), 0);
    setAmount(outstanding > 0 ? outstanding.toFixed(2) : "");
    setPaidAt(new Date().toISOString().slice(0, 10));
    setMethod("");
    setNote("");
  }

  function submitPayment() {
    if (!target) {
      return;
    }
    startTransition(async () => {
      const result = await registerReceivablePayment(target.id, { amount, paidAt, method, note });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setTarget(null);
        router.refresh();
      }
    });
  }

  /** 保留筛选条件的分页链接 */
  function pageHref(nextPage: number): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) {
      if (value) params.set(key, value);
    }
    if (nextPage > 1) params.set("page", String(nextPage));
    const query = params.toString();
    return query ? `/crm/contracts/receivables?${query}` : "/crm/contracts/receivables";
  }

  return (
    <section className={pageWrap}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className={pageTitle}>应收款查询</h1>
          <p className={pageSubtitle}>按出货发票汇总应收、已收与未收金额；回款登记需要应收写入权限。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`${badge("muted")} tabular-nums`}>共 {total} 笔</span>
          <span className={`${badge("warn")} tabular-nums`}>应收 {money(String(totalReceivable))}</span>
          <span className={`${badge("ok")} tabular-nums`}>已收 {money(String(totalReceived))}</span>
        </div>
      </div>

      <form method="get" className={`${card} mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-6`}>
        {[
          { name: "invoiceNo", label: "发票号", value: filters.invoiceNo },
          { name: "contractCode", label: "合同号", value: filters.contractCode },
          { name: "account", label: "客户名称", value: filters.account },
          { name: "currency", label: "币种", value: filters.currency },
        ].map((item) => (
          <label key={item.name} className="text-[11px] text-zinc-500">
            {item.label}
            <input name={item.name} defaultValue={item.value} className={`${field} mt-1`} maxLength={80} />
          </label>
        ))}
        <label className="text-[11px] text-zinc-500">
          出货日期从
          <input type="date" name="dateFrom" defaultValue={filters.dateFrom} className={`${field} mt-1`} />
        </label>
        <label className="text-[11px] text-zinc-500">
          出货日期至
          <input type="date" name="dateTo" defaultValue={filters.dateTo} className={`${field} mt-1`} />
        </label>
        <label className="text-[11px] text-zinc-500">
          收汇状态
          <select name="status" defaultValue={filters.status} className={`${field} mt-1`}>
            <option value="">全部</option>
            <option value="open">未收款</option>
            <option value="partial">部分收款</option>
            <option value="paid">已收清</option>
            <option value="overdue">已逾期</option>
          </select>
        </label>
        <div className="flex flex-wrap items-end justify-end gap-2 sm:col-span-2 lg:col-span-5">
          <button type="submit" className={btnBlue}>
            查询
          </button>
          <a href="/crm/contracts/receivables" className={btnGhost}>
            重置
          </a>
        </div>
      </form>

      <section className={`${card} mt-3`}>
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full min-w-[1300px] table-fixed border-collapse">
              <thead>
                <tr className="border-b border-black/[0.06]">
                  <th className={`${TH} w-[130px]`}>出口公司</th>
                  <th className={`${TH} w-[120px]`}>发票号</th>
                  <th className={`${TH} w-[150px]`}>合同号</th>
                  <th className={TH}>客户名称</th>
                  <th className={`${TH} w-[80px]`}>国家</th>
                  <th className={`${TH} w-[110px]`}>付款方式</th>
                  <th className={`${TH} w-[100px]`}>出货日期</th>
                  <th className={`${TH} w-[60px]`}>币种</th>
                  <th className={`${TH} w-[110px]`}>应收金额</th>
                  <th className={`${TH} w-[110px]`}>已收金额</th>
                  <th className={`${TH} w-[110px]`}>未收金额</th>
                  <th className={`${TH} w-[90px]`}>状态</th>
                  <th className={`${TH} w-[90px]`}>业务员</th>
                  <th className={STICKY_HEAD}>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={14} className="px-3 py-10">
                      <div className={emptyState}>没有符合条件的应收记录。</div>
                    </td>
                  </tr>
                ) : null}
                {rows.map((row) => {
                  const outstanding = Math.max(Number(row.amount) - Number(row.receivedAmount), 0);
                  const meta = STATUS_META[row.status] ?? { label: row.status, tone: "muted" as Tone };
                  return (
                    <tr
                      key={row.id}
                      className="group border-b border-black/[0.04] last:border-0 transition-colors hover:bg-apple-hover-tint"
                    >
                      <td className={TD} title={row.exporter}>{row.exporter || "—"}</td>
                      <td className={TD}>{row.invoiceNo || "—"}</td>
                      <td className={`${TD} font-medium text-zinc-900`}>{row.contractCode}</td>
                      <td className={TD} title={row.accountName}>{row.accountName || "—"}</td>
                      <td className={TD}>{row.country || "—"}</td>
                      <td className={TD}>{row.paymentTerm || "—"}</td>
                      <td className={TD}>{row.invoiceDate || "—"}</td>
                      <td className={TD}>{row.currency}</td>
                      <td className={TD}>{money(row.amount)}</td>
                      <td className={TD}>{money(row.receivedAmount)}</td>
                      <td className={`${TD} text-rose-600`}>{money(String(outstanding))}</td>
                      <td className={TD}><span className={badge(meta.tone)}>{meta.label}</span></td>
                      <td className={TD}>{row.salesName || "—"}</td>
                      <td className={STICKY_CELL}>
                        {canWrite && outstanding > 0 ? (
                          <div className="flex justify-end">
                            <button type="button" className={btnGhost} onClick={() => openPayment(row)}>
                              <BadgeDollarSign className="h-3.5 w-3.5" />
                              登记回款
                            </button>
                          </div>
                        ) : (
                          <span className="block text-right text-[11px] text-zinc-400">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-black/[0.04] pt-3">
          <span className={`${meta} tabular-nums`}>
            共 {total} 笔 · 第 {page} / {pageCount} 页
          </span>
          <div className="flex items-center gap-2">
            {page > 1 ? (
              <a className={btnGhost} href={pageHref(page - 1)}>
                上一页
              </a>
            ) : (
              <span className={`${btnGhost} cursor-not-allowed opacity-40`} aria-disabled>
                上一页
              </span>
            )}
            {page < pageCount ? (
              <a className={btnGhost} href={pageHref(page + 1)}>
                下一页
              </a>
            ) : (
              <span className={`${btnGhost} cursor-not-allowed opacity-40`} aria-disabled>
                下一页
              </span>
            )}
          </div>
        </div>
      </section>

      <Modal
        open={target !== null}
        title={`登记回款 · ${target?.invoiceNo || target?.contractCode || ""}`}
        description={
          target
            ? `应收 ${target.currency} ${money(target.amount)}，已收 ${money(target.receivedAmount)}`
            : ""
        }
        onClose={() => {
          if (!pending) setTarget(null);
        }}
        pending={pending}
        footer={
          <>
            <button type="button" className={btnGhost} onClick={() => setTarget(null)} disabled={pending}>
              取消
            </button>
            <button type="button" className={btnBlue} onClick={submitPayment} disabled={pending || !amount}>
              {pending ? "提交中…" : "确认回款"}
            </button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-[11px] text-zinc-500">
            回款金额
            <input
              className={`${field} mt-1`}
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </label>
          <label className="text-[11px] text-zinc-500">
            回款日期
            <input type="date" className={`${field} mt-1`} value={paidAt} onChange={(event) => setPaidAt(event.target.value)} />
          </label>
          <label className="text-[11px] text-zinc-500">
            回款方式
            <input className={`${field} mt-1`} maxLength={40} value={method} onChange={(event) => setMethod(event.target.value)} />
          </label>
          <label className="text-[11px] text-zinc-500 sm:col-span-2">
            备注
            <input className={`${field} mt-1`} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
          </label>
        </div>
      </Modal>
    </section>
  );
}
