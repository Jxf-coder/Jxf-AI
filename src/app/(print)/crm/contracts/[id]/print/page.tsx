import { headers } from "next/headers";

import { requireSession } from "@/lib/auth/session";
import {
  contractPaymentLines,
  contractSealVisible,
  loadContractDocumentData,
  type ContractDocumentData,
} from "@/lib/crm/contract-document";
import { amountInWords } from "@/lib/crm/number-to-words";
import {
  formatContractDate,
  formatInputNumber,
  moneyText,
  specWithUnit,
} from "@/lib/crm/outward-format";
import { websiteDisplay } from "@/lib/crm/website";
import { resolveUserContext } from "@/lib/db/user-context";

import { PrintBar } from "../../../quotes/[id]/print/PrintBar";

export const dynamic = "force-dynamic";

/** 写入 @page margin box 的 CSS 字符串：转义引号/反斜杠并压平换行 */
function cssContent(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n\t]+/g, " ").trim();
}

const TERM_LABELS: Array<[string, string]> = [
  ["payment", "Payment"],
  ["deliveryTime", "Delivery Time"],
  ["packing", "Packing"],
  ["transshipment", "Transshipment"],
  ["partialShipment", "Partial Shipment"],
  ["portAndTradeTerms", "Port of Loading and Trade Terms"],
  ["qualityInspectionClaims", "Quality Inspection and Claims"],
  ["paymentDefault", "Payment Default and Late Payment"],
  ["retentionOfTitle", "Retention of Title and Transfer of Risk"],
  ["buyerIntellectualProperty", "Buyer-Supplied Designs, Specifications and Intellectual Property Rights"],
  ["orderCancellation", "Order Cancellation and Modification"],
  ["delayedShipment", "Delayed Shipment, Collection or Taking Delivery"],
  ["governingLawDispute", "Governing Law and Dispute Resolution"],
  ["forceMajeure", "Force Majeure"],
  ["amendmentsLanguage", "Contract Amendments and Language"],
  ["productSpecsQuality", "Product Specifications and Quality"],
  ["quality", "Product Specifications and Quality"],
  ["quantityTolerance", "Quantity and Tolerance"],
  ["pricePayment", "Price and Payment Terms"],
  ["deliveryShipment", "Delivery and Shipment"],
  ["packagingMarking", "Packaging and Marking"],
  ["inspectionAcceptance", "Inspection and Acceptance"],
  ["inspection", "Inspection and Acceptance"],
  ["claimsLiability", "Claims and Liability"],
  ["governingLaw", "Governing Law"],
  ["arbitration", "Dispute Resolution"],
  ["disputeResolution", "Dispute Resolution"],
  ["otherAgreements", "Other Agreements"],
  ["insurance", "Insurance"],
];

function termBlocks(data: ContractDocumentData): Array<{ label: string; value: string }> {
  const seen = new Set<string>();
  return TERM_LABELS.map(([key, label]) => ({ label, value: data.terms[key] ?? "" }))
    .filter((item) => item.value)
    .filter((item) => {
      if (seen.has(item.label)) {
        return false;
      }
      seen.add(item.label);
      return true;
    });
}

