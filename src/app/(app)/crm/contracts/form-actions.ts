"use server";

import { headers } from "next/headers";

import { requireSession } from "@/lib/auth/session";
import { crmCurrencyValue } from "@/lib/crm/dictionary";
import { getDefaultCompanyLetterhead, listCompanyLetterheads } from "@/lib/crm/letterheads";
import { listSelectableQuoteContacts } from "@/lib/crm/quote-contact";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { requireContextPermission } from "@/lib/permissions/server";

import type {
  ContractAccountOption,
  ContractAuditItem,
  ContractContactOption,
  ContractDetail,
  ContractDetailItem,
  ContractDocumentItem,
  ContractFormOptions,
  ContractLetterheadContactOption,
  ContractLetterheadOptions,
  ContractLetterheadSnapshot,
  ContractMemberOption,
  ContractProductOption,
  ContractRevisionItem,
} from "./types";

const CONTRACT_ACTION_LABEL: Record<string, string> = {
  "trade.contract.created": "创建合同",
  "trade.contract.updated": "修改合同",
  "trade.contract.submit": "提交审批",
  "trade.contract.approve": "审批通过",
  "trade.contract.reject": "审批退回",
  "trade.contract.reopen": "进入修改",
  "trade.contract.deleted": "删除合同",
  "trade.contract.ship": "登记出货",
  "trade.contract.shipment_deleted": "删除出货记录",
  "trade.contract.complete": "完成合同",
  "trade.contract.cancel": "取消合同",
  "trade.contract.archive": "归档合同",
  "trade.contract.duplicated": "复制合同",
  "trade.contract.document_uploaded": "上传相关文件",
  "trade.contract.document_deleted": "删除相关文件",
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function stringRecord(value: unknown): Record<string, string> {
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

function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

/** jsonb → 合同抬头快照；历史合同为空时返回 null，由默认抬头兜底 */
function mapLetterheadSnapshot(raw: unknown): ContractLetterheadSnapshot | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const source = raw as Record<string, unknown>;
  const text = (key: string) => (typeof source[key] === "string" ? (source[key] as string) : "");
  if (!text("companyName") && !text("letterheadId")) {
    return null;
  }
  return {
    letterheadId: text("letterheadId"),
    name: text("name"),
    companyName: text("companyName"),
    address: text("address"),
    addressEn: text("addressEn"),
    website: text("website"),
    logoKey: typeof source.logoKey === "string" && source.logoKey ? source.logoKey : null,
    logoMime: typeof source.logoMime === "string" && source.logoMime ? source.logoMime : null,
    capturedAt: text("capturedAt"),
    contactUserId: text("contactUserId"),
    contactName: text("contactName"),
    contactEmail: text("contactEmail"),
    contactPhone: text("contactPhone"),
  };
}

export async function loadContractFormOptions(): Promise<ContractFormOptions> {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  return await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "trade:contract_write", {
      kind: "contract",
      departmentId: context.activeDepartmentId ?? null,
      ownerUserId: context.userId,
    });

    const accounts = await client.query<{
      id: string;
      code: string;
      name: string;
      grade: string | null;
    }>(
      `select a.id, a.code, a.name, a.grade
         from crm_accounts a
        where a.tenant_id = $1 and a.archived_at is null
        order by a.name
        limit 500`,
      [context.tenantId],
    );
    const members = await client.query<{ id: string; name: string; department_name: string }>(
      `select distinct u.id, u.name, d.name as department_name
         from users u
         join memberships m
           on m.user_id = u.id
          and m.status = 'active'
          and m.tenant_id = $1
         join departments d on d.id = m.department_id
        where u.status = 'active'
        order by u.name
        limit 500`,
      [context.tenantId],
    );

    const dictionaries = await client.query<{
      dict_type: string;
      label: string;
      label_en: string | null;
    }>(
      `select dict_type, label, label_en
         from trade_dictionaries
        where tenant_id = $1 and enabled
          and dict_type in (
            'currency', 'price_term', 'payment_term', 'payment_method',
            'shipping_method', 'port_of_loading', 'port_of_discharge',
            'packaging_type'
          )
        order by dict_type, sort, code`,
      [context.tenantId],
    );
    const labels = (type: string) =>
      dictionaries.rows
        .filter((row) => row.dict_type === type)
        .map((row) => ({
          value: row.label,
          label: row.label_en || row.label,
        }));
    // 币种显示名可带中文（USD 美元），合同落库只要 3 位代码，按 value 去重
    const currencyOptions = [
      ...new Map(
        dictionaries.rows
          .filter((row) => row.dict_type === "currency")
          .map((row) => {
            const value = crmCurrencyValue(row.label);
            return [value, { value, label: row.label_en || row.label }] as const;
          }),
      ).values(),
    ];

    const paymentAccounts = await client.query<{
      id: string;
      method: string;
      currency: string | null;
      beneficiary: string | null;
      bank_name: string | null;
      bank_address: string | null;
      account_number: string | null;
      swift_code: string | null;
      paypal_email: string | null;
      wu_receiver_name: string | null;
      wu_receiver_country: string | null;
      wu_receiver_phone: string | null;
      is_default: boolean;
    }>(
      `select id, method, currency, beneficiary, bank_name, bank_address,
              account_number, swift_code, paypal_email, wu_receiver_name,
              wu_receiver_country, wu_receiver_phone, is_default
         from company_payment_accounts
        where tenant_id = $1 and enabled
        order by method, is_default desc, sort, created_at`,
      [context.tenantId],
    );

    const termTemplates = await client.query<{
      id: string;
      name: string;
      sections: Record<string, string> | null;
      is_default: boolean;
      legal_approved: boolean;
    }>(
      `select id, name, sections, is_default, legal_approved
         from contract_term_templates
        where tenant_id = $1 and status = 'active'
        order by is_default desc, sort, created_at`,
      [context.tenantId],
    );

    return {
      accounts: accounts.rows.map((row) => ({
        id: row.id,
        code: row.code,
        name: row.name,
        grade: row.grade ?? "",
      })) satisfies ContractAccountOption[],
      members: members.rows.map((row) => ({
        id: row.id,
        name: row.name,
        departmentName: row.department_name,
      })) satisfies ContractMemberOption[],
      dictionaries: {
        currency: currencyOptions,
        priceTerm: labels("price_term"),
        portLoading: labels("port_of_loading"),
        portDestination: labels("port_of_discharge"),
        paymentTerm: labels("payment_term"),
        paymentMethod: labels("payment_method"),
        transportMode: labels("shipping_method"),
        packagingType: labels("packaging_type"),
      },
      paymentAccounts: paymentAccounts.rows.map((row) => ({
        id: row.id,
        method: row.method,
        currency: row.currency ?? "",
        beneficiary: row.beneficiary ?? "",
        bankName: row.bank_name ?? "",
        bankAddress: row.bank_address ?? "",
        accountNumber: row.account_number ?? "",
        swiftCode: row.swift_code ?? "",
        paypalEmail: row.paypal_email ?? "",
        wuReceiverName: row.wu_receiver_name ?? "",
        wuReceiverCountry: row.wu_receiver_country ?? "",
        wuReceiverPhone: row.wu_receiver_phone ?? "",
        isDefault: row.is_default,
      })),
      termTemplates: termTemplates.rows.map((row) => ({
        id: row.id,
        name: row.name,
        sections: row.sections ?? {},
        isDefault: row.is_default,
        legalApproved: row.legal_approved,
      })),
    } satisfies ContractFormOptions;
  });
}

