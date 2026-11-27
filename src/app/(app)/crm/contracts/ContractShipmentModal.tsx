"use client";

import { useEffect, useState, useTransition } from "react";

import { PackageCheck, Ship, Trash2 } from "lucide-react";

import { btnBlue, btnGhost, fieldLabel, input, meta } from "@/components/knowledge/tokens";
import { Modal } from "@/components/ui/modal";
import { SkeletonGroup } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";

import { createContractShipment, deleteContractShipment } from "./actions";
import { loadContractDetail } from "./form-actions";
import type { ContractDetail } from "./types";

const EXECUTION_LABEL: Record<string, string> = {
  not_started: "未执行",
  partial: "部分出运",
  completed: "出运完成",
};

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export function ContractShipmentModal({
  open,
  contractId,
  contractCode,
  onClose,
  onSaved,
}: {
  open: boolean;
  contractId: string;
  contractCode: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [loading, setLoading] = useState(false);
  const [detail, setDetail] = useState<ContractDetail | null>(null);
  const [invoiceNo, setInvoiceNo] = useState("");
  const [shipDate, setShipDate] = useState(today);
  const [transportMode, setTransportMode] = useState("");
  const [portLoading, setPortLoading] = useState("");
  const [portDestination, setPortDestination] = useState("");
  const [blNo, setBlNo] = useState("");
  const [documentsNote, setDocumentsNote] = useState("");
  const [remark, setRemark] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [cartons, setCartons] = useState<
    Record<string, { single: string; double: string; bulk: string; net: string; gross: string }>
  >({});

  function updateCarton(
    contractItemId: string,
    field: "single" | "double" | "bulk" | "net" | "gross",
    value: string,
  ) {
    setCartons((current) => ({
      ...current,
      [contractItemId]: {
        single: current[contractItemId]?.single ?? "",
        double: current[contractItemId]?.double ?? "",
        bulk: current[contractItemId]?.bulk ?? "",
        net: current[contractItemId]?.net ?? "",
        gross: current[contractItemId]?.gross ?? "",
        [field]: value,
      },
    }));
  }

  async function reload() {
    const loaded = await loadContractDetail(contractId);
    setDetail(loaded);
    if (loaded) {
      setTransportMode((current) => current || loaded.transportMode);
      setPortLoading((current) => current || loaded.portLoading);
      setPortDestination((current) => current || loaded.portDestination);
    }
  }

  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    setInvoiceNo("");
    setShipDate(today());
    setBlNo("");
    setDocumentsNote("");
    setRemark("");
    setQuantities({});
    setAmounts({});
    setCartons({});
    (async () => {
      try {
        const loaded = await loadContractDetail(contractId);
        if (!cancelled) {
          setDetail(loaded);
          setTransportMode(loaded?.transportMode ?? "");
          setPortLoading(loaded?.portLoading ?? "");
          setPortDestination(loaded?.portDestination ?? "");
        }
      } catch (error) {
        if (!cancelled) {
          toast(error instanceof Error ? error.message : "加载合同失败", "error");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, contractId]);

  function submit() {
    const items = Object.entries(quantities)
      .filter(([, qty]) => qty.trim() && Number(qty) > 0)
      .map(([contractItemId, qty]) => ({
        contractItemId,
        qty,
        amount: amounts[contractItemId] ?? "",
        carton20ftSingle: cartons[contractItemId]?.single ?? "",
        carton20ftDouble: cartons[contractItemId]?.double ?? "",
        carton20ftBulk: cartons[contractItemId]?.bulk ?? "",
        cartonNetWeight: cartons[contractItemId]?.net ?? "",
        cartonGrossWeight: cartons[contractItemId]?.gross ?? "",
        remark: "",
      }));
    if (items.length === 0) {
      toast("请至少填写一条出货数量", "error");
      return;
    }
    startTransition(async () => {
      const result = await createContractShipment({
        contractId,
        invoiceNo,
        shipDate,
        transportMode,
        portLoading,
        portDestination,
        blNo,
        documentsNote,
        remark,
        items,
      });
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      toast(result.message);
      setQuantities({});
      setAmounts({});
      await reload();
      onSaved();
    });
  }

  function removeShipment(shipmentId: string) {
    startTransition(async () => {
      const result = await deleteContractShipment(shipmentId);
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        await reload();
        onSaved();
      }
    });
  }

  const items = detail?.items.filter((item) => Number(item.remainingQty) > 0) ?? [];

  return (
    <Modal
      open={open}
      title={`出货登记 · ${contractCode}`}
      description={
        detail
          ? `执行状态：${EXECUTION_LABEL[detail.executionStatus] ?? detail.executionStatus}`
          : "加载合同明细中"
      }
      onClose={onClose}
      pending={pending}
      wide
      footer={
        <>
          <button type="button" className={btnGhost} onClick={onClose} disabled={pending}>
            关闭
          </button>
          <button type="button" className={btnBlue} onClick={submit} disabled={pending || loading || !detail}>
            <Ship className="h-4 w-4" />
            {pending ? "提交中…" : "登记出货"}
          </button>
        </>
      }
    >
      {loading ? (
        <SkeletonGroup label="正在加载合同" className="space-y-2">
          {Array.from({ length: 5 }).map((_, index) => (
            <span key={index} className="block h-10 rounded-xl bg-black/[0.05]" />
          ))}
        </SkeletonGroup>
      ) : !detail ? (
        <p className="text-[12px] text-zinc-500">合同不存在或你无权查看。</p>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label>
              <span className={fieldLabel}>发票号</span>
              <input className={input} maxLength={60} value={invoiceNo} onChange={(event) => setInvoiceNo(event.target.value)} />
            </label>
            <label>
              <span className={fieldLabel}>出货日期 *</span>
              <input type="date" className={input} value={shipDate} onChange={(event) => setShipDate(event.target.value)} />
            </label>
            <label>
              <span className={fieldLabel}>运输方式</span>
              <input className={input} maxLength={40} value={transportMode} onChange={(event) => setTransportMode(event.target.value)} />
            </label>
            <label>
              <span className={fieldLabel}>提单号</span>
              <input className={input} maxLength={120} value={blNo} onChange={(event) => setBlNo(event.target.value)} />
            </label>
            <label>
              <span className={fieldLabel}>装运港</span>
              <input className={input} maxLength={120} value={portLoading} onChange={(event) => setPortLoading(event.target.value)} />
            </label>
            <label>
              <span className={fieldLabel}>目的港</span>
              <input className={input} maxLength={120} value={portDestination} onChange={(event) => setPortDestination(event.target.value)} />
            </label>
            <label className="sm:col-span-2">
              <span className={fieldLabel}>单据说明</span>
              <input className={input} maxLength={500} value={documentsNote} onChange={(event) => setDocumentsNote(event.target.value)} />
            </label>
            <label className="sm:col-span-2">
              <span className={fieldLabel}>备注</span>
              <input className={input} maxLength={500} value={remark} onChange={(event) => setRemark(event.target.value)} />
            </label>
          </div>

          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-[13px] font-semibold text-zinc-900">待出货明细</h3>
              <span className={meta}>{items.length} 行可出</span>
            </div>
            <div className="mt-2 overflow-x-auto rounded-xl border border-black/[0.06]">
              <table className="w-full min-w-[1120px] table-fixed border-collapse text-[12px]">
                <thead>
                  <tr className="bg-apple-canvas text-left text-zinc-500">
                    <th className="w-10 px-2 py-2 font-medium">#</th>
                    <th className="px-2 py-2 font-medium">产品 / 规格</th>
                    <th className="w-20 px-2 py-2 text-right font-medium">合同数量</th>
                    <th className="w-20 px-2 py-2 text-right font-medium">未出数量</th>
                    <th className="w-24 px-2 py-2 text-right font-medium">本次出货</th>
                    <th className="w-28 px-2 py-2 text-right font-medium">本次金额</th>
                    <th className="w-20 px-2 py-2 text-center font-medium">20'FT*1</th>
                    <th className="w-20 px-2 py-2 text-center font-medium">20'FT*2</th>
                    <th className="w-20 px-2 py-2 text-center font-medium">20'不打托</th>
                    <th className="w-36 px-2 py-2 text-center font-medium">单箱净重 / 毛重</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item, index) => (
                    <tr key={item.id} className="border-t border-black/[0.04]">
                      <td className="px-2 py-1.5 text-zinc-400">{index + 1}</td>
                      <td className="px-2 py-1.5">
                        <span className="block truncate font-medium text-zinc-900">
                          {item.productCode || "—"} · {item.nameCn || "—"}
                        </span>
                        <span className="block truncate text-[11px] text-zinc-400">
                          {[item.specCn, item.unit].filter(Boolean).join(" · ")}
                        </span>
                      </td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{item.qty}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{item.remainingQty}</td>
                      <td className="px-2 py-1.5">
                        <input
                          className={`${input} h-8 text-right`}
                          inputMode="decimal"
                          value={quantities[item.id] ?? ""}
                          onChange={(event) =>
                            setQuantities((current) => ({ ...current, [item.id]: event.target.value }))
                          }
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          className={`${input} h-8 text-right`}
                          inputMode="decimal"
                          placeholder="按单价计算"
                          value={amounts[item.id] ?? ""}
                          onChange={(event) =>
                            setAmounts((current) => ({ ...current, [item.id]: event.target.value }))
                          }
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          className={`${input} h-8 text-right`}
                          inputMode="numeric"
                          value={cartons[item.id]?.single ?? ""}
                          onChange={(event) => updateCarton(item.id, "single", event.target.value)}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          className={`${input} h-8 text-right`}
                          inputMode="numeric"
                          value={cartons[item.id]?.double ?? ""}
                          onChange={(event) => updateCarton(item.id, "double", event.target.value)}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          className={`${input} h-8 text-right`}
                          inputMode="numeric"
                          value={cartons[item.id]?.bulk ?? ""}
                          onChange={(event) => updateCarton(item.id, "bulk", event.target.value)}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <div className="flex gap-1">
                          <input
                            className={`${input} h-8 text-right`}
                            inputMode="decimal"
                            placeholder="净重"
                            value={cartons[item.id]?.net ?? ""}
                            onChange={(event) => updateCarton(item.id, "net", event.target.value)}
                          />
                          <input
                            className={`${input} h-8 text-right`}
                            inputMode="decimal"
                            placeholder="毛重"
                            value={cartons[item.id]?.gross ?? ""}
                            onChange={(event) => updateCarton(item.id, "gross", event.target.value)}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                  {items.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="px-2 py-6 text-center text-zinc-400">
                        全部明细已出运完成。
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>

          <div>
            <div className="flex items-center gap-2">
              <PackageCheck className="h-4 w-4 text-zinc-400" />
              <h3 className="text-[13px] font-semibold text-zinc-900">出货记录</h3>
              <span className={meta}>{detail.shipments.length} 条</span>
            </div>
            <ul className="mt-2 space-y-2">
              {detail.shipments.map((shipment) => (
                <li key={shipment.id} className="rounded-xl border border-black/[0.06] px-3 py-2.5">
                  <div className="flex flex-wrap items-center gap-2 text-[12px]">
                    <span className="font-semibold text-zinc-900">{shipment.shipDate}</span>
                    {shipment.invoiceNo ? <span className="text-zinc-600">发票 {shipment.invoiceNo}</span> : null}
                    {shipment.blNo ? <span className="text-zinc-600">提单 {shipment.blNo}</span> : null}
                    <span className={`${meta} ml-auto`}>
                      {shipment.items.length} 行 ·{" "}
                      {shipment.items.map((item) => `${item.productCode || item.nameCn} × ${item.qty}`).join("；")}
                    </span>
                    <button
                      type="button"
                      className="rounded-lg p-1 text-rose-500 transition-colors hover:bg-rose-50 disabled:opacity-40"
                      disabled={pending}
                      aria-label="删除出货记录"
                      onClick={() => removeShipment(shipment.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              ))}
              {detail.shipments.length === 0 ? (
                <li className="rounded-xl bg-apple-canvas px-3 py-3 text-[12px] text-zinc-500">
                  还没有出货记录。填写上方数量后点「登记出货」。
                </li>
              ) : null}
            </ul>
          </div>
        </div>
      )}
    </Modal>
  );
}
