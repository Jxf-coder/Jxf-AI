import { headers } from "next/headers";

import { requireSession } from "@/lib/auth/session";
import { getDefaultCompanyLetterhead } from "@/lib/crm/letterheads";
import { englishCountryName, formatInputNumber, formatMoneyValue, specWithUnit, stripBankDetailsFromRemark } from "@/lib/crm/outward-format";
import { normalizeQuoteTiers, tierRangeLabel } from "@/lib/crm/quote-tiers";
import { websiteDisplay, websiteHref } from "@/lib/crm/website";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { requireContextPermission, resolveContextPermissions } from "@/lib/permissions/server";

import { LetterheadLogo } from "./LetterheadLogo";
import { PrintBar } from "./PrintBar";

export const dynamic = "force-dynamic";

function money(value: string, currency: string): string {
  const parsed = Number(value);
  const text = Number.isFinite(parsed)
    ? parsed.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : "0.00";
  return `${currency} ${text}`;
}

/** 写入 @page margin box 的 CSS 字符串：转义引号/反斜杠并压平换行 */
function cssContent(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n\t]+/g, " ").trim();
}

/** jsonb → 客户信息（六字段，缺失一律空串） */
function mapCustomerInfo(raw: unknown): {
  companyName: string;
  address: string;
  country: string;
  contactName: string;
  email: string;
  phone: string;
} {
  const source = (raw ?? {}) as Record<string, unknown>;
  const pick = (key: string) => (typeof source[key] === "string" ? (source[key] as string) : "");
  return {
    companyName: pick("companyName"),
    address: pick("address"),
    country: pick("country"),
    contactName: pick("contactName"),
    email: pick("email"),
    phone: pick("phone"),
  };
}

/** jsonb → 抬头快照；结构不完整时返回 null，交由默认抬头兜底 */
function mapLetterheadSnapshot(raw: unknown): {
  companyName: string;
  address: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  website: string;
  logoKey: string | null;
} | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const source = raw as Record<string, unknown>;
  const text = (key: string) => (typeof source[key] === "string" ? (source[key] as string) : "");
  const companyName = text("companyName");
  if (!companyName && !text("letterheadId")) {
    return null;
  }
  return {
    companyName,
    address: text("address"),
    contactName: text("contactName"),
    contactEmail: text("contactEmail"),
    contactPhone: text("contactPhone"),
    website: text("website"),
    logoKey: typeof source.logoKey === "string" && source.logoKey ? source.logoKey : null,
  };
}

