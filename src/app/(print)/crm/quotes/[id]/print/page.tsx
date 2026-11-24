import { headers } from "next/headers";

import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { requireContextPermission, resolveContextPermissions } from "@/lib/permissions/server";

import { PrintBar } from "./PrintBar";

export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  sent: "已发送",
  accepted: "客户已确认",
  rejected: "客户拒绝",
  expired: "已过期",
  converted: "已转合同",
  archived: "已作废",
};

function money(value: string, currency: string): string {
  const parsed = Number(value);
  const text = Number.isFinite(parsed)
    ? parsed.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : "0.00";
  return `${currency} ${text}`;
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
    }>(
      `select q.id, q.code, q.status, q.revision_no, q.quote_date::text as quote_date,
              q.valid_until::text as valid_until, q.confirmed_on::text as confirmed_on,
              q.currency, q.total_amount::text as total_amount, q.price_term,
              q.price_term_note, q.payment_term, q.port_loading, q.port_destination,
              q.bank_account, q.bank_name, q.exporter, q.brand, q.inquiry_ref, q.remark,
              q.contract_code, q.sent_to, q.department_id, q.sales_user_id,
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

    return { quote, items: items.rows };
  });

  if (!data) {
    return (
      <main className="mx-auto max-w-[900px] px-8 py-16">
        <p className="rounded-2xl bg-zinc-100 px-4 py-8 text-center text-[13px] text-zinc-500">
          报价单不存在或你无权查看。
        </p>
      </main>
    );
  }

  const { quote, items } = data;
  const contact = [quote.contact_name, quote.contact_phone || quote.contact_mobile, quote.contact_email]
    .filter(Boolean)
    .join(" · ");

  return (
    <main className="mx-auto max-w-[900px] bg-white px-8 pb-10 print:max-w-none print:px-0 print:pb-0">
      <PrintBar />
      <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-zinc-900 pb-4">
        <div>
          <h1 className="text-[24px] font-semibold tracking-tight text-zinc-900">
            {quote.exporter || "报 价 单"}
          </h1>
          <p className="mt-1 text-[12px] text-zinc-500">QUOTATION</p>
        </div>
        <dl className="grid grid-cols-[auto_auto] gap-x-4 gap-y-1 text-[12px]">
          <dt className="text-zinc-500">报价单号</dt>
          <dd className="text-right font-semibold tabular-nums text-zinc-900">{quote.code}</dd>
          <dt className="text-zinc-500">报价日期</dt>
          <dd className="text-right tabular-nums text-zinc-900">{quote.quote_date}</dd>
          <dt className="text-zinc-500">有效期至</dt>
          <dd className="text-right tabular-nums text-zinc-900">{quote.valid_until || "—"}</dd>
          <dt className="text-zinc-500">状态</dt>
          <dd className="text-right text-zinc-900">
            {STATUS_LABEL[quote.status] ?? quote.status} · 第 {quote.revision_no} 版
          </dd>
          <dt className="text-zinc-500">业务员</dt>
          <dd className="text-right text-zinc-900">{quote.sales_name || "—"}</dd>
          {quote.contract_code ? (
            <>
              <dt className="text-zinc-500">合同号</dt>
              <dd className="text-right font-semibold tabular-nums text-zinc-900">{quote.contract_code}</dd>
            </>
          ) : null}
          {quote.sent_to ? (
            <>
              <dt className="text-zinc-500">发送至</dt>
              <dd className="max-w-[240px] truncate text-right text-zinc-900" title={quote.sent_to}>
                {quote.sent_to}
              </dd>
            </>
          ) : null}
        </dl>
      </header>

      <section className="mt-5 grid gap-x-8 gap-y-1 text-[12px] sm:grid-cols-2">
        <div>
          <p className="text-zinc-500">客户</p>
          <p className="mt-0.5 text-[14px] font-semibold text-zinc-900">
            {quote.account_name || "—"}
          </p>
          {quote.account_company && quote.account_company !== quote.account_name ? (
            <p className="text-zinc-600">{quote.account_company}</p>
          ) : null}
        </div>
        <div>
          <p className="text-zinc-500">联系人</p>
          <p className="mt-0.5 text-zinc-900">{contact || "—"}</p>
          <p className="text-zinc-600">
            {[quote.account_country, quote.account_address].filter(Boolean).join(" · ") || ""}
          </p>
        </div>
        <div>
          <p className="text-zinc-500">客户询价单号</p>
          <p className="mt-0.5 text-zinc-900">{quote.inquiry_ref || "—"}</p>
        </div>
        <div>
          <p className="text-zinc-500">品牌</p>
          <p className="mt-0.5 text-zinc-900">{quote.brand || "—"}</p>
        </div>
      </section>

      <table className="mt-5 w-full table-fixed border-collapse text-[11.5px]">
        <colgroup>
          <col style={{ width: 36 }} />
          <col style={{ width: 92 }} />
          <col />
          <col style={{ width: 96 }} />
          <col style={{ width: 48 }} />
          <col style={{ width: 64 }} />
          <col style={{ width: 82 }} />
          <col style={{ width: 90 }} />
        </colgroup>
        <thead>
          <tr className="border-y border-zinc-300 bg-zinc-50">
            <th className="px-1.5 py-2 text-center font-semibold">#</th>
            <th className="px-1.5 py-2 text-left font-semibold">产品代码</th>
            <th className="px-1.5 py-2 text-left font-semibold">品名 / 规格</th>
            <th className="px-1.5 py-2 text-left font-semibold">客户货号</th>
            <th className="px-1.5 py-2 text-center font-semibold">单位</th>
            <th className="px-1.5 py-2 text-right font-semibold">数量</th>
            <th className="px-1.5 py-2 text-right font-semibold">单价</th>
            <th className="px-1.5 py-2 text-right font-semibold">金额</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.line_no} className="border-b border-zinc-200 align-top">
              <td className="px-1.5 py-2 text-center tabular-nums text-zinc-500">{item.line_no}</td>
              <td className="break-words px-1.5 py-2">{item.product_code || "—"}</td>
              <td className="px-1.5 py-2">
                <p className="break-words font-medium text-zinc-900">
                  {item.name_cn || item.name_en || "—"}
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
                      item.lead_time ? `交货期 ${item.lead_time}` : "",
                      item.moq ? `起订量 ${item.moq}` : "",
                      item.carton_spec ? `箱规 ${item.carton_spec}` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                ) : null}
                {item.remark ? <p className="break-words text-zinc-400">{item.remark}</p> : null}
              </td>
              <td className="break-words px-1.5 py-2">
                {item.customer_sku || "—"}
                {item.hs_code ? (
                  <span className="block text-zinc-400">HS {item.hs_code}</span>
                ) : null}
              </td>
              <td className="px-1.5 py-2 text-center">{item.unit || "—"}</td>
              <td className="px-1.5 py-2 text-right tabular-nums">{item.qty}</td>
              <td className="px-1.5 py-2 text-right tabular-nums">{item.unit_price}</td>
              <td className="px-1.5 py-2 text-right tabular-nums">{item.amount}</td>
            </tr>
          ))}
          {items.length === 0 ? (
            <tr>
              <td colSpan={8} className="px-2 py-6 text-center text-zinc-400">
                暂无产品明细
              </td>
            </tr>
          ) : null}
        </tbody>
        <tfoot>
          <tr className="border-y-2 border-zinc-900">
            <td colSpan={7} className="px-1.5 py-2 text-right font-semibold">
              合计
            </td>
            <td className="px-1.5 py-2 text-right font-semibold tabular-nums">
              {money(quote.total_amount, quote.currency)}
            </td>
          </tr>
        </tfoot>
      </table>

      <section className="mt-5 grid gap-x-8 gap-y-2 text-[12px] sm:grid-cols-2">
        <div>
          <p className="text-zinc-500">价格条款</p>
          <p className="mt-0.5 text-zinc-900">
            {[quote.price_term, quote.price_term_note].filter(Boolean).join(" · ") || "—"}
          </p>
        </div>
        <div>
          <p className="text-zinc-500">付款方式</p>
          <p className="mt-0.5 text-zinc-900">{quote.payment_term || "—"}</p>
        </div>
        <div>
          <p className="text-zinc-500">装运港 / 目的港</p>
          <p className="mt-0.5 text-zinc-900">
            {[quote.port_loading, quote.port_destination].filter(Boolean).join(" → ") || "—"}
          </p>
        </div>
        <div>
          <p className="text-zinc-500">有效期</p>
          <p className="mt-0.5 tabular-nums text-zinc-900">{quote.valid_until || "—"}</p>
        </div>
        <div className="sm:col-span-2">
          <p className="text-zinc-500">银行信息</p>
          <p className="mt-0.5 whitespace-pre-wrap break-words text-zinc-900">
            {[quote.bank_name, quote.bank_account].filter(Boolean).join(" · ") || "—"}
          </p>
        </div>
        {quote.remark ? (
          <div className="sm:col-span-2">
            <p className="text-zinc-500">备注</p>
            <p className="mt-0.5 whitespace-pre-wrap break-words text-zinc-900">{quote.remark}</p>
          </div>
        ) : null}
      </section>

      <footer className="mt-8 border-t border-zinc-200 pt-4 text-[11px] text-zinc-400">
        本报价单由系统生成，金额以双方书面确认为准。
      </footer>
    </main>
  );
}
