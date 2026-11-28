import { headers } from "next/headers";

import { requireSession } from "@/lib/auth/session";
import { getDefaultCompanyLetterhead } from "@/lib/crm/letterheads";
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
      unit_price: string;
      qty: string;
      amount: string;
      remark: string | null;
    }>(
      `select line_no, product_code, customer_sku, hs_code, name_cn, name_en, spec_cn,
              model, material, brand, lead_time, moq, carton_spec,
              unit, unit_price::text as unit_price, qty::text as qty, amount::text as amount, remark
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

  // 客户信息：单据 customer_info 优先，空字段回退客户 / 联系人档案
  const customerInfo = mapCustomerInfo(quote.customer_info);
  const customer = {
    companyName: customerInfo.companyName || quote.account_company || quote.account_name || "",
    address: customerInfo.address || quote.account_address || "",
    country: customerInfo.country || quote.account_country || "",
    contactName: customerInfo.contactName || quote.contact_name || "",
    email: customerInfo.email || quote.contact_email || "",
    phone: customerInfo.phone || quote.contact_phone || quote.contact_mobile || "",
  };

  const companyName = letterhead?.companyName || quote.exporter || "";
  const websiteLink = letterhead ? websiteHref(letterhead.website) : null;
  const websiteText = letterhead ? websiteDisplay(letterhead.website) : "";
  const subtotalAmount = items.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const additionalAmount = Number(quote.additional_amount || 0);

  return (
    <main className="mx-auto max-w-[900px] bg-white px-8 pb-10 print:max-w-none print:px-0 print:pb-0">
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
            <dl className="mt-2 grid grid-cols-[auto_auto] gap-x-4 gap-y-1 text-[12px]">
              <dt className="text-zinc-500">Quotation No.</dt>
              <dd className="text-right font-semibold tabular-nums text-zinc-900">{quote.code}</dd>
              <dt className="text-zinc-500">Date</dt>
              <dd className="text-right tabular-nums text-zinc-900">{quote.quote_date}</dd>
              <dt className="text-zinc-500">Valid Until</dt>
              <dd className="text-right tabular-nums text-zinc-900">{quote.valid_until || "—"}</dd>
              <dt className="text-zinc-500">Sales Rep.</dt>
              <dd className="text-right text-zinc-900">{quote.sales_name || "—"}</dd>
              {quote.contract_code ? (
                <>
                  <dt className="text-zinc-500">Contract No.</dt>
                  <dd className="text-right font-semibold tabular-nums text-zinc-900">
                    {quote.contract_code}
                  </dd>
                </>
              ) : null}
            </dl>
          </div>
        </div>
      </header>

      <section className="mt-5 grid gap-x-10 gap-y-2 text-[12px] sm:grid-cols-2">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">Customer</p>
          <p className="mt-0.5 text-[14px] font-semibold text-zinc-900">{customer.companyName || "—"}</p>
          {customer.address ? (
            <p className="mt-0.5 whitespace-pre-line text-zinc-600">{customer.address}</p>
          ) : null}
          {customer.country ? <p className="text-zinc-600">{customer.country}</p> : null}
        </div>
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">Contact</p>
          <p className="mt-0.5 text-[14px] text-zinc-900">{customer.contactName || "—"}</p>
          {customer.email ? <p className="text-zinc-600">Email: {customer.email}</p> : null}
          {customer.phone ? <p className="text-zinc-600">Tel: {customer.phone}</p> : null}
          {quote.inquiry_ref ? (
            <p className="mt-1 text-zinc-600">Inquiry Ref.: {quote.inquiry_ref}</p>
          ) : null}
          {quote.brand ? <p className="text-zinc-600">Brand: {quote.brand}</p> : null}
        </div>
      </section>

      <table className="mt-5 w-full table-fixed border-collapse text-[11.5px]">
        <colgroup>
          <col style={{ width: 30 }} />
          <col style={{ width: 96 }} />
          <col />
          <col style={{ width: 56 }} />
          <col style={{ width: 48 }} />
          <col style={{ width: 78 }} />
          <col style={{ width: 88 }} />
        </colgroup>
        <thead>
          <tr className="border-y border-zinc-300 bg-zinc-50">
            <th className="px-1.5 py-2 text-center font-semibold">#</th>
            <th className="px-1.5 py-2 text-left font-semibold">Item No.</th>
            <th className="px-1.5 py-2 text-left font-semibold">Description</th>
            <th className="px-1.5 py-2 text-right font-semibold">Qty</th>
            <th className="px-1.5 py-2 text-center font-semibold">Unit</th>
            <th className="px-1.5 py-2 text-right font-semibold">Unit Price</th>
            <th className="px-1.5 py-2 text-right font-semibold">Amount</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.line_no} className="border-b border-zinc-200 align-top">
              <td className="px-1.5 py-2 text-center tabular-nums text-zinc-500">{item.line_no}</td>
              <td className="break-words px-1.5 py-2">
                {item.product_code || "—"}
                {item.customer_sku ? (
                  <span className="block text-zinc-400">SKU {item.customer_sku}</span>
                ) : null}
                {item.hs_code ? <span className="block text-zinc-400">HS {item.hs_code}</span> : null}
              </td>
              <td className="px-1.5 py-2">
                <p className="break-words font-medium text-zinc-900">
                  {item.name_en || item.name_cn || "—"}
                </p>
                {item.spec_cn ? <p className="break-words text-zinc-500">{item.spec_cn}</p> : null}
                {[item.model, item.material, item.brand].filter(Boolean).length > 0 ? (
                  <p className="break-words text-zinc-500">
                    {[item.model, item.material, item.brand].filter(Boolean).join(" / ")}
                  </p>
                ) : null}
                {item.lead_time || item.moq || item.carton_spec ? (
                  <p className="break-words text-zinc-400">
                    {[
                      item.lead_time ? `Lead time ${item.lead_time}` : "",
                      item.moq ? `MOQ ${item.moq}` : "",
                      item.carton_spec ? `Carton ${item.carton_spec}` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                ) : null}
                {item.remark ? <p className="break-words text-zinc-400">{item.remark}</p> : null}
              </td>
              <td className="px-1.5 py-2 text-right tabular-nums">{item.qty}</td>
              <td className="px-1.5 py-2 text-center">{item.unit || "—"}</td>
              <td className="px-1.5 py-2 text-right tabular-nums">{item.unit_price}</td>
              <td className="px-1.5 py-2 text-right tabular-nums">{item.amount}</td>
            </tr>
          ))}
          {items.length === 0 ? (
            <tr>
              <td colSpan={7} className="px-2 py-6 text-center text-zinc-400">
                No items.
              </td>
            </tr>
          ) : null}
        </tbody>
        <tfoot>
          <tr className="border-t border-zinc-300">
            <td colSpan={6} className="px-1.5 py-1.5 text-right text-zinc-600">
              Subtotal
            </td>
            <td className="px-1.5 py-1.5 text-right tabular-nums text-zinc-700">
              {money(String(subtotalAmount), quote.currency)}
            </td>
          </tr>
          {additionalAmount !== 0 ? (
            <tr>
              <td colSpan={6} className="px-1.5 py-1.5 text-right text-zinc-600">
                {quote.additional_label ? `Additional (${quote.additional_label})` : "Additional Charges"}
              </td>
              <td className="px-1.5 py-1.5 text-right tabular-nums text-zinc-700">
                {money(String(additionalAmount), quote.currency)}
              </td>
            </tr>
          ) : null}
          <tr className="border-y-2 border-zinc-900">
            <td colSpan={6} className="px-1.5 py-2 text-right font-semibold">
              Total
            </td>
            <td className="px-1.5 py-2 text-right font-semibold tabular-nums">
              {money(quote.total_amount, quote.currency)}
            </td>
          </tr>
        </tfoot>
      </table>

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
        <div className="sm:col-span-2">
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">
            Bank Information
          </p>
          <p className="mt-0.5 whitespace-pre-wrap break-words text-zinc-900">
            {[quote.bank_name, quote.bank_account].filter(Boolean).join(" · ") || "—"}
          </p>
        </div>
        {quote.remark ? (
          <div className="sm:col-span-2">
            <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">Remarks</p>
            <p className="mt-0.5 whitespace-pre-wrap break-words text-zinc-900">{quote.remark}</p>
          </div>
        ) : null}
      </section>

      <footer className="mt-8 border-t border-zinc-200 pt-4 text-[11px] text-zinc-400">
        This quotation is system generated. Amounts are subject to written confirmation by both parties.
      </footer>
    </main>
  );
}