export default async function QuotePrintPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    if (!permissions.grants.has("trade:quote_read")) {
      return null;
    }
    const quoteResult = await client.query<{
      id: string;
      code: string;
      status: string;
      revision_no: number;
      quote_date: string;
      valid_until: string | null;
      confirmed_on: string | null;
      currency: string;
      total_amount: string;
      additional_label: string | null;
      additional_amount: string;
      price_term: string | null;
      price_term_note: string | null;
      payment_term: string | null;
      port_loading: string | null;
      port_destination: string | null;
      bank_account: string | null;
      bank_name: string | null;
      exporter: string | null;
      brand: string | null;
      inquiry_ref: string | null;
      remark: string | null;
      contract_code: string | null;
      sent_to: string | null;
      department_id: string;
      sales_user_id: string | null;
      account_name: string | null;
      account_company: string | null;
      account_company_en: string | null;
      account_address: string | null;
      account_country: string | null;
      contact_name: string | null;
      contact_email: string | null;
      contact_phone: string | null;
      contact_mobile: string | null;
      sales_name: string | null;
      letterhead_snapshot: Record<string, unknown> | null;
      customer_info: Record<string, unknown> | null;
    }>(
      `select q.id, q.code, q.status, q.revision_no, q.quote_date::text as quote_date,
              q.valid_until::text as valid_until, q.confirmed_on::text as confirmed_on,
              q.currency, q.total_amount::text as total_amount, q.price_term,
              q.additional_label, q.additional_amount::text as additional_amount,
              q.price_term_note, q.payment_term, q.port_loading, q.port_destination,
              q.bank_account, q.bank_name, q.exporter, q.brand, q.inquiry_ref, q.remark,
              q.contract_code, q.sent_to, q.department_id, q.sales_user_id,
              q.letterhead_snapshot, q.customer_info,
              a.name as account_name, a.company_name as account_company,
              a.company_name_en as account_company_en,
              a.address as account_address, a.country as account_country,
              c.name as contact_name, c.email as contact_email,
              c.phone as contact_phone, c.mobile as contact_mobile,
              u.name as sales_name
         from quotes q
         left join crm_accounts a on a.id = q.account_id
         left join crm_contacts c on c.id = q.contact_id
         left join users u on u.id = q.sales_user_id
        where q.id = $1 and q.tenant_id = $2`,
      [id, context.tenantId],
    );
    const quote = quoteResult.rows[0];
    if (!quote) {
      return null;
    }
    await requireContextPermission(client, context, "trade:quote_read", {
      kind: "quote",
      id: quote.id,
      departmentId: quote.department_id,
      ownerUserId: quote.sales_user_id,
    });

    const items = await client.query<{
      line_no: number;
      product_code: string | null;
      customer_sku: string | null;
      hs_code: string | null;
      name_cn: string | null;
      name_en: string | null;
      spec_cn: string | null;
      model: string | null;
      material: string | null;
      brand: string | null;
      lead_time: string | null;
      moq: string | null;
      carton_spec: string | null;
      unit: string | null;
      color: string | null;
      moq_qty: string | null;
      price_tiers: unknown;
      unit_price: string;
      qty: string;
      amount: string;
      remark: string | null;
    }>(
      `select line_no, product_code, customer_sku, hs_code, name_cn, name_en, spec_cn,
              model, material, brand, lead_time, moq, carton_spec,
              unit, color, moq_qty::text as moq_qty, price_tiers,
              unit_price::text as unit_price, qty::text as qty, amount::text as amount, remark
         from quote_items
        where quote_id = $1 and tenant_id = $2
        order by line_no`,
      [quote.id, context.tenantId],
    );

    // 抬头：优先单据快照，历史单据为空时回退当前默认抬头
    let letterhead = mapLetterheadSnapshot(quote.letterhead_snapshot);
    if (!letterhead) {
      const fallback = await getDefaultCompanyLetterhead(client, context.tenantId);
      letterhead = fallback
        ? {
            companyName: fallback.companyName,
            address: fallback.address,
            contactName: "",
            contactEmail: "",
            contactPhone: "",
            website: fallback.website,
            logoKey: fallback.logoKey,
          }
        : null;
    }

    return { quote, items: items.rows, letterhead };
  });

  if (!data) {
    return (
      <main className="mx-auto max-w-[900px] px-8 py-16">
        <p className="rounded-2xl bg-zinc-100 px-4 py-8 text-center text-[13px] text-zinc-500">
          Quotation not found or you do not have access.
        </p>
      </main>
    );
  }

  const { quote, items, letterhead } = data;

  // 客户信息：单据 customer_info 优先，空字段回退客户 / 联系人档案；客户名优先「客户名字」
  const customerInfo = mapCustomerInfo(quote.customer_info);
  const customer = {
    companyName:
      customerInfo.companyName ||
      quote.account_company_en ||
      quote.account_company ||
      quote.account_name ||
      "",
    address: customerInfo.address || quote.account_address || "",
    country: englishCountryName(customerInfo.country || quote.account_country || ""),
    contactName: customerInfo.contactName || quote.contact_name || "",
    email: customerInfo.email || quote.contact_email || "",
    phone: customerInfo.phone || quote.contact_phone || quote.contact_mobile || "",
  };

  const companyName = letterhead?.companyName || quote.exporter || "";
  const websiteLink = letterhead ? websiteHref(letterhead.website) : null;
  const websiteText = letterhead ? websiteDisplay(letterhead.website) : "";
  // 银行账号不对外：备注里的银行信息行在打印/预览时一并过滤
  const visibleRemark = stripBankDetailsFromRemark(quote.remark ?? "");
  // 明细表整列无内容的列自动隐藏：所有明细都没有数量区间时只保留单价列
  const showRangeColumn = items.some((item) => {
    const tiers = normalizeQuoteTiers(item.price_tiers).filter((tier) => tier.minQty || tier.unitPrice);
    if (tiers.length > 0) {
      return tiers.some((tier) => tier.minQty);
    }
    return Boolean(item.moq_qty || item.qty);
  });

  const headerMeta = [
    companyName,
    letterhead?.contactPhone || letterhead?.contactEmail || "",
    websiteText,
  ]
    .filter(Boolean)
    .join(" · ");
  // 每页页眉（公司信息 + 报价单号）与页脚（Page X of Y）：@page margin box 会在每页重复
  const printRunningCss = `@media print {
  @page {
    size: A4;
    margin: 18mm 14mm 16mm 14mm;
    @top-left { content: "${cssContent(headerMeta)}"; font-size: 8pt; color: #555; }
    @top-right { content: "${cssContent(`QUOTATION · ${quote.code}`)}"; font-size: 8pt; color: #555; }
    @bottom-left { content: "This quotation is system generated."; font-size: 7pt; color: #888; }
    @bottom-right { content: "Page " counter(page) " of " counter(pages); font-size: 8pt; color: #555; }
  }
  @page:first {
    margin-top: 6mm;
    @top-left { content: none; }
    @top-right { content: none; }
  }
}`;

  return (
    <main className="mx-auto max-w-[900px] bg-white px-8 pb-10 print:max-w-none print:px-0 print:pt-0 print:pb-0">
      <style>{printRunningCss}</style>
      <PrintBar />

      <header className="border-b-2 border-zinc-900 pb-5">
        <div className="flex items-start justify-between gap-8">
          <div className="flex min-w-0 items-start gap-4">
            {letterhead?.logoKey ? (
              <LetterheadLogo
                src={`/api/crm/quotes/letterhead-logo?key=${encodeURIComponent(letterhead.logoKey)}`}
                alt={companyName || "Company logo"}
              />
            ) : null}
            <div className="min-w-0">
              {companyName ? (
                <p className="text-[16px] font-semibold tracking-tight text-zinc-900">{companyName}</p>
              ) : null}
              {letterhead?.address ? (
                <p className="mt-0.5 whitespace-pre-line text-[11px] leading-4 text-zinc-600">
                  {letterhead.address}
                </p>
              ) : null}
              {letterhead?.contactName || letterhead?.contactPhone || letterhead?.contactEmail ? (
                <p className="mt-0.5 text-[11px] text-zinc-600">
                  {[
                    letterhead?.contactName ? `Contact: ${letterhead.contactName}` : "",
                    letterhead?.contactPhone ? `Tel: ${letterhead.contactPhone}` : "",
                    letterhead?.contactEmail ? `Email: ${letterhead.contactEmail}` : "",
                  ]
                    .filter(Boolean)
                    .join("  ·  ")}
                </p>
              ) : null}
              {websiteLink ? (
                <p className="mt-0.5 text-[11px]">
                  <a href={websiteLink} className="text-apple-blue hover:underline">
                    {websiteText}
                  </a>
                </p>
              ) : null}
            </div>
          </div>

          <div className="shrink-0 text-right">
            <h1 className="text-[26px] font-semibold tracking-[0.18em] text-zinc-900">QUOTATION</h1>
            <p className="mt-1 text-[11px] text-zinc-500">{quote.code}</p>
          </div>
        </div>
      </header>

      <section className="mt-5 grid gap-x-10 gap-y-2 text-[12px] sm:grid-cols-2">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">Bill To</p>
          <p className="mt-0.5 text-[14px] font-semibold text-zinc-900">{customer.companyName || "—"}</p>
          {customer.address ? (
            <p className="mt-0.5 whitespace-pre-line text-zinc-600">{customer.address}</p>
          ) : null}
          {customer.country ? <p className="text-zinc-600">{customer.country}</p> : null}
          {customer.contactName ? <p className="text-zinc-600">Attn: {customer.contactName}</p> : null}
          {customer.email ? <p className="text-zinc-600">Email: {customer.email}</p> : null}
          {customer.phone ? <p className="text-zinc-600">Tel: {customer.phone}</p> : null}
        </div>
        <dl className="grid grid-cols-[auto_auto] gap-x-4 gap-y-1 self-start text-[12px]">
          <dt className="text-zinc-500">Quote No.</dt>
          <dd className="text-right font-semibold tabular-nums text-zinc-900">{quote.code}</dd>
          <dt className="text-zinc-500">Date</dt>
          <dd className="text-right tabular-nums text-zinc-900">{quote.quote_date}</dd>
          <dt className="text-zinc-500">Valid Until</dt>
          <dd className="text-right tabular-nums text-zinc-900">{quote.valid_until || "—"}</dd>
          <dt className="text-zinc-500">Currency</dt>
          <dd className="text-right text-zinc-900">{quote.currency}</dd>
          <dt className="text-zinc-500">Sales Rep.</dt>
          <dd className="text-right text-zinc-900">{quote.sales_name || "—"}</dd>
          {quote.contract_code ? (
            <>
              <dt className="text-zinc-500">Contract No.</dt>
              <dd className="text-right font-semibold tabular-nums text-zinc-900">{quote.contract_code}</dd>
            </>
          ) : null}
          {quote.inquiry_ref ? (
            <>
              <dt className="text-zinc-500">Inquiry Ref.</dt>
              <dd className="text-right text-zinc-900">{quote.inquiry_ref}</dd>
            </>
          ) : null}
          {quote.brand ? (
            <>
              <dt className="text-zinc-500">Brand</dt>
              <dd className="text-right text-zinc-900">{quote.brand}</dd>
            </>
          ) : null}
        </dl>
      </section>

      <section className="mt-5 space-y-4">
        {items.length === 0 ? (
          <p className="rounded-xl border border-zinc-200 px-2 py-6 text-center text-zinc-400">
            No items.
          </p>
        ) : null}
        {items.map((item) => {
          const tiers = normalizeQuoteTiers(item.price_tiers).filter(
            (tier) => tier.minQty || tier.unitPrice,
          );
          // 历史报价没有阶梯价时，用数量 + 单价回退成单档，保持与新样式一致
          const displayTiers =
            tiers.length > 0
              ? tiers
              : [
                  {
                    minQty: item.moq_qty || item.qty || "",
                    maxQty: "",
                    unitPrice: item.unit_price,
                  },
                ];
          const moqDisplay = formatInputNumber(item.moq_qty || tiers[0]?.minQty || "");
          const meta = [
            specWithUnit(item.spec_cn ?? "", item.unit ?? ""),
            item.customer_sku ? `SKU ${item.customer_sku}` : "",
            item.hs_code ? `HS Code ${item.hs_code}` : "",
            item.color ? `Colour ${item.color}` : "",
            moqDisplay
              ? `MOQ ${moqDisplay}${item.unit ? ` ${item.unit}` : ""}`
              : item.moq
                ? `MOQ ${item.moq}`
                : "",
            item.carton_spec ? `Packing ${item.carton_spec}` : "",
            item.lead_time ? `Lead time ${item.lead_time}` : "",
          ]
            .filter(Boolean)
            .join(" / ");
          return (
            <div key={item.line_no} className="rounded-xl border border-zinc-200 px-3 py-3">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="break-words text-[12px] font-semibold text-zinc-900">
                    {item.line_no}. {item.name_en || item.product_code || "—"}
                  </p>
                  {meta ? <p className="mt-0.5 break-words text-[10.5px] text-zinc-500">{meta}</p> : null}
                  {item.remark ? (
                    <p className="break-words text-[10.5px] text-zinc-400">{item.remark}</p>
                  ) : null}
                </div>
              </div>
              <table className="mt-2 w-full table-fixed border-collapse text-[10.5px]">
                <thead>
                  <tr className="border-y border-zinc-200 bg-zinc-50 text-zinc-500">
                    {showRangeColumn ? (
                      <th className="break-words px-2 py-1 text-left font-semibold">Quantity Range</th>
                    ) : null}
                    <th className={`${showRangeColumn ? "w-[120px]" : ""} break-words px-2 py-1 text-right font-semibold`}>
                      Unit Price
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {displayTiers.map((tier, index) => (
                    <tr key={index} className="border-b border-zinc-100">
                      {showRangeColumn ? (
                        <td className="break-words px-2 py-1 text-zinc-700">
                          {tier.minQty ? tierRangeLabel(tier, item.unit ?? "") : "Unit Price"}
                        </td>
                      ) : null}
                      <td className="break-words px-2 py-1 text-right tabular-nums text-zinc-900">
                        {quote.currency} {formatMoneyValue(tier.unitPrice)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        })}
      </section>

      <section className="mt-5 grid gap-x-10 gap-y-2 text-[12px] sm:grid-cols-2">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">Price Term</p>
          <p className="mt-0.5 text-zinc-900">
            {[quote.price_term, quote.price_term_note].filter(Boolean).join(" · ") || "—"}
          </p>
        </div>
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">Payment Term</p>
          <p className="mt-0.5 text-zinc-900">{quote.payment_term || "—"}</p>
        </div>
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">
            Port of Loading / Destination
          </p>
          <p className="mt-0.5 text-zinc-900">
            {[quote.port_loading, quote.port_destination].filter(Boolean).join(" → ") || "—"}
          </p>
        </div>
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">Validity</p>
          <p className="mt-0.5 tabular-nums text-zinc-900">{quote.valid_until || "—"}</p>
        </div>
        {visibleRemark ? (
          <div className="sm:col-span-2">
            <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">Remarks</p>
            <p className="mt-0.5 whitespace-pre-wrap break-words text-zinc-900">{visibleRemark}</p>
          </div>
        ) : null}
      </section>
    </main>
  );
}