/** 合同可选抬头：返回精简字段，停用抬头仍展示但不可选 */
export async function loadContractLetterheads(): Promise<ContractLetterheadOptions> {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  return await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "trade:contract_write", {
      kind: "contract",
      departmentId: context.activeDepartmentId ?? null,
      ownerUserId: context.userId,
    });
    const records = await listCompanyLetterheads(client, context.tenantId);
    const fallback = await getDefaultCompanyLetterhead(client, context.tenantId);
    return {
      letterheads: records.map((record) => ({
        id: record.id,
        name: record.name,
        companyName: record.companyName,
        address: record.address,
        addressEn: record.addressEn,
        website: record.website,
        isDefault: record.isDefault,
        status: record.status,
        logoKey: record.logoKey,
        logoMime: record.logoMime,
      })),
      defaultId: fallback?.id ?? null,
    } satisfies ContractLetterheadOptions;
  });
}

/**
 * 合同「对外联系方式」候选成员，与报价单同一权限口径：
 * L3 仅本人；L2 本人 + 同部门 L3；L1 为全租户在岗成员（前端支持检索）。
 */
export async function loadContractContactMembers(): Promise<ContractLetterheadContactOption[]> {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  return await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "trade:contract_write", {
      kind: "contract",
      departmentId: context.activeDepartmentId ?? null,
      ownerUserId: context.userId,
    });
    const members = await listSelectableQuoteContacts(client, context);
    return members.map((member) => ({
      id: member.id,
      name: member.name,
      email: member.email,
      phone: member.phone,
      departmentName: member.departmentName,
      level: member.level,
    })) satisfies ContractLetterheadContactOption[];
  });
}

