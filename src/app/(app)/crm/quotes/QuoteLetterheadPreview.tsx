"use client";

import { useState } from "react";

import { websiteDisplay, websiteHref } from "@/lib/crm/website";
import { formatInputNumber, formatMoneyValue, specWithUnit, stripBankDetailsFromRemark } from "@/lib/crm/outward-format";
import { firstTierPrice, tierRangeLabel, type QuotePriceTier } from "@/lib/crm/quote-tiers";

import type { QuoteCustomerInfo } from "./types";

/** 信纸预览所需的最小抬头信息（下拉项或历史快照均可映射进来） */
export interface QuoteLetterheadPreviewData {
  companyName: string;
  address: string;
  website: string;
  logoKey: string | null;
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
}

/** 信纸预览的明细行：只含对外可见字段 */
export interface QuoteLetterheadPreviewItem {
  lineNo: number;
  productCode: string;
  customerSku: string;
  model: string;
  hsCode: string;
  nameEn: string;
  nameCn: string;
  specCn: string;
  cartonSpec: string;
  leadTime: string;
  qty: string;
  unit: string;
  color: string;
  moqQty: string;
  priceTiers: QuotePriceTier[];
  unitPrice: string;
  amount: string;
}

/** LOGO 加载失败时降级为公司名首字母占位，避免破图 */
function LogoMark({ logoKey, name }: { logoKey: string; name: string }) {
  const [failed, setFailed] = useState(false);
  const initial = (name.trim().charAt(0) || "C").toUpperCase();

  if (failed) {
    return (
      <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-[14px] font-semibold text-zinc-400">
        {initial}
      </div>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={`/api/crm/quotes/letterhead-logo?key=${encodeURIComponent(logoKey)}`}
      alt={name || "Company logo"}
      onError={() => setFailed(true)}
      className="h-10 w-auto max-w-[120px] object-contain"
    />
  );
}

/**
 * 对外信纸预览：英文版面，只展示可对外字段。
 * 成本、利润率、内部锁汇等内部字段不在本组件中渲染。
 */
export function QuoteLetterheadPreview({
  letterhead,
  customer,
  quoteCode,
  quoteDate,
  validUntil,
  items,
  currency,
  priceTerm,
  priceTermNote,
  paymentTerm,
  portLoading,
  portDestination,
  remark,
}: {
  letterhead: QuoteLetterheadPreviewData | null;
  customer: QuoteCustomerInfo;
  quoteCode?: string;
  quoteDate?: string;
  validUntil?: string;
  items?: QuoteLetterheadPreviewItem[];
  currency?: string;
  priceTerm?: string;
  priceTermNote?: string;
  paymentTerm?: string;
  portLoading?: string;
  portDestination?: string;
  remark?: string;
}) {
  const websiteLink = letterhead ? websiteHref(letterhead.website) : null;
  const websiteText = letterhead ? websiteDisplay(letterhead.website) : "";
  const companyName = letterhead?.companyName ?? "";
  const contactName = letterhead?.contactName || "";
  const contactPhone = letterhead?.contactPhone || "";
  const contactEmail = letterhead?.contactEmail || "";
  const rows = items ?? [];
  // 整列无内容的列自动隐藏：所有明细都没有数量区间时只保留单价列
  const showRangeColumn = rows.some((item) =>
    item.priceTiers.some((tier) => tier.minQty && (tier.minQty || tier.unitPrice)),
  );
  const tradeTerm = [priceTerm, priceTermNote].filter(Boolean).join(" · ");
  const ports = [portLoading, portDestination].filter(Boolean).join(" → ");
  // 银行账号不对外：备注里的银行信息行在预览时一并过滤
  const visibleRemark = remark ? stripBankDetailsFromRemark(remark) : "";

  return (
    <div className="rounded-2xl border border-black/[0.06] bg-zinc-50 p-2.5">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 px-1">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
          对外信纸预览
        </span>
        <span className="text-[11px] text-zinc-400">
          产品块 + 阶梯价 · 导出 PDF 为完整 A4 版面
        </span>
      </div>

      <div className="rounded-xl border border-black/[0.06] bg-white px-4 py-4">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-zinc-900 pb-3">
          <div className="flex min-w-0 items-start gap-2.5">
            {letterhead?.logoKey ? <LogoMark logoKey={letterhead.logoKey} name={companyName} /> : null}
            <div className="min-w-0">
              <p className="text-[14px] font-semibold tracking-tight text-zinc-900">
                {companyName || "—"}
              </p>
              {letterhead?.address ? (
                <p className="mt-0.5 whitespace-pre-line text-[11px] leading-4 text-zinc-600">
                  {letterhead.address}
                </p>
              ) : null}
              {contactName || contactPhone || contactEmail ? (
                <p className="mt-0.5 text-[11px] text-zinc-600">
                  {[
                    contactName ? `Contact: ${contactName}` : "",
                    contactPhone ? `Tel: ${contactPhone}` : "",
                    contactEmail ? `Email: ${contactEmail}` : "",
                  ]
                    .filter(Boolean)
                    .join("  ·  ")}
                </p>
              ) : null}
              {websiteLink ? (
                <p className="mt-0.5 text-[11px]">
                  <a
                    href={websiteLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-apple-blue hover:underline"
                  >
                    {websiteText}
                  </a>
                </p>
              ) : null}
            </div>
          </div>

          <div className="shrink-0 text-right">
            <p className="text-[18px] font-semibold tracking-[0.16em] text-zinc-900">QUOTATION</p>
            <dl className="mt-1.5 grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5 text-[11px]">
              <dt className="text-zinc-500">Quotation No.</dt>
              <dd className="text-right font-semibold tabular-nums text-zinc-900">
                {quoteCode || "—"}
              </dd>
              <dt className="text-zinc-500">Date</dt>
              <dd className="text-right tabular-nums text-zinc-900">{quoteDate || "—"}</dd>
              {validUntil ? (
                <>
                  <dt className="text-zinc-500">Valid Until</dt>
                  <dd className="text-right tabular-nums text-zinc-900">{validUntil}</dd>
                </>
              ) : null}
              {currency ? (
                <>
                  <dt className="text-zinc-500">Currency</dt>
                  <dd className="text-right text-zinc-900">{currency}</dd>
                </>
              ) : null}
            </dl>
          </div>
        </div>

        <div className="mt-3">
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">
            Bill To
          </p>
          <p className="mt-0.5 text-[13px] font-semibold text-zinc-900">
            {customer.companyName || "—"}
          </p>
          {customer.address ? (
            <p className="mt-0.5 whitespace-pre-line text-[11px] text-zinc-600">
              {customer.address}
            </p>
          ) : null}
          {customer.country ? <p className="text-[11px] text-zinc-600">{customer.country}</p> : null}
          {customer.contactName ? (
            <p className="mt-1 text-[11px] text-zinc-700">Attn: {customer.contactName}</p>
          ) : null}
          {customer.email ? (
            <p className="text-[11px] text-zinc-600">Email: {customer.email}</p>
          ) : null}
          {customer.phone ? (
            <p className="text-[11px] text-zinc-600">Tel: {customer.phone}</p>
          ) : null}
        </div>

        {rows.length > 0 ? (
          <div className="mt-4 space-y-4">
            {rows.map((item) => {
              const tiers = item.priceTiers.filter((tier) => tier.minQty || tier.unitPrice);
              const meta = [
                specWithUnit(item.specCn, item.unit),
                item.customerSku ? `SKU ${item.customerSku}` : "",
                item.hsCode ? `HS Code ${item.hsCode}` : "",
                item.cartonSpec ? `Packing ${item.cartonSpec}` : "",
                item.leadTime ? `Lead time ${item.leadTime}` : "",
              ]
                .filter(Boolean)
                .join(" / ");
              return (
                <div key={item.lineNo} className="rounded-xl border border-black/[0.06] px-3 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[12px] font-semibold text-zinc-900">
                        {item.lineNo}. {item.nameEn || item.productCode || "—"}
                      </p>
                      {meta ? <p className="mt-0.5 text-[10.5px] text-zinc-500">{meta}</p> : null}
                    </div>
                    <div className="shrink-0 text-right text-[10.5px] text-zinc-500">
                      {item.color ? <p>Colour: {item.color}</p> : null}
                      <p>
                        MOQ: {formatInputNumber(item.moqQty || tiers[0]?.minQty || "") || "—"}
                        {item.unit ? ` ${item.unit}` : ""}
                      </p>
                    </div>
                  </div>
                  <table className="mt-2 w-full table-fixed border-collapse text-[10.5px]">
                    <thead>
                      <tr className="border-y border-zinc-200 bg-zinc-50 text-zinc-500">
                        {showRangeColumn ? (
                          <th className="break-words px-2 py-1 text-left font-semibold">Quantity Range</th>
                        ) : null}
                        <th className={`${showRangeColumn ? "w-[110px]" : ""} break-words px-2 py-1 text-right font-semibold`}>
                          Unit Price
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {tiers.length > 0 ? (
                        tiers.map((tier, index) => (
                          <tr key={index} className="border-b border-zinc-100">
                            {showRangeColumn ? (
                              <td className="break-words px-2 py-1 text-zinc-700">
                                {tierRangeLabel(tier, item.unit)}
                              </td>
                            ) : null}
                            <td className="break-words px-2 py-1 text-right tabular-nums text-zinc-900">
                              {currency} {formatMoneyValue(tier.unitPrice)}
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr className="border-b border-zinc-100">
                          {showRangeColumn ? (
                            <td className="break-words px-2 py-1 text-zinc-700">Unit Price</td>
                          ) : null}
                          <td className="break-words px-2 py-1 text-right tabular-nums text-zinc-900">
                            {currency} {formatMoneyValue(firstTierPrice(item.priceTiers, item.unitPrice))}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              );
            })}
          </div>
        ) : null}

        {tradeTerm || paymentTerm || ports || visibleRemark ? (
          <dl className="mt-3 grid grid-cols-[88px_minmax(0,1fr)] gap-x-2 gap-y-1 text-[10px]">
            {tradeTerm ? (
              <>
                <dt className="text-zinc-400">Trade Terms</dt>
                <dd className="text-zinc-700">{tradeTerm}</dd>
              </>
            ) : null}
            {paymentTerm ? (
              <>
                <dt className="text-zinc-400">Payment</dt>
                <dd className="text-zinc-700">{paymentTerm}</dd>
              </>
            ) : null}
            {ports ? (
              <>
                <dt className="text-zinc-400">Ports</dt>
                <dd className="text-zinc-700">{ports}</dd>
              </>
            ) : null}
            {visibleRemark ? (
              <>
                <dt className="text-zinc-400">Remarks</dt>
                <dd className="whitespace-pre-wrap break-words text-zinc-700">{visibleRemark}</dd>
              </>
            ) : null}
          </dl>
        ) : null}
      </div>
    </div>
  );
}
