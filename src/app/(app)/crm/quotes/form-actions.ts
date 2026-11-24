"use server";

import { headers } from "next/headers";

import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { requireContextPermission } from "@/lib/permissions/server";

import type {
  QuoteAccountOption,
  QuoteConfirmationItem,
  QuoteContactOption,
  QuoteDetail,
  QuoteDetailItem,
  QuoteDocumentItem,
  QuoteEvidenceType,
  QuoteFormOptions,
  QuoteMemberOption,
  QuoteProductOption,
  QuoteRevisionSummary,
  QuoteSendContext,
} from "./types";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

/** 编辑器打开时的一次性选项：可见客户与在岗成员 */
export async function loadQuoteFormOptions(): Promise<QuoteFormOptions> {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  return await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "trade:quote_write", {
      kind: "quote",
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

    return {
      accounts: accounts.rows.map((row) => ({
        id: row.id,
        code: row.code,
        name: row.name,
        grade: row.grade ?? "",
      })),
      members: members.rows.map((row) => ({
        id: row.id,
        name: row.name,
        departmentName: row.department_name,
      })),
    } satisfies QuoteFormOptions;
  });
}

/** 某客户下的联系人；RLS 跟随客户可见性 */
export async function loadQuoteContacts(accountId: string): Promise<QuoteContactOption[]> {
  if (!UUID_PATTERN.test(accountId)) {
    return [];
  }
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  return await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "trade:quote_write", {
      kind: "quote",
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

/** 产品选择器：按代码 / 中英文名称模糊搜索，返回当前账号可见的产品 */
export async function searchQuoteProducts(keyword: string): Promise<QuoteProductOption[]> {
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

/** 读取报价单详情（含敏感字段，由 app.quote_financials 在库内按权限裁剪） */
export async function loadQuoteDetail(quoteId: string): Promise<QuoteDetail | null> {
  if (!UUID_PATTERN.test(quoteId)) {
    return null;
  }
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  return await withUserContext(context, async (client) => {
    const base = await client.query<{ department_id: string; sales_user_id: string | null }>(
      "select department_id, sales_user_id from quotes where id = $1 and tenant_id = $2",
      [quoteId, context.tenantId],
    );
    const baseRow = base.rows[0];
    if (!baseRow) {
      return null;
    }
    await requireContextPermission(client, context, "trade:quote_read", {
      kind: "quote",
      id: quoteId,
      departmentId: baseRow.department_id,
      ownerUserId: baseRow.sales_user_id,
    });

    const header = await client.query<{
      id: string;
      code: string;
      status: string;
      revision_no: number;
      quote_date: string;
      valid_until: string | null;
      sales_user_id: string | null;
      account_id: string;
      contact_id: string | null;
      inquiry_ref: string | null;
      exporter: string | null;
      brand: string | null;
      currency: string;
      fx_rate: string | null;
      price_term: string | null;
      price_term_note: string | null;
      payment_term: string | null;
      port_loading: string | null;
      port_destination: string | null;
      bank_account: string | null;
      bank_name: string | null;
      remark: string | null;
      contract_code: string | null;
      sent_to: string | null;
    }>(
      `select q.id, q.code, q.status, q.revision_no, q.quote_date::text as quote_date,
              q.valid_until::text as valid_until, q.sales_user_id, q.account_id, q.contact_id,
              q.inquiry_ref, q.exporter, q.brand, q.currency, q.fx_rate::text as fx_rate,
              q.price_term, q.price_term_note, q.payment_term, q.port_loading,
              q.port_destination, q.bank_account, q.bank_name, q.remark,
              q.contract_code, q.sent_to
         from quotes q
        where q.id = $1 and q.tenant_id = $2`,
      [quoteId, context.tenantId],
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
      unit_price: string;
      qty: string;
      amount: string;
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
              model, material, brand, lead_time, moq, carton_spec,
              unit, unit_price::text as unit_price, qty::text as qty, amount::text as amount,
              pack_qty::text as pack_qty, pack_unit, carton_qty::text as carton_qty,
              carton_unit, gross_weight::text as gross_weight, net_weight::text as net_weight,
              length::text as length, width::text as width, height::text as height,
              volume::text as volume, image_key, remark
         from quote_items
        where quote_id = $1 and tenant_id = $2
        order by line_no`,
      [quoteId, context.tenantId],
    );

    const documents = await client.query<{
      id: string;
      name: string;
      mime: string | null;
      size_bytes: number;
      created_at: Date;
    }>(
      `select id, name, mime, size_bytes, created_at
         from quote_documents
        where quote_id = $1 and tenant_id = $2
        order by created_at desc`,
      [quoteId, context.tenantId],
    );

    const confirmations = await client.query<{
      id: string;
      evidence_type: QuoteEvidenceType;
      note: string | null;
      file_name: string | null;
      file_mime: string | null;
      file_size_bytes: number | null;
      created_at: Date;
      created_by_name: string | null;
    }>(
      `select c.id, c.evidence_type, c.note, c.file_name, c.file_mime, c.file_size_bytes,
              c.created_at, u.name as created_by_name
         from quote_confirmations c
         left join users u on u.id = c.created_by
        where c.quote_id = $1 and c.tenant_id = $2
        order by c.created_at desc`,
      [quoteId, context.tenantId],
    );

    const financials = await client.query<{ data: Record<string, unknown> | null }>(
      "select app.quote_financials($1) as data",
      [quoteId],
    );
    const financialData = financials.rows[0]?.data ?? null;
    const profits = (financialData?.profits ?? {}) as Record<string, unknown>;
    const rawFx = financialData?.internal_fx_rate;

    const detailItems: QuoteDetailItem[] = items.rows.map((item) => ({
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
      unitPrice: item.unit_price,
      qty: item.qty,
      amount: item.amount,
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
      quoteDate: row.quote_date,
      validUntil: row.valid_until ?? "",
      salesUserId: row.sales_user_id ?? "",
      accountId: row.account_id,
      contactId: row.contact_id ?? "",
      inquiryRef: row.inquiry_ref ?? "",
      exporter: row.exporter ?? "",
      brand: row.brand ?? "",
      currency: row.currency,
      fxRate: row.fx_rate ?? "",
      internalFxRate: rawFx === null || rawFx === undefined ? "" : String(rawFx),
      priceTerm: row.price_term ?? "",
      priceTermNote: row.price_term_note ?? "",
      paymentTerm: row.payment_term ?? "",
      portLoading: row.port_loading ?? "",
      portDestination: row.port_destination ?? "",
      bankAccount: row.bank_account ?? "",
      bankName: row.bank_name ?? "",
      remark: row.remark ?? "",
      contractCode: row.contract_code ?? "",
      sentTo: row.sent_to ?? "",
      items: detailItems,
      documents: documents.rows.map((item) => ({
        id: item.id,
        name: item.name,
        mime: item.mime ?? "",
        sizeBytes: Number(item.size_bytes ?? 0),
        createdAt: item.created_at.toISOString(),
      })) satisfies QuoteDocumentItem[],
      confirmations: confirmations.rows.map((item) => ({
        id: item.id,
        evidenceType: item.evidence_type,
        note: item.note ?? "",
        fileName: item.file_name ?? "",
        fileMime: item.file_mime ?? "",
        fileSizeBytes: Number(item.file_size_bytes ?? 0),
        createdAt: item.created_at.toISOString(),
        createdByName: item.created_by_name ?? "",
      })) satisfies QuoteConfirmationItem[],
    } satisfies QuoteDetail;
  });
}

/** 发送邮件弹窗的一次性上下文：可发件邮箱、默认收件人与报价摘要 */
export async function loadQuoteSendContext(quoteId: string): Promise<QuoteSendContext | null> {
  if (!UUID_PATTERN.test(quoteId)) {
    return null;
  }
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  return await withUserContext(context, async (client) => {
    const quote = await client.query<{
      id: string;
      code: string;
      department_id: string;
      sales_user_id: string | null;
      account_id: string;
      account_name: string | null;
      contact_name: string | null;
      contact_email: string | null;
      account_email: string | null;
      currency: string;
      total_amount: string;
    }>(
      `select q.id, q.code, q.department_id, q.sales_user_id, q.account_id,
              a.name as account_name, c.name as contact_name, c.email as contact_email,
              a.email as account_email, q.currency, q.total_amount::text as total_amount
         from quotes q
         left join crm_accounts a on a.id = q.account_id
         left join crm_contacts c on c.id = q.contact_id
        where q.id = $1 and q.tenant_id = $2`,
      [quoteId, context.tenantId],
    );
    const row = quote.rows[0];
    if (!row) {
      return null;
    }
    await requireContextPermission(client, context, "trade:quote_write", {
      kind: "quote",
      id: quoteId,
      departmentId: row.department_id,
      ownerUserId: row.sales_user_id,
    });

    const accounts = await client.query<{
      id: string;
      email: string;
      display_name: string | null;
      department_name: string | null;
    }>(
      `select a.id, a.email, a.display_name, d.name as department_name
         from mail_accounts a
         left join departments d on d.id = a.department_id
        where a.tenant_id = $1
          and a.status = 'active'
          and (
            app.has_resource_capability('mail_account', a.id, 'send')
            or app.has_permission_key('mail:send')
          )
        order by a.created_at
        limit 20`,
      [context.tenantId],
    );

    const documents = await client.query<{
      id: string;
      name: string;
      mime: string | null;
      size_bytes: number;
      created_at: Date;
    }>(
      `select id, name, mime, size_bytes, created_at
         from quote_documents
        where quote_id = $1 and tenant_id = $2
        order by created_at desc`,
      [quoteId, context.tenantId],
    );

    const accountName = row.account_name?.trim() ?? "";
    return {
      accounts: accounts.rows.map((item) => ({
        id: item.id,
        email: item.email,
        displayName: item.display_name ?? "",
        departmentName: item.department_name ?? "",
      })),
      defaultTo: row.contact_email?.trim() || row.account_email?.trim() || "",
      defaultCc: "",
      defaultSubject: `报价单 ${row.code}${accountName ? ` - ${accountName}` : ""}`,
      accountName,
      contactName: row.contact_name?.trim() ?? "",
      quoteCode: row.code,
      currency: row.currency,
      totalAmount: row.total_amount,
      documents: documents.rows.map((item) => ({
        id: item.id,
        name: item.name,
        mime: item.mime ?? "",
        sizeBytes: Number(item.size_bytes ?? 0),
        createdAt: item.created_at.toISOString(),
      })),
    } satisfies QuoteSendContext;
  });
}

/** 报价相关文档（上传/删除后局部刷新，不重置编辑器其他字段） */
export async function loadQuoteDocuments(quoteId: string): Promise<QuoteDocumentItem[]> {
  if (!UUID_PATTERN.test(quoteId)) {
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
    }>(
      `select id, name, mime, size_bytes, created_at
         from quote_documents
        where quote_id = $1 and tenant_id = $2
        order by created_at desc`,
      [quoteId, context.tenantId],
    );
    return rows.rows.map((item) => ({
      id: item.id,
      name: item.name,
      mime: item.mime ?? "",
      sizeBytes: Number(item.size_bytes ?? 0),
      createdAt: item.created_at.toISOString(),
    }));
  });
}

/** 历史版本列表：只读快照摘要，供版本历史弹窗展示 */
export async function loadQuoteRevisions(quoteId: string): Promise<QuoteRevisionSummary[]> {
  if (!UUID_PATTERN.test(quoteId)) {
    return [];
  }
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  return await withUserContext(context, async (client) => {
    const quote = await client.query<{ department_id: string; sales_user_id: string | null }>(
      "select department_id, sales_user_id from quotes where id = $1 and tenant_id = $2",
      [quoteId, context.tenantId],
    );
    const base = quote.rows[0];
    if (!base) {
      return [];
    }
    await requireContextPermission(client, context, "trade:quote_read", {
      kind: "quote",
      id: quoteId,
      departmentId: base.department_id,
      ownerUserId: base.sales_user_id,
    });

    const revisions = await client.query<{
      id: string;
      revision_no: number;
      snapshot: Record<string, unknown> | null;
      created_at: Date;
      created_by_name: string | null;
    }>(
      `select r.id, r.revision_no, r.snapshot, r.created_at, u.name as created_by_name
         from quote_revisions r
         left join users u on u.id = r.created_by
        where r.quote_id = $1 and r.tenant_id = $2
        order by r.revision_no desc`,
      [quoteId, context.tenantId],
    );

    return revisions.rows.map((row) => {
      const snapshot = (row.snapshot ?? {}) as {
        quote?: Record<string, unknown>;
        items?: Array<Record<string, unknown>>;
      };
      const header = snapshot.quote ?? {};
      const items = Array.isArray(snapshot.items) ? snapshot.items : [];
      const text = (value: unknown) => (value === null || value === undefined ? "" : String(value));
      return {
        id: row.id,
        revisionNo: row.revision_no,
        createdAt: row.created_at.toISOString(),
        createdByName: row.created_by_name ?? "",
        code: text(header.code),
        quoteDate: text(header.quote_date),
        validUntil: text(header.valid_until),
        currency: text(header.currency),
        totalAmount: text(header.total_amount),
        status: text(header.status),
        itemCount: items.length,
        items: items.map((item, index) => ({
          lineNo: Number(item.line_no ?? index + 1),
          productCode: text(item.product_code),
          nameCn: text(item.name_cn),
          specCn: text(item.spec_cn),
          unit: text(item.unit),
          unitPrice: text(item.unit_price),
          qty: text(item.qty),
          amount: text(item.amount),
        })),
      } satisfies QuoteRevisionSummary;
    });
  });
}