export default async function ContractPrintPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);
  const data = await loadContractDocumentData(context, id).catch(() => null);

  if (!data) {
    return (
      <main className="mx-auto max-w-[900px] px-8 py-16">
        <p className="rounded-2xl bg-zinc-100 px-4 py-8 text-center text-[13px] text-zinc-500">
          Contract not found or you do not have access.
        </p>
      </main>
    );
  }

  const sellerCompany = data.letterhead?.companyName || data.exporter || "";
  const sellerAddress = data.letterhead?.addressEn || data.letterhead?.address || data.exporterAddress;
  const sellerPhone = data.letterhead?.contactPhone || data.exporterPhone;
  const sellerEmail = data.letterhead?.contactEmail || "";
  const sellerWebsite = data.letterhead ? websiteDisplay(data.letterhead.website) : "";
  const buyerAddress = data.customer.address;
  const buyerCountry = data.customer.country;
  const subtotal = Number(data.subtotalAmount) || data.items.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const discount = Number(data.discountAmount) || 0;
  const freight = Number(data.freightAmount) || 0;
  const other = Number(data.otherChargesAmount) || 0;
  const grandTotal = Number(data.totalAmount) || subtotal - discount + freight + other;
  const isDraft = ["draft", "revising", "pending_approval", "rejected"].includes(data.status);
  const terms = termBlocks(data);
  const payLines = contractPaymentLines(data);
  const showSeal = contractSealVisible(data.status) && Boolean(data.letterhead?.sealKey);
  // Discount 未填写（为空或 0）时不显示该行
  const summaryRows: Array<[string, string]> = [
    ["Subtotal", moneyText(String(subtotal), data.currency)],
    ...(Math.abs(discount) > 0.000001
      ? ([["Discount", moneyText(String(discount), data.currency)]] as Array<[string, string]>)
      : []),
    ["Freight", moneyText(String(freight), data.currency)],
    ["Other Charges", moneyText(String(other), data.currency)],
  ];
  // 明细表：整列都没有内容的列自动隐藏，描述列吃剩余宽度
  const showProductCode = data.items.some((item) => item.productCode.trim());
  const showCustomerSku = data.items.some((item) => item.customerSku.trim());
  const showHsCode = data.items.some((item) => item.hsCode.trim());
  const showColor = data.items.some((item) => item.color.trim());
  const showPackagingCol = data.items.some(
    (item) => item.packagingType.trim() || item.packagingNote.trim(),
  );
  const showUnit = data.items.some((item) => item.unit.trim());
  type DetailAlign = "left" | "right" | "center";
  const detailColumns: Array<{
    key: string;
    label: string;
    width: number | null;
    align?: DetailAlign;
  }> = [];
  detailColumns.push({ key: "lineNo", label: "#", width: 24, align: "center" });
  if (showProductCode) detailColumns.push({ key: "productCode", label: "Product Code", width: 70 });
  detailColumns.push({ key: "description", label: "Product Description / Specification", width: null });
  if (showCustomerSku) detailColumns.push({ key: "customerSku", label: "Buyer's Item No.", width: 70 });
  if (showHsCode) detailColumns.push({ key: "hsCode", label: "HS Code", width: 58 });
  if (showColor) detailColumns.push({ key: "color", label: "Colour", width: 54 });
  if (showPackagingCol) detailColumns.push({ key: "packaging", label: "Packaging", width: 74 });
  detailColumns.push({ key: "qty", label: "Qty", width: 54, align: "right" });
  if (showUnit) detailColumns.push({ key: "unit", label: "Unit", width: 46, align: "center" });
  detailColumns.push({ key: "unitPrice", label: "Unit Price", width: 76, align: "right" });
  detailColumns.push({ key: "amount", label: "Amount", width: 80, align: "right" });
  const alignClass = (align?: DetailAlign) =>
    align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left";
  const docCurrency = data.currency;

  function renderDetailCell(item: ContractDocumentData["items"][number], key: string) {
    switch (key) {
      case "lineNo":
        return <span className="tabular-nums text-zinc-500">{item.lineNo}</span>;
      case "productCode":
        return item.productCode || "—";
      case "description":
        return (
          <>
            <p className="break-words font-medium text-zinc-900">
              {item.nameEn || item.productCode || "—"}
            </p>
            {specWithUnit(item.specCn, item.unit) ? (
              <p className="break-words text-zinc-500">{specWithUnit(item.specCn, item.unit)}</p>
            ) : null}
            {!showPackagingCol && (item.packagingType || item.packagingNote) ? (
              <p className="break-words text-zinc-500">
                {[item.packagingType, item.packagingNote].filter(Boolean).join(" · ")}
              </p>
            ) : null}
            {item.remark ? <p className="break-words text-zinc-400">{item.remark}</p> : null}
          </>
        );
      case "customerSku":
        return item.customerSku || "—";
      case "hsCode":
        return item.hsCode || "—";
      case "color":
        return item.color || "—";
      case "packaging":
        return [item.packagingType, item.packagingNote].filter(Boolean).join(" · ") || "—";
      case "qty":
        return <span className="tabular-nums">{formatInputNumber(item.qty) || "—"}</span>;
      case "unit":
        return item.unit || "—";
      case "unitPrice":
        return <span className="tabular-nums">{moneyText(item.unitPrice, docCurrency)}</span>;
      case "amount":
        return <span className="tabular-nums">{moneyText(item.amount, docCurrency)}</span>;
      default:
        return null;
    }
  }

  const headerMeta = [sellerCompany, sellerPhone, sellerEmail, sellerWebsite].filter(Boolean).join(" · ");
  // 每页页眉（公司信息 + 单据号）与页脚（声明 + Page X of Y）：@page margin box 会在每页重复
  const printRunningCss = `@media print {
  @page {
    size: A4;
    margin: 18mm 14mm 16mm 14mm;
    @top-left { content: "${cssContent(headerMeta)}"; font-size: 8pt; color: #555; }
    @top-right { content: "${cssContent(`SALES CONTRACT · ${data.code}`)}"; font-size: 8pt; color: #555; }
    @bottom-left { content: "${cssContent("This contract is system generated. Please sign and return one copy for confirmation.")}"; font-size: 7pt; color: #888; }
    @bottom-right { content: "Page " counter(page) " of " counter(pages); font-size: 8pt; color: #555; }
  }
  @page:first {
    margin-top: 6mm;
    @top-left { content: none; }
    @top-right { content: none; }
  }
}`;

  return (
    <main className="relative mx-auto max-w-[980px] bg-white px-8 pb-10 print:max-w-none print:px-0 print:pt-0 print:pb-0">
      <style>{printRunningCss}</style>
      <PrintBar />
      {isDraft ? (
        <div className="pointer-events-none fixed inset-0 z-0 flex items-center justify-center print:absolute">
          <span className="rotate-[-24deg] text-[110px] font-bold tracking-[0.2em] text-rose-500/10">
            DRAFT
          </span>
        </div>
      ) : null}

      <header className="relative z-[1] border-b-2 border-zinc-900 pb-5">
        <div className="flex items-start justify-between gap-8">
          <div className="flex min-w-0 items-start gap-4">
            {data.letterhead?.logoKey ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={`/api/crm/quotes/letterhead-logo?key=${encodeURIComponent(data.letterhead.logoKey)}`}
                alt={sellerCompany || "Company logo"}
                className="h-14 w-auto max-w-[150px] object-contain"
              />
            ) : null}
            <div className="min-w-0 text-[12px] leading-5 text-zinc-600">
              <p className="text-[16px] font-semibold tracking-tight text-zinc-900">{sellerCompany}</p>
              {sellerAddress ? <p className="mt-1 whitespace-pre-line leading-5">{sellerAddress}</p> : null}
              {sellerPhone ? <p className="mt-1">Tel: {sellerPhone}</p> : null}
              {sellerEmail ? <p className="mt-1">Email: {sellerEmail}</p> : null}
              {sellerWebsite ? <p className="mt-1">{sellerWebsite}</p> : null}
            </div>
          </div>
          <div className="shrink-0 text-right leading-5">
            <h1 className="text-[26px] font-semibold tracking-[0.14em] text-zinc-900">SALES CONTRACT</h1>
            <p className="mt-1.5 text-[12px] text-zinc-500">Contract No.: {data.code}</p>
            <p className="text-[12px] text-zinc-500">
              Contract Date: {formatContractDate(data.contractDate) || "—"}
            </p>
          </div>
        </div>
      </header>

      <section className="relative z-[1] mt-6 grid gap-x-10 gap-y-3 text-[12px] leading-5 sm:grid-cols-2">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">Seller</p>
          <p className="mt-1 text-[14px] font-semibold text-zinc-900">{sellerCompany || "—"}</p>
          {sellerAddress ? <p className="whitespace-pre-line text-zinc-600">{sellerAddress}</p> : null}
          {sellerPhone ? <p className="text-zinc-600">Tel: {sellerPhone}</p> : null}
          {sellerEmail ? <p className="text-zinc-600">Email: {sellerEmail}</p> : null}
          {sellerWebsite ? <p className="text-zinc-600">{sellerWebsite}</p> : null}
        </div>
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">Buyer</p>
          <p className="mt-1 text-[14px] font-semibold text-zinc-900">
            {data.customer.companyName || "—"}
          </p>
          {buyerAddress ? (
            <p className="whitespace-pre-line text-zinc-600">{buyerAddress}</p>
          ) : null}
          {buyerCountry ? <p className="text-zinc-600">{buyerCountry}</p> : null}
          {data.customer.contactName ? (
            <p className="text-zinc-600">Attn: {data.customer.contactName}</p>
          ) : null}
          {data.customer.email ? <p className="text-zinc-600">Email: {data.customer.email}</p> : null}
          {data.customer.phone ? <p className="text-zinc-600">Tel: {data.customer.phone}</p> : null}
        </div>
      </section>

      <section className="relative z-[1] mt-6 grid gap-x-10 gap-y-2 text-[12px] leading-5 sm:grid-cols-2">
        {[
          ["Latest Shipment Date", formatContractDate(data.latestShipDate) || "—"],
          ["Currency", data.currency],
          ["Trade Terms", [data.priceTerm, data.priceTermNote].filter(Boolean).join(" · ") || "—"],
          ["Payment Method", data.paymentMethod || "—"],
          ["Payment Terms", data.paymentTerm || "—"],
          ["Mode of Transport", data.transportMode || "—"],
          ["Port of Loading", data.portLoading || "—"],
          ["Port of Destination", data.portDestination || "—"],
        ].map(([label, value]) => (
          <div key={label} className="flex gap-3">
            <span className="w-[130px] shrink-0 text-zinc-500">{label}</span>
            <span className="min-w-0 break-words text-zinc-900">{value}</span>
          </div>
        ))}
      </section>

      {payLines.length > 0 ? (
        <section className="relative z-[1] mt-5 rounded-lg border border-zinc-200 px-4 py-3.5 text-[12px] leading-5">
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">
            Beneficiary Bank Details
          </p>
          {/* 单条字段尽量一行完整显示，避免折行导致客户复制遗漏 */}
          <dl className="mt-2 space-y-1.5">
            {payLines.map((line) => (
              <div key={line.label} className="flex gap-2">
                <dt className="w-[130px] shrink-0 text-zinc-500">{line.label}</dt>
                <dd className="min-w-0 whitespace-nowrap text-[11.5px] text-zinc-900">{line.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}

      <table className="relative z-[1] mt-6 w-full table-fixed border-collapse text-[10.5px] leading-snug">
        <colgroup>
          {detailColumns.map((column) => (
            <col key={column.key} style={column.width ? { width: column.width } : undefined} />
          ))}
        </colgroup>
        <thead>
          <tr className="border-y border-zinc-300 bg-zinc-50 text-zinc-600">
            {detailColumns.map((column) => (
              <th
                key={column.key}
                className={`whitespace-normal break-words px-1 py-2 align-bottom font-semibold [overflow-wrap:anywhere] ${alignClass(column.align)}`}
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.items.map((item) => (
            <tr key={item.lineNo} className="border-b border-zinc-200 align-top">
              {detailColumns.map((column) => (
                <td
                  key={column.key}
                  className={`break-words px-1 py-2 [overflow-wrap:anywhere] ${alignClass(column.align)}`}
                >
                  {renderDetailCell(item, column.key)}
                </td>
              ))}
            </tr>
          ))}
          {data.items.length === 0 ? (
            <tr>
              <td colSpan={detailColumns.length} className="px-2 py-6 text-center text-zinc-400">
                No items.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>

      <section className="relative z-[1] mt-5 flex justify-end">
        <dl className="w-[340px] space-y-1.5 text-[12px] leading-5">
          {summaryRows.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-4">
              <dt className="text-zinc-500">{label}</dt>
              <dd className="tabular-nums text-zinc-700">{value}</dd>
            </div>
          ))}
          <div className="flex justify-between gap-4 border-t border-zinc-900 pt-1 text-[13px] font-semibold">
            <dt>Grand Total</dt>
            <dd className="tabular-nums">{moneyText(String(grandTotal), data.currency)}</dd>
          </div>
          <div className="pt-1 text-[10px] text-zinc-500">
            Amount in Words: {amountInWords(grandTotal, data.currency)}
          </div>
        </dl>
      </section>

      {terms.length > 0 ? (
        <section className="relative z-[1] mt-8 border-t border-zinc-200 pt-5">
          <h2 className="text-[13px] font-semibold tracking-wide text-zinc-900">TERMS AND CONDITIONS</h2>
          <div className="mt-3 space-y-3 text-[11px] leading-[1.75] text-zinc-700">
            {terms.map((item, index) => (
              <div key={`${item.label}-${index}`}>
                <p className="font-semibold text-zinc-900">
                  {index + 1}. {item.label}
                </p>
                <p className="whitespace-pre-wrap break-words">{item.value}</p>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <section className="relative z-[1] mt-12 grid gap-10 text-[12px] leading-5 sm:grid-cols-2">
        <div className="relative">
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">Seller</p>
          <p className="mt-1 text-[12px] font-semibold text-zinc-900">{sellerCompany || "—"}</p>
          <p className="mt-8 text-zinc-600">Authorized Signatory: ____________________</p>
          <p className="mt-2 text-[10px] text-zinc-400">Signature / Company Stamp</p>
          <p className="mt-2 text-zinc-600">Date: {formatContractDate(data.contractDate) || "____________"}</p>
          {/* 审批通过的合同：自动加盖后台配置的公司公章 */}
          {showSeal && data.letterhead?.sealKey ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={`/api/crm/contracts/letterhead-seal?key=${encodeURIComponent(data.letterhead.sealKey)}`}
              alt="Company seal"
              className="pointer-events-none absolute right-4 top-8 h-[86px] w-[86px] object-contain opacity-90 mix-blend-multiply"
            />
          ) : null}
        </div>
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">Buyer</p>
          <p className="mt-1 text-[12px] font-semibold text-zinc-900">
            {data.customer.companyName || "—"}
          </p>
          <p className="mt-8 text-zinc-600">Authorized Signatory: ____________________</p>
          <p className="mt-2 text-[10px] text-zinc-400">Signature / Company Stamp</p>
          <p className="mt-2 text-zinc-600">Date: ____________________</p>
        </div>
      </section>

      <footer className="relative z-[1] mt-10 border-t border-zinc-200 pt-4 text-[11px] leading-5 text-zinc-400">
        This contract is system generated. Please sign and return one copy for confirmation.
      </footer>
    </main>
  );
}