export async function loadContractContacts(accountId: string): Promise<ContractContactOption[]> {
  if (!UUID_PATTERN.test(accountId)) {
    return [];
  }
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  return await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "trade:contract_write", {
      kind: "contract",
      departmentId: context.activeDepartmentId ?? null,
      ownerUserId: context.userId,
    });
    const contacts = await client.query<{
      id: string;
      name: string;
      email: string | null;
      is_primary: boolean;
    }>(
      `select c.id, c.name, c.email, c.is_primary
         from crm_contacts c
        where c.tenant_id = $1 and c.account_id = $2
        order by c.is_primary desc, c.name
        limit 200`,
      [context.tenantId, accountId],
    );
    return contacts.rows.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email ?? "",
      isPrimary: row.is_primary,
    }));
  });
}

export async function searchContractProducts(keyword: string): Promise<ContractProductOption[]> {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);
  const trimmed = keyword.trim().slice(0, 60);

  return await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "trade:product_read", {
      kind: "product",
      departmentId: context.activeDepartmentId ?? null,
    });
    const values: unknown[] = [context.tenantId];
    let condition = "p.status = 'active'";
    if (trimmed) {
      values.push(likePattern(trimmed));
      condition += ` and (p.code ilike $${values.length} or p.name ilike $${values.length}
        or coalesce(p.name_cn, '') ilike $${values.length})`;
    }
    const products = await client.query<{
      id: string;
      code: string;
      name: string;
      name_cn: string | null;
      spec_cn: string | null;
      unit: string | null;
      hs_code: string | null;
      ref_price: string | null;
      currency: string;
      pack_qty: string | null;
      pack_unit: string | null;
      carton_gross: string | null;
      volume: string | null;
      image_key: string | null;
    }>(
      `select p.id, p.code, p.name, p.name_cn, p.spec_cn, p.unit, p.hs_code,
              p.ref_price::text as ref_price, p.currency,
              p.pack_qty::text as pack_qty, p.pack_unit,
              p.carton_gross::text as carton_gross, p.volume::text as volume, p.image_key
         from products p
        where p.tenant_id = $1 and ${condition}
        order by p.code
        limit 30`,
      values,
    );
    return products.rows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      nameCn: row.name_cn ?? "",
      specCn: row.spec_cn ?? "",
      unit: row.unit ?? "",
      hsCode: row.hs_code ?? "",
      refPrice: row.ref_price ?? "",
      currency: row.currency,
      packQty: row.pack_qty ?? "",
      packUnit: row.pack_unit ?? "",
      cartonGross: row.carton_gross ?? "",
      volume: row.volume ?? "",
      imageKey: row.image_key ?? "",
    }));
  });
}

