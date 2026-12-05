import { headers } from "next/headers";

import { requireSession } from "@/lib/auth/session";
import {
  contractPaymentLines,
  loadContractDocumentData,
  type ContractDocumentData,
} from "@/lib/crm/contract-document";
import { amountInWords } from "@/lib/crm/number-to-words";
import {
  formatContractDate,
  moneyText,
  specWithUnit,
} from "@/lib/crm/outward-format";
import { websiteDisplay } from "@/lib/crm/website";
import { resolveUserContext } from "@/lib/db/user-context";

import { PrintBar } from "../../../quotes/[id]/print/PrintBar";

export const dynamic = "force-dynamic";

const TERM_LABELS: Array<[string, string]> = [
  ["productSpecsQuality", "Product Specifications and Quality"],
  ["quality", "Product Specifications and Quality"],
  ["quantityTolerance", "Quantity and Tolerance"],
  ["pricePayment", "Price and Payment Terms"],
  ["deliveryShipment", "Delivery and Shipment"],
  ["packagingMarking", "Packaging and Marking"],
  ["packing", "Packaging and Marking"],
  ["inspectionAcceptance", "Inspection and Acceptance"],
  ["inspection", "Inspection and Acceptance"],
  ["claimsLiability", "Claims and Liability"],
  ["forceMajeure", "Force Majeure"],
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

  return (
    <main className="relative mx-auto max-w-[980px] bg-white px-8 pb-10 print:max-w-none print:px-0 print:pb-0">
      <PrintBar />
      {isDraft ? (
        <div className="pointer-events-none fixed inset-0 z-0 flex items-center justify-center print:absolute">
          <span className="rotate-[-24deg] text-[110px] font-bold tracking-[0.2em] text-rose-500/10">
            DRAFT
          </span>
        </div>
      ) : null}

      <header className="relative z-[1] border-b-2 border-zinc-900 pb-4">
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
            <div className="min-w-0 text-[11px] leading-4 text-zinc-600">
              <p className="text-[16px] font-semibold tracking-tight text-zinc-900">{sellerCompany}</p>
              {sellerAddress ? <p className="whitespace-pre-line">{sellerAddress}</p> : null}
              {sellerPhone ? <p>Tel: {sellerPhone}</p> : null}
              {sellerEmail ? <p>Email: {sellerEmail}</p> : null}
              {sellerWebsite ? <p>{sellerWebsite}</p> : null}
            </div>
          </div>
          <div className="shrink-0 text-right">
            <h1 className="text-[26px] font-semibold tracking-[0.14em] text-zinc-900">SALES CONTRACT</h1>
            <p className="mt-1 text-[11px] text-zinc-500">Contract No.: {data.code}</p>
            <p className="text-[11px] text-zinc-500">
              Contract Date: {formatContractDate(data.contractDate) || "—"}
            </p>
          </div>
        </div>
      </header>

      <section className="relative z-[1] mt-5 grid gap-6 text-[11px] sm:grid-cols-2">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">Seller</p>
          <p className="mt-1 text-[13px] font-semibold text-zinc-900">{sellerCompany || "—"}</p>
          {sellerAddress ? <p className="whitespace-pre-line text-zinc-600">{sellerAddress}</p> : null}
          {sellerPhone ? <p className="text-zinc-600">Tel: {sellerPhone}</p> : null}
          {sellerEmail ? <p className="text-zinc-600">Email: {sellerEmail}</p> : null}
          {sellerWebsite ? <p className="text-zinc-600">{sellerWebsite}</p> : null}
        </div>
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">Buyer</p>
          <p className="mt-1 text-[13px] font-semibold text-zinc-900">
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

      <section className="relative z-[1] mt-5 grid gap-x-8 gap-y-2 text-[11px] sm:grid-cols-2">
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
        <section className="relative z-[1] mt-4 rounded-lg border border-zinc-200 px-4 py-3 text-[11px]">
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">
            Beneficiary Bank Details
          </p>
          <dl className="mt-1 grid gap-x-8 gap-y-1 sm:grid-cols-2">
            {payLines.map((line) => (
              <div key={line.label} className="flex gap-2">
                <dt className="w-[120px] shrink-0 text-zinc-500">{line.label}</dt>
                <dd className="min-w-0 break-all text-zinc-900">{line.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}

      <table className="relative z-[1] mt-5 w-full table-fixed border-collapse text-[9.5px]">
        <colgroup>
          <col style={{ width: 24 }} />
          <col style={{ width: 66 }} />
          <col />
          <col style={{ width: 66 }} />
          <col style={{ width: 54 }} />
          <col style={{ width: 52 }} />
          <col style={{ width: 70 }} />
          <col style={{ width: 50 }} />
          <col style={{ width: 34 }} />
          <col style={{ width: 62 }} />
          <col style={{ width: 62 }} />
        </colgroup>
        <thead>
          <tr className="border-y border-zinc-300 bg-zinc-50 text-zinc-600">
            <th className="px-1 py-2 text-center font-semibold">#</th>
            <th className="px-1 py-2 text-left font-semibold">Product Code</th>
            <th className="px-1 py-2 text-left font-semibold">Product Description / Specification</th>
            <th className="px-1 py-2 text-left font-semibold">Buyer&apos;s Item No.</th>
            <th className="px-1 py-2 text-left font-semibold">HS Code</th>
            <th className="px-1 py-2 text-left font-semibold">Colour</th>
            <th className="px-1 py-2 text-left font-semibold">Packaging</th>
            <th className="px-1 py-2 text-right font-semibold">Qty</th>
            <th className="px-1 py-2 text-center font-semibold">Unit</th>
            <th className="px-1 py-2 text-right font-semibold">Unit Price</th>
            <th className="px-1 py-2 text-right font-semibold">Amount</th>
          </tr>
        </thead>
        <tbody>
          {data.items.map((item) => (
            <tr key={item.lineNo} className="border-b border-zinc-200 align-top">
              <td className="px-1 py-2 text-center tabular-nums text-zinc-500">{item.lineNo}</td>
              <td className="break-words px-1 py-2">{item.productCode || "—"}</td>
              <td className="break-words px-1 py-2">
                <p className="font-medium text-zinc-900">{item.nameEn || item.nameCn || "—"}</p>
                {specWithUnit(item.specCn, item.unit) ? (
                  <p className="text-zinc-500">{specWithUnit(item.specCn, item.unit)}</p>
                ) : null}
                {item.remark ? <p className="text-zinc-400">{item.remark}</p> : null}
              </td>
              <td className="break-words px-1 py-2">{item.customerSku || "—"}</td>
              <td className="break-words px-1 py-2">{item.hsCode || "—"}</td>
              <td className="break-words px-1 py-2">{item.color || "—"}</td>
              <td className="break-words px-1 py-2">
                {[item.packagingType, item.packagingNote].filter(Boolean).join(" · ") || "—"}
              </td>
              <td className="px-1 py-2 text-right tabular-nums">{item.qty}</td>
              <td className="px-1 py-2 text-center">{item.unit || "—"}</td>
              <td className="px-1 py-2 text-right tabular-nums">{moneyText(item.unitPrice, data.currency)}</td>
              <td className="px-1 py-2 text-right tabular-nums">{moneyText(item.amount, data.currency)}</td>
            </tr>
          ))}
          {data.items.length === 0 ? (
            <tr>
              <td colSpan={11} className="px-2 py-6 text-center text-zinc-400">
                No items.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>

      <section className="relative z-[1] mt-4 flex justify-end">
        <dl className="w-[320px] space-y-1 text-[11px]">
          {[
            ["Subtotal", moneyText(String(subtotal), data.currency)],
            ["Discount", moneyText(String(discount), data.currency)],
            ["Freight", moneyText(String(freight), data.currency)],
            ["Other Charges", moneyText(String(other), data.currency)],
          ].map(([label, value]) => (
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
        <section className="relative z-[1] mt-6 border-t border-zinc-200 pt-4">
          <h2 className="text-[12px] font-semibold tracking-wide text-zinc-900">TERMS AND CONDITIONS</h2>
          <div className="mt-2 space-y-2 text-[10px] leading-relaxed text-zinc-700">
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

      <section className="relative z-[1] mt-10 grid gap-10 text-[11px] sm:grid-cols-2">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">Seller</p>
          <p className="mt-1 text-[12px] font-semibold text-zinc-900">{sellerCompany || "—"}</p>
          <p className="mt-8 text-zinc-600">Authorized Signatory: ____________________</p>
          <p className="mt-2 text-[10px] text-zinc-400">Signature / Company Stamp</p>
          <p className="mt-2 text-zinc-600">Date: {formatContractDate(data.contractDate) || "____________"}</p>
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

      <footer className="relative z-[1] mt-8 border-t border-zinc-200 pt-4 text-[10px] text-zinc-400">
        This contract is system generated. Please sign and return one copy for confirmation.
      </footer>
    </main>
  );
}
