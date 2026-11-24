import { headers } from "next/headers";

import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { requireContextPermission, resolveContextPermissions } from "@/lib/permissions/server";

import { PrintBar } from "../../../quotes/[id]/print/PrintBar";

export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  revising: "修改中",
  pending_approval: "待审批",
  approved: "已审批",
  rejected: "审批退回",
  shipping: "出货中",
  completed: "已完成",
  cancelled: "作废",
  archived: "已归档",
};

function recordOf(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item === "string" && item.trim()) {
      out[key] = item;
    }
  }
  return out;
}

const DISPLAY_FIELDS: { key: string; label: string }[] = [
  { key: "consignee", label: "收货人" },
  { key: "notifyParty", label: "通知人" },
  { key: "deliveryAddress", label: "收货地址" },
  { key: "shippingMarks", label: "唛头" },
  { key: "packingNote", label: "包装说明" },
  { key: "displayNote", label: "其它显示信息" },
];

const TERM_FIELDS: { key: string; label: string }[] = [
  { key: "quality", label: "质量条款" },
  { key: "packing", label: "包装条款" },
  { key: "insurance", label: "保险条款" },
  { key: "inspection", label: "检验条款" },
  { key: "forceMajeure", label: "不可抗力" },
  { key: "arbitration", label: "仲裁与争议" },
];

const OTHER_FIELDS: { key: string; label: string }[] = [
  { key: "sampleNote", label: "样品与打样" },
  { key: "productionNote", label: "生产安排" },
  { key: "customsNote", label: "报关与单证" },
];

function money(value: string, currency: string): string {
  const parsed = Number(value);
  const text = Number.isFinite(parsed)
    ? parsed.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : "0.00";
  return `${currency} ${text}`;
}