/** 读取合同详情（含敏感字段，由 app.contract_financials 在库内按权限裁剪） */
export async function loadContractDetail(contractId: string): Promise<ContractDetail | null> {
  if (!UUID_PATTERN.test(contractId)) {
    return null;
  }
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  return await withUserContext(context, async (client) => {
    const base = await client.query<{ department_id: string; sales_user_id: string | null }>(
      "select department_id, sales_user_id from contracts where id = $1 and tenant_id = $2",
      [contractId, context.tenantId],
    );
    const baseRow = base.rows[0];
    if (!baseRow) {
      return null;
    }
    await requireContextPermission(client, context, "trade:contract_read", {
      kind: "contract",
      id: contractId,
      departmentId: baseRow.department_id,
      ownerUserId: baseRow.sales_user_id,
    });

    const header = await client.query<{
      id: string;
      code: string;
      status: string;
      revision_no: number;
      from_quote_id: string | null;
      quote_code: string | null;
      contract_date: string;
      latest_ship_date: string | null;
      sales_user_id: string | null;
      account_id: string;
      contact_id: string | null;
      account_address: string | null;
      exporter: string | null;
      exporter_address: string | null;
      exporter_phone: string | null;
      transport_mode: string | null;
      customs_code: string | null;
      execution_status: string;
      port_loading: string | null;
      port_destination: string | null;
      currency: string;
      fx_rate: string | null;
      price_term: string | null;
      price_term_note: string | null;
      payment_term: string | null;
      payment_method: string | null;
      payment_account_id: string | null;
      payment_snapshot: unknown;
      subtotal_amount: string;
      discount_amount: string;
      freight_amount: string;
      other_charges_amount: string;
      terms_template_id: string | null;
      buyer_snapshot: unknown;
      bank_account: string | null;
      bank_name: string | null;
      shipping_deadline: string | null;
      documents_note: string | null;
      inspection_note: string | null;
      special_note: string | null;
      remark: string | null;
      expected_ratio: string | null;
      exporter_signature: string | null;
      importer_signature: string | null;
      display_info: unknown;
      terms: unknown;
      other_info: unknown;
      letterhead_snapshot: unknown;
      approval_required: boolean;
      signed_at: Date | null;
    }>(
      `select id, code, status, revision_no, from_quote_id, quote_code,
              contract_date::text as contract_date, latest_ship_date::text as latest_ship_date,
              sales_user_id, account_id, contact_id, account_address, exporter, exporter_address,
              exporter_phone, transport_mode, customs_code, execution_status,
              port_loading, port_destination, currency,
              fx_rate::text as fx_rate, price_term, price_term_note, payment_term,
              payment_method, payment_account_id, payment_snapshot,
              subtotal_amount::text as subtotal_amount,
              discount_amount::text as discount_amount,
              freight_amount::text as freight_amount,
              other_charges_amount::text as other_charges_amount,
              terms_template_id, buyer_snapshot,
              bank_account, bank_name, shipping_deadline, documents_note, inspection_note,
              special_note, remark, expected_ratio::text as expected_ratio,
              exporter_signature, importer_signature, display_info, terms, other_info,
              letterhead_snapshot, approval_required, signed_at
         from contracts
        where id = $1 and tenant_id = $2`,
      [contractId, context.tenantId],
    );
    const row = header.rows[0];
    if (!row) {
      return null;
    }

    const items = await client.query<{
      id: string;
      product_id: string | null;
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
      packaging_type: string | null;
      packaging_note: string | null;
      unit_price: string;
      qty: string;
      amount: string;
      shipped_qty: string;
      remaining_qty: string;
      pack_qty: string | null;
      pack_unit: string | null;
      carton_qty: string | null;
      carton_unit: string | null;
      gross_weight: string | null;
      net_weight: string | null;
      length: string | null;
      width: string | null;
      height: string | null;
      volume: string | null;
      image_key: string | null;
      remark: string | null;
    }>(
      `select id, product_id, product_code, customer_sku, hs_code, name_cn, name_en, spec_cn,
              model, material, brand, lead_time, moq, carton_spec, unit,
              color, packaging_type, packaging_note,
              unit_price::text as unit_price, qty::text as qty, amount::text as amount,
              shipped_qty::text as shipped_qty, remaining_qty::text as remaining_qty,
              pack_qty::text as pack_qty, pack_unit, carton_qty::text as carton_qty,
              carton_unit, gross_weight::text as gross_weight, net_weight::text as net_weight,
              length::text as length, width::text as width, height::text as height,
              volume::text as volume, image_key, remark
         from contract_items
        where contract_id = $1 and tenant_id = $2
        order by line_no`,
      [contractId, context.tenantId],
    );

    const documents = await client.query<{
      id: string;
      name: string;
      mime: string | null;
      size_bytes: number;
      created_at: Date;
      kind: string;
    }>(
      `select id, name, mime, size_bytes, created_at, kind
         from contract_documents
        where contract_id = $1 and tenant_id = $2
        order by created_at desc`,
      [contractId, context.tenantId],
    );

    const shipments = await client.query<{
      id: string;
      invoice_no: string | null;
      ship_date: string;
      transport_mode: string | null;
      port_loading: string | null;
      port_destination: string | null;
      bl_no: string | null;
      documents_note: string | null;
      remark: string | null;
      created_at: Date;
    }>(
      `select id, invoice_no, ship_date::text as ship_date, transport_mode, port_loading,
              port_destination, bl_no, documents_note, remark, created_at
         from contract_shipments
        where contract_id = $1 and tenant_id = $2
        order by ship_date desc, created_at desc`,
      [contractId, context.tenantId],
    );
    const shipmentIds = shipments.rows.map((row) => row.id);
    type ShipmentItemRow = {
      id: string;
      shipment_id: string;
      contract_item_id: string;
      qty: string;
      amount: string | null;
      carton_20ft_single: number;
      carton_20ft_double: number;
      carton_20ft_bulk: number;
      carton_net_weight: string | null;
      carton_gross_weight: string | null;
      remark: string | null;
      product_code: string | null;
      name_cn: string | null;
      spec_cn: string | null;
      unit: string | null;
    };
    const shipmentItems =
      shipmentIds.length > 0
        ? await client.query<ShipmentItemRow>(
            `select si.id, si.shipment_id, si.contract_item_id, si.qty::text as qty,
                    si.amount::text as amount,
                    si.carton_20ft_single, si.carton_20ft_double, si.carton_20ft_bulk,
                    si.carton_net_weight::text as carton_net_weight,
                    si.carton_gross_weight::text as carton_gross_weight,
                    si.remark,
                    ci.product_code, ci.name_cn, ci.spec_cn, ci.unit
               from contract_shipment_items si
               left join contract_items ci on ci.id = si.contract_item_id
              where si.shipment_id = any($1::uuid[]) and si.tenant_id = $2
              order by si.created_at`,
            [shipmentIds, context.tenantId],
          )
        : { rows: [] as ShipmentItemRow[] };
    const shipmentItemsByShipment = new Map<string, typeof shipmentItems.rows>();
    for (const item of shipmentItems.rows) {
      const bucket = shipmentItemsByShipment.get(item.shipment_id) ?? [];
      bucket.push(item);
      shipmentItemsByShipment.set(item.shipment_id, bucket);
    }

    const milestones = await client.query<{
      id: string;
      seq: number;
      name: string;
      planned_date: string | null;
      actual_date: string | null;
      status: string;
      remark: string | null;
    }>(
      `select id, seq, name, planned_date::text as planned_date, actual_date::text as actual_date,
              status, remark
         from contract_milestones
        where contract_id = $1 and tenant_id = $2
        order by seq, created_at`,
      [contractId, context.tenantId],
    );

    const paymentPlans = await client.query<{
      id: string;
      seq: number;
      name: string;
      due_date: string | null;
      ratio: string | null;
      amount: string;
      currency: string;
      status: string;
      received_amount: string;
      remark: string | null;
    }>(
      `select id, seq, name, due_date::text as due_date, ratio::text as ratio,
              amount::text as amount, currency, status, received_amount::text as received_amount, remark
         from contract_payment_plans
        where contract_id = $1 and tenant_id = $2
        order by seq, created_at`,
      [contractId, context.tenantId],
    );

    const financials = await client.query<{ data: Record<string, unknown> | null }>(
      "select app.contract_financials($1) as data",
      [contractId],
    );
    const financialData = financials.rows[0]?.data ?? null;
    const profits = (financialData?.profits ?? {}) as Record<string, unknown>;
    const rawFx = financialData?.internal_fx_rate;

    const detailItems: ContractDetailItem[] = items.rows.map((item) => ({
      id: item.id,
      productId: item.product_id ?? "",
      productCode: item.product_code ?? "",
      customerSku: item.customer_sku ?? "",
      hsCode: item.hs_code ?? "",
      nameCn: item.name_cn ?? "",
      nameEn: item.name_en ?? "",
      specCn: item.spec_cn ?? "",
      model: item.model ?? "",
      material: item.material ?? "",
      brand: item.brand ?? "",
      leadTime: item.lead_time ?? "",
      moq: item.moq ?? "",
      cartonSpec: item.carton_spec ?? "",
      unit: item.unit ?? "",
      color: item.color ?? "",
      packagingType: item.packaging_type ?? "",
      packagingNote: item.packaging_note ?? "",
      unitPrice: item.unit_price,
      qty: item.qty,
      amount: item.amount,
      shippedQty: item.shipped_qty,
      remainingQty: item.remaining_qty,
      packQty: item.pack_qty ?? "",
      packUnit: item.pack_unit ?? "",
      cartonQty: item.carton_qty ?? "",
      cartonUnit: item.carton_unit ?? "",
      grossWeight: item.gross_weight ?? "",
      netWeight: item.net_weight ?? "",
      length: item.length ?? "",
      width: item.width ?? "",
      height: item.height ?? "",
      volume: item.volume ?? "",
      profitRate:
        profits[item.id] === null || profits[item.id] === undefined
          ? ""
          : String(profits[item.id]),
      imageKey: item.image_key ?? "",
      remark: item.remark ?? "",
    }));

    return {
      id: row.id,
      code: row.code,
      status: row.status,
      revisionNo: row.revision_no,
      signedAt: row.signed_at ? row.signed_at.toISOString() : "",
      fromQuoteId: row.from_quote_id ?? "",
      quoteCode: row.quote_code ?? "",
      contractDate: row.contract_date,
      latestShipDate: row.latest_ship_date ?? "",
      salesUserId: row.sales_user_id ?? "",
      accountId: row.account_id,
      contactId: row.contact_id ?? "",
      accountAddress: row.account_address ?? "",
      exporter: row.exporter ?? "",
      exporterAddress: row.exporter_address ?? "",
      exporterPhone: row.exporter_phone ?? "",
      transportMode: row.transport_mode ?? "",
      customsCode: row.customs_code ?? "",
      portLoading: row.port_loading ?? "",
      portDestination: row.port_destination ?? "",
      currency: row.currency,
      fxRate: row.fx_rate ?? "",
      internalFxRate: rawFx === null || rawFx === undefined ? "" : String(rawFx),
      priceTerm: row.price_term ?? "",
      priceTermNote: row.price_term_note ?? "",
      paymentTerm: row.payment_term ?? "",
      paymentMethod: row.payment_method ?? "",
      paymentAccountId: row.payment_account_id ?? "",
      paymentSnapshot:
        row.payment_snapshot && typeof row.payment_snapshot === "object"
          ? (row.payment_snapshot as Record<string, unknown>)
          : null,
      subtotalAmount: row.subtotal_amount,
      discountAmount: row.discount_amount,
      freightAmount: row.freight_amount,
      otherChargesAmount: row.other_charges_amount,
      termsTemplateId: row.terms_template_id ?? "",
      buyerSnapshot:
        row.buyer_snapshot && typeof row.buyer_snapshot === "object"
          ? (row.buyer_snapshot as Record<string, string>)
          : null,
      bankAccount: row.bank_account ?? "",
      bankName: row.bank_name ?? "",
      shippingDeadline: row.shipping_deadline ?? "",
      documentsNote: row.documents_note ?? "",
      inspectionNote: row.inspection_note ?? "",
      specialNote: row.special_note ?? "",
      remark: row.remark ?? "",
      expectedRatio: row.expected_ratio ?? "",
      exporterSignature: row.exporter_signature ?? "",
      importerSignature: row.importer_signature ?? "",
      displayInfo: stringRecord(row.display_info),
      terms: stringRecord(row.terms),
      otherInfo: stringRecord(row.other_info),
      approvalRequired: row.approval_required,
      executionStatus: row.execution_status,
      letterhead: mapLetterheadSnapshot(row.letterhead_snapshot),
      items: detailItems,
      documents: documents.rows.map((item) => ({
        id: item.id,
        name: item.name,
        mime: item.mime ?? "",
        sizeBytes: Number(item.size_bytes ?? 0),
        createdAt: item.created_at.toISOString(),
        kind: item.kind,
      })),
      shipments: shipments.rows.map((shipment) => ({
        id: shipment.id,
        invoiceNo: shipment.invoice_no ?? "",
        shipDate: shipment.ship_date,
        transportMode: shipment.transport_mode ?? "",
        portLoading: shipment.port_loading ?? "",
        portDestination: shipment.port_destination ?? "",
        blNo: shipment.bl_no ?? "",
        documentsNote: shipment.documents_note ?? "",
        remark: shipment.remark ?? "",
        createdAt: shipment.created_at.toISOString(),
        items: (shipmentItemsByShipment.get(shipment.id) ?? []).map((item) => ({
          id: item.id,
          contractItemId: item.contract_item_id,
          productCode: item.product_code ?? "",
          nameCn: item.name_cn ?? "",
          specCn: item.spec_cn ?? "",
          unit: item.unit ?? "",
          qty: item.qty,
          amount: item.amount ?? "",
          carton20ftSingle: String(item.carton_20ft_single ?? 0),
          carton20ftDouble: String(item.carton_20ft_double ?? 0),
          carton20ftBulk: String(item.carton_20ft_bulk ?? 0),
          cartonNetWeight: item.carton_net_weight ?? "",
          cartonGrossWeight: item.carton_gross_weight ?? "",
          remark: item.remark ?? "",
        })),
      })),
      milestones: milestones.rows.map((milestone) => ({
        id: milestone.id,
        seq: milestone.seq,
        name: milestone.name,
        plannedDate: milestone.planned_date ?? "",
        actualDate: milestone.actual_date ?? "",
        status: milestone.status,
        remark: milestone.remark ?? "",
      })),
      paymentPlans: paymentPlans.rows.map((plan) => ({
        id: plan.id,
        seq: plan.seq,
        name: plan.name,
        dueDate: plan.due_date ?? "",
        ratio: plan.ratio ?? "",
        amount: plan.amount,
        currency: plan.currency,
        status: plan.status,
        receivedAmount: plan.received_amount,
        remark: plan.remark ?? "",
      })),
    } satisfies ContractDetail;
  });
}

