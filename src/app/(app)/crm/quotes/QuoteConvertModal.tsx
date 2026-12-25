"use client";

import { useEffect, useState, useTransition } from "react";

import { AlertTriangle, FileSignature } from "lucide-react";

import { btnBlue, btnGhost, fieldLabel, input, meta } from "@/components/knowledge/tokens";
import { Modal } from "@/components/ui/modal";
import { toast } from "@/components/ui/toast";
import {
  firstTierPrice,
  tierSummary,
  type QuotePriceTier,
} from "@/lib/crm/quote-tiers";

import { convertQuoteToContract, type QuoteConvertOverride } from "./actions";
import { loadQuoteDetail } from "./form-actions";

interface DraftLine {
  itemId: string;
  name: string;
  spec: string;
  unit: string;
  quoteQty: string;
  quoteUnitPrice: string;
  tiers: QuotePriceTier[];
  qty: string;
  unitPrice: string;
}

function toNumber(value: string): number | null {
  const raw = value.trim();
  if (!raw) {
    return null;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 数据库 numeric 文本带尾零（如 5000.000），展示时还原为简洁数字 */
function cleanNumber(value: string): string {
  const parsed = toNumber(value);
  return parsed === null ? value : String(parsed);
}

/** 按最终数量匹配阶梯价；没有命中档位时返回 null，保留用户手填的单价 */
function matchTierPrice(tiers: QuotePriceTier[], qty: string): string | null {
  const amount = toNumber(qty);
  if (amount === null) {
    return null;
  }
  const hit = [...tiers]
    .map((tier) => ({
      tier,
      min: toNumber(tier.minQty),
      max: tier.maxQty.trim() ? toNumber(tier.maxQty) : null,
    }))
    .sort((a, b) => (a.min ?? Number.MAX_SAFE_INTEGER) - (b.min ?? Number.MAX_SAFE_INTEGER))
    .find(
      (item) =>
        item.min !== null && item.min <= amount && (item.max === null || item.max >= amount),
    );
  const price = hit?.tier.unitPrice.trim() ?? "";
  return price ? cleanNumber(price) : null;
}

function todayText(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

export function QuoteConvertModal({
  open,
  quoteId,
  quoteCode,
  validUntil,
  onClose,
  onConverted,
}: {
  open: boolean;
  quoteId: string;
  quoteCode: string;
  validUntil: string;
  onClose: () => void;
  onConverted: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [loading, setLoading] = useState(false);
  const [currency, setCurrency] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [error, setError] = useState("");

  const expired = Boolean(validUntil) && validUntil < todayText();

  useEffect(() => {
    if (!open || !quoteId) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    setLines([]);
    setCurrency("");
    loadQuoteDetail(quoteId)
      .then((detail) => {
        if (cancelled) {
          return;
        }
        if (!detail) {
          setError("报价单不存在或无权查看");
          return;
        }
        setCurrency(detail.currency);
        setLines(
          detail.items.map((item) => {
            const qty = cleanNumber(item.moqQty || item.qty);
            const unitPrice = cleanNumber(firstTierPrice(item.priceTiers, item.unitPrice));
            return {
              itemId: item.id,
              name: item.nameEn || item.productCode || "明细",
              spec: item.specCn,
              unit: item.unit,
              quoteQty: qty,
              quoteUnitPrice: unitPrice,
              tiers: item.priceTiers,
              qty,
              unitPrice,
            };
          }),
        );
      })
      .catch((loadError) => {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "加载报价明细失败");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, quoteId]);

  function patchLine(itemId: string, patch: Partial<DraftLine>) {
    setLines((current) =>
      current.map((line) => (line.itemId === itemId ? { ...line, ...patch } : line)),
    );
  }

  function changeQty(itemId: string, qty: string) {
    setLines((current) =>
      current.map((line) => {
        if (line.itemId !== itemId) {
          return line;
        }
        const matched = matchTierPrice(line.tiers, qty);
        return { ...line, qty, unitPrice: matched ?? line.unitPrice };
      }),
    );
  }

  function submit() {
    if (lines.length === 0) {
      setError("报价单没有可转合同的明细");
      return;
    }
    const overrides: QuoteConvertOverride[] = [];
    for (const line of lines) {
      const qty = toNumber(line.qty);
      const unitPrice = toNumber(line.unitPrice);
      if (qty === null || qty <= 0) {
        setError(`「${line.name}」的最终数量必须是大于 0 的数字`);
        return;
      }
      if (unitPrice === null || unitPrice < 0) {
        setError(`「${line.name}」的最终单价必须是不小于 0 的数字`);
        return;
      }
      overrides.push({ itemId: line.itemId, qty, unitPrice });
    }
    setError("");
    startTransition(async () => {
      const result = await convertQuoteToContract(quoteId, overrides);
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        onConverted();
      }
    });
  }

  return (
    <Modal
      open={open}
      title={`转合同 · ${quoteCode}`}
      description="确认最终数量与单价后生成合同草稿"
      onClose={onClose}
      pending={pending}
      footer={
        <>
          <button type="button" className={btnGhost} onClick={onClose} disabled={pending}>
            取消
          </button>
          <button
            type="button"
            className={btnBlue}
            onClick={submit}
            disabled={pending || loading || lines.length === 0}
          >
            <FileSignature className="h-4 w-4" />
            {pending ? "生成中…" : "确认并生成合同"}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        {expired ? (
          <div className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-[12px] leading-relaxed text-amber-700">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              报价有效期 {validUntil} 已过，仍可继续转合同。建议先与客户确认价格与交期是否仍然有效。
            </span>
          </div>
        ) : null}

        {loading ? (
          <p className={`${meta} py-6 text-center`}>加载报价明细…</p>
        ) : lines.length === 0 ? (
          <p className={`${meta} py-6 text-center`}>{error || "没有可转合同的明细"}</p>
        ) : (
          <div className="space-y-2">
            <div className="grid grid-cols-[minmax(0,1fr)_88px_88px_96px] items-end gap-2 px-1">
              <span className={fieldLabel}>品名 / 规格</span>
              <span className={fieldLabel}>最终数量</span>
              <span className={fieldLabel}>最终单价</span>
              <span className={`${fieldLabel} text-right`}>金额</span>
            </div>
            {lines.map((line) => {
              const qty = toNumber(line.qty) ?? 0;
              const unitPrice = toNumber(line.unitPrice) ?? 0;
              const amount = Math.round(qty * unitPrice * 100) / 100;
              return (
                <div
                  key={line.itemId}
                  className="grid grid-cols-[minmax(0,1fr)_88px_88px_96px] items-center gap-2 rounded-xl bg-apple-canvas/60 px-2 py-2"
                >
                  <div className="min-w-0">
                    <p className="truncate text-[12.5px] font-medium text-zinc-800">{line.name}</p>
                    <p className="truncate text-[11px] text-zinc-500">
                      {[line.spec, tierSummary(line.tiers, line.unit)].filter(Boolean).join(" · ") ||
                        "无阶梯价"}
                    </p>
                    <p className="text-[11px] text-zinc-400">
                      原报价 {line.quoteQty || "—"}
                      {line.unit ? ` ${line.unit}` : ""} · 单价 {line.quoteUnitPrice || "—"}
                    </p>
                  </div>
                  <input
                    className={input}
                    inputMode="decimal"
                    value={line.qty}
                    aria-label={`${line.name} 最终数量`}
                    onChange={(event) => changeQty(line.itemId, event.target.value)}
                  />
                  <input
                    className={input}
                    inputMode="decimal"
                    value={line.unitPrice}
                    aria-label={`${line.name} 最终单价`}
                    onChange={(event) => patchLine(line.itemId, { unitPrice: event.target.value })}
                  />
                  <span className="text-right text-[12px] font-medium tabular-nums text-zinc-800">
                    {currency} {amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        <p className={`${meta} rounded-xl bg-apple-canvas px-3 py-2 leading-relaxed`}>
          数量变化时会按报价阶梯价自动匹配单价，可手动修改。确认值只写入生成的合同草稿，原报价单及其明细不会被改动。
        </p>
        {error ? <p className="text-[12px] text-rose-600">{error}</p> : null}
      </div>
    </Modal>
  );
}