export default async function ContractPrintPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    if (!permissions.grants.has("trade:contract_read")) {
      return null;
    }
    const contractResult = await client.query<{
      id: string;
      code: string;
      status: string;
      revision_no: number;
      quote_code: string | null;
      contract_date: string;
      latest_ship_date: string | null;
      currency: string;
      total_amount: string;
      transport_mode: string | null;
      port_loading: string | null;
      port_destination: string | null;
      price_term: string | null;
      price_term_note: string | null;
      payment_term: string | null;
      bank_account: string | null;
      bank_name: string | null;
      exporter: string | null;
      exporter_address: string | null;
      exporter_phone: string | null;
      account_address: string | null;
      shipping_deadline: string | null;
      documents_note: string | null;
      inspection_note: string | null;
      special_note: string | null;
      remark: string | null;
      exporter_signature: string | null;
      importer_signature: string | null;
      display_info: unknown;
      terms: unknown;
      other_info: unknown;
      department_id: string;
      sales_user_id: string | null;
      account_name: string | null;
      account_company: string | null;
      account_country: string | null;
      contact_name: string | null;
      contact_email: string | null;
      contact_phone: string | null;
      contact_mobile: string | null;
      sales_name: string | null;
    }>(
      `select c.id, c.code, c.status, c.revision_no, c.quote_code,
              c.contract_date::text as contract_date, c.latest_ship_date::text as latest_ship_date,
              c.currency, c.total_amount::text as total_amount, c.transport_mode,
              c.port_loading, c.port_destination, c.price_term, c.price_term_note,
              c.payment_term, c.bank_account, c.bank_name, c.exporter, c.exporter_address,
              c.exporter_phone, c.account_address, c.shipping_deadline, c.documents_note,
              c.inspection_note, c.special_note, c.remark, c.department_id, c.sales_user_id,
              c.exporter_signature, c.importer_signature,
              c.display_info, c.terms, c.other_info,
              a.name as account_name, a.company_name as account_company,
              a.country as account_country,
              ct.name as contact_name, ct.email as contact_email,
              ct.phone as contact_phone, ct.mobile as contact_mobile,
              u.name as sales_name
         from contracts c
         left join crm_accounts a on a.id = c.account_id
         left join crm_contacts ct on ct.id = c.contact_id
         left join users u on u.id = c.sales_user_id
        where c.id = $1 and c.tenant_id = $2`,
      [id, context.tenantId],
    );
    const contract = contractResult.rows[0];
    if (!contract) {
      return null;
    }
    await requireContextPermission(client, context, "trade:contract_read", {
      kind: "contract",
      id: contract.id,
      departmentId: contract.department_id,
      ownerUserId: contract.sales_user_id,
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
              model, material, brand, lead_time, moq, carton_spec, unit,
              unit_price::text as unit_price, qty::text as qty, amount::text as amount, remark
         from contract_items
        where contract_id = $1 and tenant_id = $2
        order by line_no`,
      [contract.id, context.tenantId],
    );

    return { contract, items: items.rows };
  });

  if (!data) {
    return (
      <main className="mx-auto max-w-[900px] px-8 py-16">
        <p className="rounded-2xl bg-zinc-100 px-4 py-8 text-center text-[13px] text-zinc-500">
          合同不存在或你无权查看。
        </p>
      </main>
    );
  }

  const { contract, items } = data;
  const contact = [contract.contact_name, contract.contact_phone || contract.contact_mobile, contract.contact_email]
    .filter(Boolean)
    .join(" · ");
  const displayInfo = recordOf(contract.display_info);
  const termsInfo = recordOf(contract.terms);
  const otherInfo = recordOf(contract.other_info);
  const displayRows = DISPLAY_FIELDS.filter((field) => displayInfo[field.key]);
  const termRows = TERM_FIELDS.filter((field) => termsInfo[field.key]);
  // 内部备注只给业务员看，不进入对外打印稿
  const otherRows = OTHER_FIELDS.filter((field) => otherInfo[field.key]);

  return (
    <main className="mx-auto max-w-[900px] bg-white px-8 pb-10 print:max-w-none print:px-0 print:pb-0">
      <PrintBar />
      <header className="border-b-2 border-zinc-900 pb-4 text-center">
        <h1 className="text-[24px] font-semibold tracking-tight text-zinc-900">销 售 合 同</h1>
        <p className="mt-1 text-[12px] text-zinc-500">SALES CONTRACT</p>
        <div className="mt-3 flex flex-wrap justify-center gap-x-6 gap-y-1 text-[11px] text-zinc-600">
          <span>合同号：{contract.code}</span>
          <span>签约日期：{contract.contract_date}</span>
          {contract.quote_code ? <span>来源报价：{contract.quote_code}</span> : null}
          <span>状态：{STATUS_LABEL[contract.status] ?? contract.status}</span>
        </div>
      </header>

      <section className="mt-5 grid gap-4 text-[12px] sm:grid-cols-2">
        <div className="rounded-xl border border-zinc-200 p-3">
          <p className="text-[11px] font-semibold text-zinc-500">卖方 / SELLER</p>
          <p className="mt-1 text-[13px] font-semibold text-zinc-900">{contract.exporter || "—"}</p>
          {contract.exporter_address ? <p className="text-zinc-600">{contract.exporter_address}</p> : null}
          {contract.exporter_phone ? <p className="text-zinc-600">电话：{contract.exporter_phone}</p> : null}
        </div>
        <div className="rounded-xl border border-zinc-200 p-3">
          <p className="text-[11px] font-semibold text-zinc-500">买方 / BUYER</p>
          <p className="mt-1 text-[13px] font-semibold text-zinc-900">{contract.account_name || "—"}</p>
          {contract.account_company && contract.account_company !== contract.account_name ? (
            <p className="text-zinc-600">{contract.account_company}</p>
          ) : null}
          {contract.account_address ? <p className="text-zinc-600">{contract.account_address}</p> : null}
          <p className="text-zinc-600">{contact || "—"}</p>
        </div>
      </section>

      <table className="mt-5 w-full table-fixed border-collapse text-[11.5px]">
        <colgroup>
          <col style={{ width: 34 }} />
          <col style={{ width: 90 }} />
          <col />
          <col style={{ width: 90 }} />
          <col style={{ width: 46 }} />
          <col style={{ width: 62 }} />
          <col style={{ width: 78 }} />
          <col style={{ width: 88 }} />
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
                <p className="break-words font-medium text-zinc-900">{item.name_cn || item.name_en || "—"}</p>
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
                {item.hs_code ? <span className="block text-zinc-400">HS {item.hs_code}</span> : null}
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
              {money(contract.total_amount, contract.currency)}
            </td>
          </tr>
        </tfoot>
      </table>

      <section className="mt-5 grid gap-x-8 gap-y-2 text-[12px] sm:grid-cols-2">
        <div>
          <p className="text-zinc-500">价格条款</p>
          <p className="mt-0.5 text-zinc-900">
            {[contract.price_term, contract.price_term_note].filter(Boolean).join(" · ") || "—"}
          </p>
        </div>
        <div>
          <p className="text-zinc-500">付款方式</p>
          <p className="mt-0.5 text-zinc-900">{contract.payment_term || "—"}</p>
        </div>
        <div>
          <p className="text-zinc-500">运输方式 / 口岸</p>
          <p className="mt-0.5 text-zinc-900">
            {[contract.transport_mode, [contract.port_loading, contract.port_destination].filter(Boolean).join(" → ")]
              .filter(Boolean)
              .join(" · ") || "—"}
          </p>
        </div>
        <div>
          <p className="text-zinc-500">装运期限 / 最迟出口</p>
          <p className="mt-0.5 text-zinc-900">
            {[contract.shipping_deadline, contract.latest_ship_date].filter(Boolean).join(" · ") || "—"}
          </p>
        </div>
        <div>
          <p className="text-zinc-500">银行信息</p>
          <p className="mt-0.5 text-zinc-900">
            {[contract.bank_name, contract.bank_account].filter(Boolean).join(" · ") || "—"}
          </p>
        </div>
        <div>
          <p className="text-zinc-500">单据 / 质检</p>
          <p className="mt-0.5 text-zinc-900">
            {[contract.documents_note, contract.inspection_note].filter(Boolean).join(" · ") || "—"}
          </p>
        </div>
        {contract.special_note ? (
          <div className="sm:col-span-2">
            <p className="text-zinc-500">合同特殊说明</p>
            <p className="mt-0.5 whitespace-pre-wrap break-words text-zinc-900">{contract.special_note}</p>
          </div>
        ) : null}
        {contract.remark ? (
          <div className="sm:col-span-2">
            <p className="text-zinc-500">备注</p>
            <p className="mt-0.5 whitespace-pre-wrap break-words text-zinc-900">{contract.remark}</p>
          </div>
        ) : null}
      </section>

      {displayRows.length > 0 ? (
        <section className="mt-5 border-t border-zinc-200 pt-4 text-[12px]">
          <p className="text-[11px] font-semibold text-zinc-500">显示信息</p>
          <div className="mt-2 grid gap-x-8 gap-y-2 sm:grid-cols-2">
            {displayRows.map((field) => (
              <div key={field.key}>
                <p className="text-zinc-500">{field.label}</p>
                <p className="mt-0.5 whitespace-pre-wrap break-words text-zinc-900">{displayInfo[field.key]}</p>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {termRows.length > 0 ? (
        <section className="mt-5 border-t border-zinc-200 pt-4 text-[12px]">
          <p className="text-[11px] font-semibold text-zinc-500">合同条款</p>
          <div className="mt-2 grid gap-2">
            {termRows.map((field) => (
              <div key={field.key}>
                <p className="text-zinc-500">{field.label}</p>
                <p className="mt-0.5 whitespace-pre-wrap break-words text-zinc-900">{termsInfo[field.key]}</p>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {otherRows.length > 0 ? (
        <section className="mt-5 border-t border-zinc-200 pt-4 text-[12px]">
          <p className="text-[11px] font-semibold text-zinc-500">其它约定</p>
          <div className="mt-2 grid gap-x-8 gap-y-2 sm:grid-cols-2">
            {otherRows.map((field) => (
              <div key={field.key}>
                <p className="text-zinc-500">{field.label}</p>
                <p className="mt-0.5 whitespace-pre-wrap break-words text-zinc-900">{otherInfo[field.key]}</p>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <section className="mt-10 grid gap-8 text-[12px] sm:grid-cols-2">
        <div>
          <p className="text-zinc-500">卖方签章</p>
          <div className="mt-8 min-h-[28px] break-words text-[13px] text-zinc-900">
            {contract.exporter_signature || ""}
          </div>
          <div className="mt-2 border-t border-zinc-400 pt-1 text-zinc-400">出口公司盖章 / 日期</div>
        </div>
        <div>
          <p className="text-zinc-500">买方签章</p>
          <div className="mt-8 min-h-[28px] break-words text-[13px] text-zinc-900">
            {contract.importer_signature || ""}
          </div>
          <div className="mt-2 border-t border-zinc-400 pt-1 text-zinc-400">进口公司盖章 / 日期</div>
        </div>
      </section>

      <footer className="mt-8 border-t border-zinc-200 pt-4 text-[11px] text-zinc-400">
        本合同由系统生成，正式签署以双方盖章文本为准。
      </footer>
    </main>
  );
}