/** 合同相关文件（上传/删除后局部刷新） */
export async function loadContractDocuments(contractId: string): Promise<ContractDocumentItem[]> {
  if (!UUID_PATTERN.test(contractId)) {
    return [];
  }
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  return await withUserContext(context, async (client) => {
    const rows = await client.query<{
      id: string;
      name: string;
      mime: string | null;
      size_bytes: number;
      created_at: Date;
      kind: string;
    }>(
      `select id, name, mime, size_bytes, created_at, kind
         from contract_documents
        where contract_id = $1 and tenant_id = $2
        order by created_at desc`,
      [contractId, context.tenantId],
    );
    return rows.rows.map((item) => ({
      id: item.id,
      name: item.name,
      mime: item.mime ?? "",
      sizeBytes: Number(item.size_bytes ?? 0),
      createdAt: item.created_at.toISOString(),
      kind: item.kind,
    }));
  });
}

/** 合同修改历史：直接读审计事件，覆盖状态流转、出货与文件变更 */
export async function loadContractAudit(contractId: string): Promise<ContractAuditItem[]> {
  if (!UUID_PATTERN.test(contractId)) {
    return [];
  }
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  return await withUserContext(context, async (client) => {
    const base = await client.query<{ department_id: string; sales_user_id: string | null }>(
      "select department_id, sales_user_id from contracts where id = $1 and tenant_id = $2",
      [contractId, context.tenantId],
    );
    const row = base.rows[0];
    if (!row) {
      return [];
    }
    await requireContextPermission(client, context, "trade:contract_read", {
      kind: "contract",
      id: contractId,
      departmentId: row.department_id,
      ownerUserId: row.sales_user_id,
    });

    const events = await client.query<{
      id: string;
      action: string;
      payload: Record<string, unknown> | null;
      created_at: Date;
      actor_name: string | null;
    }>(
      `select a.id, a.action, a.payload, a.created_at, u.name as actor_name
         from audit_events a
         left join users u on u.id = a.actor_user_id
        where a.tenant_id = $1
          and a.target_type = 'contract'
          and a.target_id = $2
        order by a.created_at desc
        limit 100`,
      [context.tenantId, contractId],
    );

    return events.rows.map((event) => {
      const payload = (event.payload ?? {}) as Record<string, unknown>;
      const text = (key: string) => (typeof payload[key] === "string" ? (payload[key] as string) : "");
      return {
        id: event.id,
        action: event.action,
        actionLabel: CONTRACT_ACTION_LABEL[event.action] ?? event.action,
        actorName: event.actor_name ?? "系统",
        fromStatus: text("from"),
        toStatus: text("to"),
        note: text("reason"),
        createdAt: event.created_at.toISOString(),
      } satisfies ContractAuditItem;
    });
  });
}

/** 合同版本快照：每次保存非草稿合同都会写 contract_revisions */
export async function loadContractRevisions(contractId: string): Promise<ContractRevisionItem[]> {
  if (!UUID_PATTERN.test(contractId)) {
    return [];
  }
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  return await withUserContext(context, async (client) => {
    const base = await client.query<{ department_id: string; sales_user_id: string | null }>(
      "select department_id, sales_user_id from contracts where id = $1 and tenant_id = $2",
      [contractId, context.tenantId],
    );
    const row = base.rows[0];
    if (!row) {
      return [];
    }
    await requireContextPermission(client, context, "trade:contract_read", {
      kind: "contract",
      id: contractId,
      departmentId: row.department_id,
      ownerUserId: row.sales_user_id,
    });

    const revisions = await client.query<{
      id: string;
      revision_no: number;
      status: string | null;
      currency: string | null;
      total_amount: string | null;
      item_count: number;
      created_by_name: string | null;
      created_at: Date;
    }>(
      `select r.id, r.revision_no,
              r.snapshot->'quote'->>'status' as status,
              r.snapshot->'quote'->>'currency' as currency,
              r.snapshot->'quote'->>'total_amount' as total_amount,
              coalesce(jsonb_array_length(
                case when jsonb_typeof(r.snapshot->'items') = 'array' then r.snapshot->'items' else '[]'::jsonb end
              ), 0) as item_count,
              u.name as created_by_name,
              r.created_at
         from contract_revisions r
         left join users u on u.id = r.created_by
        where r.contract_id = $1 and r.tenant_id = $2
        order by r.revision_no desc
        limit 50`,
      [contractId, context.tenantId],
    );

    return revisions.rows.map((item) => ({
      id: item.id,
      revisionNo: item.revision_no,
      status: item.status ?? "",
      currency: item.currency ?? "",
      totalAmount: item.total_amount ?? "0",
      itemCount: Number(item.item_count ?? 0),
      createdByName: item.created_by_name ?? "系统",
      createdAt: item.created_at.toISOString(),
    })) satisfies ContractRevisionItem[];
  });
}
