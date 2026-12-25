"use server";

import { createHash } from "node:crypto";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import {
  getCompanyLetterhead,
  getDefaultCompanyLetterhead,
  toLetterheadSnapshot,
  type CompanyLetterhead,
} from "@/lib/crm/letterheads";
import { resolveSelectableQuoteContact } from "@/lib/crm/quote-contact";
import { formatMoneyValue, specWithUnit } from "@/lib/crm/outward-format";
import {
  firstTierPrice,
  normalizeQuoteTiers,
  sortQuoteTiers,
  tierRangeLabel,
  validateQuoteTiers,
} from "@/lib/crm/quote-tiers";
import { resolveUserContext, withUserContext, type UserContext } from "@/lib/db/user-context";
import { loadMailSecret, loadSendAccount, sendMailCore } from "@/lib/mail/send";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission, resolveContextPermissions } from "@/lib/permissions/server";
import { deleteObject, getObject } from "@/lib/storage/local";

export type QuoteActionResult =
  | { ok: true; message: string; quoteId?: string; approvalReset?: boolean }
  | { ok: false; message: string };

export type QuoteStatusAction = "reject" | "expire" | "archive";

export interface QuoteItemInput {
  /** 已存在明细的行 id；编辑时用它增量更新，避免整表替换丢掉敏感利润率 */
  id?: string;
  productId: string;
  productCode: string;
  customerSku: string;
  hsCode: string;
  nameCn: string;
  nameEn: string;
  specCn: string;
  model: string;
  material: string;
  brand: string;
  leadTime: string;
  moq: string;
  cartonSpec: string;
  unit: string;
  color: string;
  moqQty: string;
  priceTiers: Array<{ minQty: string; maxQty: string; unitPrice: string }>;
  packagingType: string;
  packagingNote: string;
  unitPrice: string;
  qty: string;
  packQty: string;
  packUnit: string;
  cartonQty: string;
  cartonUnit: string;
  grossWeight: string;
  netWeight: string;
  length: string;
  width: string;
  height: string;
  volume: string;
  profitRate: string;
  imageKey: string;
  remark: string;
}

export interface QuoteInput {
  id?: string;
  quoteDate: string;
  validUntil: string;
  salesUserId: string;
  accountId: string;
  contactId: string;
  inquiryRef: string;
  exporter: string;
  brand: string;
  currency: string;
  fxRate: string;
  priceTerm: string;
  priceTermNote: string;
  paymentTerm: string;
  portLoading: string;
  portDestination: string;
  bankAccount: string;
  bankName: string;
  remark: string;
  internalFxRate: string;
  /** 附加项：说明与金额；合计 = 明细小计 + 附加金额 */
  additionalLabel: string;
  additionalAmount: string;
  /** 企业抬头：为空时使用组织默认抬头 */
  letterheadId?: string;
  /** 对外联系方式：选中的成员 id（为空时默认当前用户） */
  contactUserId?: string;
  /** 本单据客户信息（六字段，可为空串，空值存为 null） */
  customerInfo?: {
    companyName?: string;
    address?: string;
    country?: string;
    contactName?: string;
    email?: string;
    phone?: string;
  };
  items: QuoteItemInput[];
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;
const STATUS_ACTION: Record<QuoteStatusAction, { from: string[]; to: string }> = {
  reject: { from: ["sent"], to: "rejected" },
  expire: { from: ["sent"], to: "expired" },
  archive: { from: ["draft", "sent", "accepted", "rejected", "expired"], to: "archived" },
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function parseEmails(raw: unknown, label: string, max = 20): string[] {
  const text = typeof raw === "string" ? raw : "";
  const items = text
    .split(/[;,\s]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  if (items.length > max) {
    throw new Error(`${label}最多 ${max} 个地址`);
  }
  for (const item of items) {
    if (item.length > 320 || !EMAIL_PATTERN.test(item)) {
      throw new Error(`${label}包含无效邮箱：${item}`);
    }
  }
  return [...new Set(items)];
}

/** 抬头快照里的对外联系邮箱：作为报价邮件的默认回复地址 */
function snapshotContactEmail(raw: unknown): string {
  if (!raw || typeof raw !== "object") {
    return "";
  }
  const value = (raw as Record<string, unknown>).contactEmail;
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  return email && EMAIL_PATTERN.test(email) ? email : "";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function text(value: unknown, max = 200): string {
  return (typeof value === "string" ? value.trim() : "").slice(0, max);
}

function optionalNumber(value: unknown, label: string, max: number): number | null {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) {
    return null;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > max) {
    throw new Error(`${label}必须是 0 到 ${max} 之间的数字`);
  }
  return parsed;
}

function requiredNumber(value: unknown, label: string, max: number): number {
  const parsed = optionalNumber(value, label, max);
  if (parsed === null) {
    throw new Error(`${label}必填`);
  }
  return parsed;
}

function optionalDate(value: unknown, label: string): string | null {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) {
    return null;
  }
  if (!DATE_PATTERN.test(raw) || Number.isNaN(new Date(`${raw}T00:00:00Z`).getTime())) {
    throw new Error(`${label}格式必须是 YYYY-MM-DD`);
  }
  return raw;
}

/** 客户信息六字段：逐项 trim（最多 500），空串统一为空 */
function customerSignature(raw: unknown): Record<string, string> {
  const source = (raw ?? {}) as Record<string, unknown>;
  const pick = (key: string) =>
    typeof source[key] === "string" ? (source[key] as string).trim().slice(0, 500) : "";
  return {
    companyName: pick("companyName"),
    address: pick("address"),
    country: pick("country"),
    contactName: pick("contactName"),
    email: pick("email"),
    phone: pick("phone"),
  };
}

/** 客户信息六字段：逐项 trim，空串规范为 null，全空则整体存 null */
function normalizeCustomerInfoJson(input: QuoteInput["customerInfo"]): string | null {
  const data = customerSignature(input);
  const hasValue = Object.values(data).some((value) => value !== "");
  return hasValue ? JSON.stringify(data) : null;
}

function toNumber(value: string | null | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** 抬头快照的对外可见内容（capturedAt 等时间字段不参与比较） */
function letterheadSignature(raw: unknown): Record<string, string> {
  const source = (raw ?? {}) as Record<string, unknown>;
  const pick = (key: string) => (typeof source[key] === "string" ? (source[key] as string) : "");
  return {
    letterheadId: pick("letterheadId"),
    companyName: pick("companyName"),
    address: pick("address"),
    website: pick("website"),
    logoKey: pick("logoKey"),
    contactUserId: pick("contactUserId"),
    contactName: pick("contactName"),
    contactEmail: pick("contactEmail"),
    contactPhone: pick("contactPhone"),
  };
}

interface QuoteContentSignature {
  header: Record<string, string | number | null>;
  customer: Record<string, string>;
  letterhead: Record<string, string>;
  lines: Array<Record<string, unknown>>;
}

/**
 * 全量内容指纹：表头、客户信息、抬头快照与明细任一变化都视为「报价内容被修改」，
 * 已通过 / 待审批 / 已驳回的单据保存后必须重置审批，重新走审批才能发送。
 */
function quoteContentSignature(content: QuoteContentSignature): string {
  return JSON.stringify(content);
}

function refresh(): void {
  revalidatePath("/crm/quotes");
  revalidatePath("/crm/quotes/query");
  // 保存修改可能重置审批状态，审批中心与合同页同步失效
  revalidatePath("/me/approvals");
  revalidatePath("/crm/contracts");
}

async function loadQuoteForWrite(
  client: PoolClient,
  context: UserContext,
  quoteId: string,
): Promise<{
  department_id: string;
  sales_user_id: string | null;
  status: string;
  revision_no: number;
  approval_status: string;
}> {
  const { rows } = await client.query<{
    department_id: string;
    sales_user_id: string | null;
    status: string;
    revision_no: number;
    approval_status: string;
  }>(
    `select department_id, sales_user_id, status, revision_no, approval_status
       from quotes
      where id = $1 and tenant_id = $2`,
    [quoteId, context.tenantId],
  );
  const row = rows[0];
  if (!row) {
    throw new Error("报价单不存在或你无权操作");
  }
  return row;
}

async function snapshotRevision(
  client: PoolClient,
  context: UserContext,
  quoteId: string,
  revisionNo: number,
): Promise<void> {
  await client.query(
    `insert into quote_revisions (tenant_id, quote_id, revision_no, snapshot, created_by)
     select $1, q.id, $3,
            jsonb_build_object(
              'quote', jsonb_build_object(
                'code', q.code, 'quote_date', q.quote_date, 'valid_until', q.valid_until,
                'sales_user_id', q.sales_user_id, 'account_id', q.account_id,
                'contact_id', q.contact_id, 'customer_grade', q.customer_grade,
                'inquiry_ref', q.inquiry_ref, 'exporter', q.exporter, 'brand', q.brand,
                'total_amount', q.total_amount, 'currency', q.currency, 'fx_rate', q.fx_rate,
                'amount_cny', q.amount_cny, 'price_term', q.price_term,
                'price_term_note', q.price_term_note, 'payment_term', q.payment_term,
                'port_loading', q.port_loading, 'port_destination', q.port_destination,
                'bank_account', q.bank_account, 'bank_name', q.bank_name,
                'remark', q.remark, 'status', q.status,
                'additional_label', q.additional_label,
                'additional_amount', q.additional_amount,
                'contract_code', q.contract_code, 'sent_to', q.sent_to
              ),
              'items', coalesce((
                select jsonb_agg(jsonb_build_object(
                  'product_id', i.product_id, 'line_no', i.line_no,
                  'product_code', i.product_code, 'customer_sku', i.customer_sku,
                  'hs_code', i.hs_code, 'name_cn', i.name_cn, 'name_en', i.name_en,
                  'spec_cn', i.spec_cn, 'model', i.model, 'material', i.material,
                  'brand', i.brand, 'lead_time', i.lead_time, 'moq', i.moq,
                  'carton_spec', i.carton_spec,
                  'unit', i.unit, 'color', i.color, 'moq_qty', i.moq_qty,
                  'price_tiers', i.price_tiers, 'packaging_type', i.packaging_type,
                  'packaging_note', i.packaging_note,
                  'unit_price', i.unit_price,
                  'currency', i.currency, 'qty', i.qty, 'amount', i.amount,
                  'pack_qty', i.pack_qty, 'pack_unit', i.pack_unit,
                  'carton_qty', i.carton_qty, 'carton_unit', i.carton_unit,
                  'gross_weight', i.gross_weight, 'net_weight', i.net_weight,
                  'length', i.length, 'width', i.width, 'height', i.height,
                  'volume', i.volume, 'image_key', i.image_key, 'remark', i.remark
                ))
                  from quote_items i
                 where i.quote_id = q.id and i.tenant_id = q.tenant_id
              ), '[]'::jsonb)
            ),
            $4
       from quotes q
      where q.id = $2 and q.tenant_id = $1`,
    [context.tenantId, quoteId, revisionNo, context.userId],
  );
}

/** 新建 / 保存报价单：明细整表替换，敏感价格经函数写入 */
export async function saveQuote(input: QuoteInput): Promise<QuoteActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const quoteId = text(input.id, 64);
    const editing = Boolean(quoteId);
    if (editing && !UUID_PATTERN.test(quoteId)) {
      throw new Error("报价单标识格式不正确");
    }
    const accountId = text(input.accountId, 64);
    if (!UUID_PATTERN.test(accountId)) {
      throw new Error("请选择客户");
    }
    const contactId = text(input.contactId, 64);
    if (contactId && !UUID_PATTERN.test(contactId)) {
      throw new Error("联系人格式不正确");
    }
    const salesUserId = text(input.salesUserId, 64);
    if (salesUserId && !UUID_PATTERN.test(salesUserId)) {
      throw new Error("业务员格式不正确");
    }
    const quoteDate = optionalDate(input.quoteDate, "报价日期") ?? new Date().toISOString().slice(0, 10);
    const validUntil = optionalDate(input.validUntil, "有效期");
    if (validUntil && validUntil < quoteDate) {
      throw new Error("有效期不能早于报价日期");
    }
    const currency = text(input.currency, 3).toUpperCase() || "USD";
    if (!CURRENCY_PATTERN.test(currency)) {
      throw new Error("币种必须是 3 位大写字母");
    }
    const items = Array.isArray(input.items) ? input.items : [];
    if (items.length === 0) {
      throw new Error("请至少添加一条产品明细");
    }
    if (items.length > 200) {
      throw new Error("单张报价单最多 200 条明细");
    }
    const fxRate = optionalNumber(input.fxRate, "汇率", 999999);
    const internalFxRate = optionalNumber(input.internalFxRate, "内部锁汇汇率", 999999);

    const letterheadId = text(input.letterheadId, 64);
    if (letterheadId && !UUID_PATTERN.test(letterheadId)) {
      throw new Error("抬头标识格式不正确");
    }
    const contactUserId = text(input.contactUserId, 64);
    if (contactUserId && !UUID_PATTERN.test(contactUserId)) {
      throw new Error("对外联系方式格式不正确");
    }
    const customerInfoJson = normalizeCustomerInfoJson(input.customerInfo);
    const additionalLabel = text(input.additionalLabel, 120);
    const additionalAmount =
      optionalNumber(input.additionalAmount, "附加金额", 999999999) ?? 0;

    const parsedItems = items.map((item, index) => {
      const line = index + 1;
      const rowId = text(item.id, 64);
      if (rowId && !UUID_PATTERN.test(rowId)) {
        throw new Error(`第 ${line} 行明细标识格式不正确`);
      }
      const productId = text(item.productId, 64);
      if (productId && !UUID_PATTERN.test(productId)) {
        throw new Error(`第 ${line} 行产品标识格式不正确`);
      }
      const tiers = sortQuoteTiers(normalizeQuoteTiers(item.priceTiers));
      const unit = text(item.unit, 24);
      const rawMoqQty = text(item.moqQty, 40);
      const derivedMoq = rawMoqQty || (tiers.length > 0 ? tiers[0].minQty : "");
      if (derivedMoq) {
        const parsedMoq = Number(derivedMoq);
        if (!Number.isFinite(parsedMoq) || parsedMoq <= 0) {
          throw new Error(`第 ${line} 行 MOQ 必须是大于 0 的数字`);
        }
      }
      if (tiers.length > 0) {
        const tierError = validateQuoteTiers(tiers, { moqQty: derivedMoq });
        if (tierError) {
          throw new Error(`第 ${line} 行：${tierError}`);
        }
      }
      const unitPrice =
        tiers.length > 0
          ? requiredNumber(firstTierPrice(tiers, item.unitPrice), `第 ${line} 行首档单价`, 999999999)
          : requiredNumber(item.unitPrice, `第 ${line} 行单价`, 999999999);
      const qty =
        tiers.length > 0
          ? requiredNumber(derivedMoq, `第 ${line} 行 MOQ`, 999999999)
          : requiredNumber(item.qty, `第 ${line} 行数量`, 999999999);
      const amount = Math.round(unitPrice * qty * 100) / 100;
      const moqText = derivedMoq ? `${derivedMoq}${unit ? ` ${unit}` : ""}` : text(item.moq, 80);
      return {
        id: rowId || null,
        lineNo: line,
        productId: productId || null,
        productCode: text(item.productCode, 40),
        customerSku: text(item.customerSku, 80),
        hsCode: text(item.hsCode, 40),
        nameCn: text(item.nameCn, 200),
        nameEn: text(item.nameEn, 200),
        specCn: text(item.specCn, 200),
        model: text(item.model, 120),
        material: text(item.material, 120),
        brand: text(item.brand, 120),
        leadTime: text(item.leadTime, 80),
        moq: moqText,
        cartonSpec: text(item.cartonSpec, 120),
        unit,
        color: text(item.color, 80),
        moqQty: derivedMoq,
        priceTiers: tiers,
        packagingType: text(item.packagingType, 40),
        packagingNote: text(item.packagingNote, 500),
        unitPrice,
        qty,
        amount,
        packQty: optionalNumber(item.packQty, `第 ${line} 行包装数量`, 999999999),
        packUnit: text(item.packUnit, 24),
        cartonQty: optionalNumber(item.cartonQty, `第 ${line} 行箱数`, 999999999),
        cartonUnit: text(item.cartonUnit, 24),
        grossWeight: optionalNumber(item.grossWeight, `第 ${line} 行毛重`, 999999999),
        netWeight: optionalNumber(item.netWeight, `第 ${line} 行净重`, 999999999),
        length: optionalNumber(item.length, `第 ${line} 行长`, 999999999),
        width: optionalNumber(item.width, `第 ${line} 行宽`, 999999999),
        height: optionalNumber(item.height, `第 ${line} 行高`, 999999999),
        volume: optionalNumber(item.volume, `第 ${line} 行体积`, 999999999),
        profitRate: optionalNumber(item.profitRate, `第 ${line} 行利润率`, 100),
        imageKey: text(item.imageKey, 300),
        remark: text(item.remark, 500),
      };
    });

    const totalAmount = Math.round(parsedItems.reduce((sum, item) => sum + item.amount, 0) * 100) / 100;
    // 合计 = 明细小计 + 附加项；小计用于对外单据的 Subtotal 行
    const subtotal = totalAmount;
    const grandTotal = Math.round((subtotal + additionalAmount) * 100) / 100;
    const amountCny = fxRate === null ? null : Math.round(grandTotal * fxRate * 100) / 100;

    if (!context.activeDepartmentId) {
      throw new Error("当前账号没有有效任用，无法维护报价");
    }

    let savedId = quoteId;
    let approvalReset = false;
    await withUserContext(context, async (client) => {
      const permissions = await resolveContextPermissions(client, context);
      const currentForWrite = editing ? await loadQuoteForWrite(client, context, quoteId) : null;
      const departmentId = currentForWrite ? currentForWrite.department_id : context.activeDepartmentId;
      if (!departmentId) {
        throw new Error("缺少部门上下文");
      }
      await requireContextPermission(client, context, "trade:quote_write", {
        kind: "quote",
        id: editing ? quoteId : undefined,
        departmentId,
        ownerUserId: currentForWrite ? currentForWrite.sales_user_id : salesUserId || context.userId,
      });

      const account = await client.query<{ grade: string | null }>(
        "select grade from crm_accounts where id = $1 and tenant_id = $2",
        [accountId, context.tenantId],
      );
      if (!account.rowCount) {
        throw new Error("客户不存在或你无权选择");
      }
      if (contactId) {
        const contact = await client.query(
          "select 1 from crm_contacts where id = $1 and account_id = $2",
          [contactId, accountId],
        );
        if (!contact.rowCount) {
          throw new Error("联系人不属于该客户");
        }
      }
      if (salesUserId) {
        const sales = await client.query("select 1 from users where id = $1", [salesUserId]);
        if (!sales.rowCount) {
          throw new Error("业务员不存在或不可见");
        }
      }

      // 抬头解析：优先所选抬头（仅启用可用），否则回退组织默认抬头；都没有则禁止保存
      let letterheadRecord: CompanyLetterhead | null = null;
      if (letterheadId) {
        const selected = await getCompanyLetterhead(client, context.tenantId, letterheadId);
        if (selected && selected.status === "active") {
          letterheadRecord = selected;
        }
      }
      if (!letterheadRecord) {
        letterheadRecord = await getDefaultCompanyLetterhead(client, context.tenantId);
      }
      if (!letterheadRecord) {
        throw new Error("请先在组织架构-企业设置配置公司抬头");
      }
      // 对外联系方式：按当前账号等级校验（L3 本人 / L2 本人+同部门 L3 / L1 全租户），
      // 选中结果只写入本单据快照，不修改员工主档。
      const contactMember = await resolveSelectableQuoteContact(
        client,
        context,
        contactUserId || context.userId,
      );
      const letterheadSnapshotData = {
        ...toLetterheadSnapshot(letterheadRecord),
        contactUserId: contactMember.id,
        contactName: contactMember.name,
        contactEmail: contactMember.email,
        contactPhone: contactMember.phone,
      };
      const letterheadSnapshot = JSON.stringify(letterheadSnapshotData);

      const header = {
        quoteDate,
        validUntil,
        salesUserId: salesUserId || context.userId,
        accountId,
        contactId: contactId || null,
        inquiryRef: text(input.inquiryRef, 120) || null,
        exporter: text(input.exporter, 160) || null,
        brand: text(input.brand, 120) || null,
        totalAmount: grandTotal,
        currency,
        fxRate,
        amountCny,
        priceTerm: text(input.priceTerm, 40) || null,
        priceTermNote: text(input.priceTermNote, 500) || null,
        paymentTerm: text(input.paymentTerm, 120) || null,
        portLoading: text(input.portLoading, 120) || null,
        portDestination: text(input.portDestination, 120) || null,
        bankAccount: text(input.bankAccount, 160) || null,
        bankName: text(input.bankName, 160) || null,
        remark: text(input.remark, 2000) || null,
        additionalLabel: additionalLabel || null,
        additionalAmount,
      };

      if (editing) {
        const current = await loadQuoteForWrite(client, context, quoteId);

        // 防篡改重审：报价内容（表头 / 客户信息 / 抬头快照 / 明细）任一变化且当前非草稿时，
        // 一律重置审批状态并记录轨迹，必须重新提交审批后才可发送。
        const previousHeader = await client.query<{
          quote_date: string;
          valid_until: string | null;
          sales_user_id: string | null;
          account_id: string;
          contact_id: string | null;
          inquiry_ref: string | null;
          exporter: string | null;
          brand: string | null;
          currency: string;
          price_term: string | null;
          price_term_note: string | null;
          payment_term: string | null;
          port_loading: string | null;
          port_destination: string | null;
          bank_account: string | null;
          bank_name: string | null;
          remark: string | null;
          additional_label: string | null;
          additional_amount: string;
          total_amount: string;
          approval_status: string;
          customer_info: Record<string, unknown> | null;
          letterhead_snapshot: Record<string, unknown> | null;
        }>(
          `select quote_date::text as quote_date, valid_until::text as valid_until,
                  sales_user_id, account_id, contact_id, inquiry_ref, exporter, brand,
                  currency, price_term, price_term_note, payment_term, port_loading,
                  port_destination, bank_account, bank_name, remark,
                  additional_label, additional_amount::text as additional_amount,
                  total_amount::text as total_amount, approval_status,
                  customer_info, letterhead_snapshot
             from quotes
            where id = $1 and tenant_id = $2`,
          [quoteId, context.tenantId],
        );
        const previousItems = await client.query<{
          line_no: number;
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
          moq_qty: string | null;
          price_tiers: unknown;
          packaging_type: string | null;
          packaging_note: string | null;
          unit_price: string;
          qty: string;
          currency: string;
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
          `select line_no, product_id, product_code, customer_sku, hs_code, name_cn,
                  name_en, spec_cn, model, material, brand, lead_time, moq, carton_spec,
                  unit, color, moq_qty::text as moq_qty, price_tiers,
                  packaging_type, packaging_note,
                  unit_price::text as unit_price, qty::text as qty,
                  currency, amount::text as amount,
                  pack_qty::text as pack_qty, pack_unit, carton_qty::text as carton_qty,
                  carton_unit, gross_weight::text as gross_weight,
                  net_weight::text as net_weight, length::text as length,
                  width::text as width, height::text as height, volume::text as volume,
                  image_key, remark
             from quote_items
            where quote_id = $1 and tenant_id = $2
            order by line_no`,
          [quoteId, context.tenantId],
        );
        const previousRow = previousHeader.rows[0];
        if (previousRow) {
          const before = quoteContentSignature({
            header: {
              quoteDate: previousRow.quote_date,
              validUntil: previousRow.valid_until ?? "",
              salesUserId: previousRow.sales_user_id ?? "",
              accountId: previousRow.account_id,
              contactId: previousRow.contact_id ?? "",
              inquiryRef: previousRow.inquiry_ref ?? "",
              exporter: previousRow.exporter ?? "",
              brand: previousRow.brand ?? "",
              currency: previousRow.currency.trim().toUpperCase(),
              priceTerm: previousRow.price_term ?? "",
              priceTermNote: previousRow.price_term_note ?? "",
              paymentTerm: previousRow.payment_term ?? "",
              portLoading: previousRow.port_loading ?? "",
              portDestination: previousRow.port_destination ?? "",
              bankAccount: previousRow.bank_account ?? "",
              bankName: previousRow.bank_name ?? "",
              remark: previousRow.remark ?? "",
              additionalLabel: previousRow.additional_label ?? "",
              additionalAmount: toNumber(previousRow.additional_amount),
              totalAmount: toNumber(previousRow.total_amount),
            },
            customer: customerSignature(previousRow.customer_info),
            letterhead: letterheadSignature(previousRow.letterhead_snapshot),
            lines: previousItems.rows.map((line) => ({
              lineNo: line.line_no,
              productId: line.product_id ?? "",
              productCode: line.product_code ?? "",
              customerSku: line.customer_sku ?? "",
              hsCode: line.hs_code ?? "",
              nameCn: line.name_cn ?? "",
              nameEn: line.name_en ?? "",
              specCn: line.spec_cn ?? "",
              model: line.model ?? "",
              material: line.material ?? "",
              brand: line.brand ?? "",
              leadTime: line.lead_time ?? "",
              moq: line.moq ?? "",
              cartonSpec: line.carton_spec ?? "",
              unit: line.unit ?? "",
              color: line.color ?? "",
              moqQty: line.moq_qty ?? "",
              priceTiers: normalizeQuoteTiers(line.price_tiers),
              packagingType: line.packaging_type ?? "",
              packagingNote: line.packaging_note ?? "",
              unitPrice: toNumber(line.unit_price),
              qty: toNumber(line.qty),
              currency: line.currency.trim().toUpperCase(),
              amount: toNumber(line.amount),
              packQty: line.pack_qty === null ? null : toNumber(line.pack_qty),
              packUnit: line.pack_unit ?? "",
              cartonQty: line.carton_qty === null ? null : toNumber(line.carton_qty),
              cartonUnit: line.carton_unit ?? "",
              grossWeight: line.gross_weight === null ? null : toNumber(line.gross_weight),
              netWeight: line.net_weight === null ? null : toNumber(line.net_weight),
              length: line.length === null ? null : toNumber(line.length),
              width: line.width === null ? null : toNumber(line.width),
              height: line.height === null ? null : toNumber(line.height),
              volume: line.volume === null ? null : toNumber(line.volume),
              imageKey: line.image_key ?? "",
              remark: line.remark ?? "",
            })),
          });
          const after = quoteContentSignature({
            header: {
              quoteDate: header.quoteDate,
              validUntil: header.validUntil ?? "",
              salesUserId: header.salesUserId,
              accountId: header.accountId,
              contactId: header.contactId ?? "",
              inquiryRef: header.inquiryRef ?? "",
              exporter: header.exporter ?? "",
              brand: header.brand ?? "",
              currency: header.currency.trim().toUpperCase(),
              priceTerm: header.priceTerm ?? "",
              priceTermNote: header.priceTermNote ?? "",
              paymentTerm: header.paymentTerm ?? "",
              portLoading: header.portLoading ?? "",
              portDestination: header.portDestination ?? "",
              bankAccount: header.bankAccount ?? "",
              bankName: header.bankName ?? "",
              remark: header.remark ?? "",
              additionalLabel: header.additionalLabel ?? "",
              additionalAmount: header.additionalAmount,
              totalAmount: header.totalAmount,
            },
            customer: customerSignature(input.customerInfo),
            letterhead: letterheadSignature(letterheadSnapshotData),
            lines: parsedItems.map((item) => ({
              lineNo: item.lineNo,
              productId: item.productId ?? "",
              productCode: item.productCode,
              customerSku: item.customerSku,
              hsCode: item.hsCode,
              nameCn: item.nameCn,
              nameEn: item.nameEn,
              specCn: item.specCn,
              model: item.model,
              material: item.material,
              brand: item.brand,
              leadTime: item.leadTime,
              moq: item.moq,
              cartonSpec: item.cartonSpec,
              unit: item.unit,
              color: item.color,
              moqQty: item.moqQty,
              priceTiers: item.priceTiers,
              packagingType: item.packagingType,
              packagingNote: item.packagingNote,
              unitPrice: item.unitPrice,
              qty: item.qty,
              currency,
              amount: item.amount,
              packQty: item.packQty,
              packUnit: item.packUnit,
              cartonQty: item.cartonQty,
              cartonUnit: item.cartonUnit,
              grossWeight: item.grossWeight,
              netWeight: item.netWeight,
              length: item.length,
              width: item.width,
              height: item.height,
              volume: item.volume,
              imageKey: item.imageKey,
              remark: item.remark,
            })),
          });
          if (before !== after && previousRow.approval_status !== "draft") {
            const reset = await client.query<{ data: Record<string, unknown> | null }>(
              "select app.quote_reset_approval($1, $2) as data",
              [quoteId, "报价内容变更，审批状态需重置"],
            );
            approvalReset = Boolean(reset.rows[0]?.data?.changed);
          }
        }

        if (current.status !== "draft") {
          // 已发出报价修改：旧版本留档，版本号自增，不覆盖历史
          await snapshotRevision(client, context, quoteId, current.revision_no);
          await client.query(
            "update quotes set revision_no = revision_no + 1, updated_at = now() where id = $1 and tenant_id = $2",
            [quoteId, context.tenantId],
          );
        }
        const updated = await client.query(
          `update quotes
              set quote_date = $1, valid_until = $2, sales_user_id = $3, account_id = $4,
                  contact_id = $5, inquiry_ref = $6, exporter = $7, brand = $8,
                  total_amount = $9, currency = $10, fx_rate = $11, amount_cny = $12,
                  price_term = $13, price_term_note = $14, payment_term = $15,
                  port_loading = $16, port_destination = $17, bank_account = $18,
                  bank_name = $19, remark = $20,
                  additional_label = $21, additional_amount = $22, updated_at = now(),
                  letterhead_snapshot = $23::jsonb, customer_info = $24::jsonb
            where id = $25 and tenant_id = $26`,
          [
            header.quoteDate,
            header.validUntil,
            header.salesUserId,
            header.accountId,
            header.contactId,
            header.inquiryRef,
            header.exporter,
            header.brand,
            header.totalAmount,
            header.currency,
            header.fxRate,
            header.amountCny,
            header.priceTerm,
            header.priceTermNote,
            header.paymentTerm,
            header.portLoading,
            header.portDestination,
            header.bankAccount,
            header.bankName,
            header.remark,
            header.additionalLabel,
            header.additionalAmount,
            letterheadSnapshot,
            customerInfoJson,
            quoteId,
            context.tenantId,
          ],
        );
        if (!updated.rowCount) {
          throw new Error("报价单不存在或你无权修改");
        }
      } else {
        const code = await client.query<{ code: string }>(
          "select app.next_trade_code($1, 'quote') as code",
          [context.tenantId],
        );
        const inserted = await client.query<{ id: string }>(
          `insert into quotes (
             tenant_id, department_id, code, quote_date, valid_until, sales_user_id,
             account_id, contact_id, inquiry_ref, exporter, brand, total_amount,
             currency, fx_rate, amount_cny, price_term, price_term_note, payment_term,
             port_loading, port_destination, bank_account, bank_name, remark,
             additional_label, additional_amount,
             letterhead_snapshot, customer_info,
             status, revision_no, created_by
           ) values (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
             $16, $17, $18, $19, $20, $21, $22, $23, $24, $25,
             $26::jsonb, $27::jsonb, 'draft', 1, $28
           )
           returning id`,
          [
            context.tenantId,
            departmentId,
            code.rows[0]?.code ?? "",
            header.quoteDate,
            header.validUntil,
            header.salesUserId,
            header.accountId,
            header.contactId,
            header.inquiryRef,
            header.exporter,
            header.brand,
            header.totalAmount,
            header.currency,
            header.fxRate,
            header.amountCny,
            header.priceTerm,
            header.priceTermNote,
            header.paymentTerm,
            header.portLoading,
            header.portDestination,
            header.bankAccount,
            header.bankName,
            header.remark,
            header.additionalLabel,
            header.additionalAmount,
            letterheadSnapshot,
            customerInfoJson,
            context.userId,
          ],
        );
        savedId = inserted.rows[0]?.id ?? "";
        if (!savedId) {
          throw new Error("报价单创建失败");
        }
      }

      // 客户等级随报价快照，后续客户等级变化不影响历史报价
      await client.query(
        "update quotes set customer_grade = $1 where id = $2 and tenant_id = $3",
        [account.rows[0]?.grade ?? null, savedId, context.tenantId],
      );

      // 明细按行 id 增量更新：保留未提交行的历史利润率，避免整表替换丢失敏感字段
      const existing = await client.query<{ id: string }>(
        "select id from quote_items where quote_id = $1 and tenant_id = $2",
        [savedId, context.tenantId],
      );
      const existingIds = new Set(existing.rows.map((row) => row.id));
      const keptIds = new Set<string>();
      const profitMap: Record<string, string> = {};

      for (const item of parsedItems) {
        if (item.id) {
          if (!existingIds.has(item.id)) {
            throw new Error("报价明细已变化，请刷新后重试");
          }
          const updatedItem = await client.query<{ id: string }>(
            `update quote_items
                set line_no = $1, product_id = $2, product_code = $3, customer_sku = $4,
                    hs_code = $5, name_cn = $6, name_en = $7, spec_cn = $8,
                    model = $9, material = $10, brand = $11, lead_time = $12,
                    moq = $13, carton_spec = $14, unit = $15,
                    unit_price = $16, currency = $17, qty = $18, amount = $19,
                    pack_qty = $20, pack_unit = $21, carton_qty = $22, carton_unit = $23,
                    gross_weight = $24, net_weight = $25, length = $26, width = $27,
                    height = $28, volume = $29, image_key = $30, remark = $31,
                    color = $32, moq_qty = $33, price_tiers = $34::jsonb,
                    packaging_type = $35, packaging_note = $36
              where id = $37 and quote_id = $38 and tenant_id = $39
              returning id`,
            [
              item.lineNo,
              item.productId,
              item.productCode || null,
              item.customerSku || null,
              item.hsCode || null,
              item.nameCn || null,
              item.nameEn || null,
              item.specCn || null,
              item.model || null,
              item.material || null,
              item.brand || null,
              item.leadTime || null,
              item.moq || null,
              item.cartonSpec || null,
              item.unit || null,
              item.unitPrice,
              currency,
              item.qty,
              item.amount,
              item.packQty,
              item.packUnit || null,
              item.cartonQty,
              item.cartonUnit || null,
              item.grossWeight,
              item.netWeight,
              item.length,
              item.width,
              item.height,
              item.volume,
              item.imageKey || null,
              item.remark || null,
              item.color || null,
              item.moqQty ? Number(item.moqQty) : null,
              JSON.stringify(item.priceTiers),
              item.packagingType || null,
              item.packagingNote || null,
              item.id,
              savedId,
              context.tenantId,
            ],
          );
          if (!updatedItem.rowCount) {
            throw new Error("报价明细已变化，请刷新后重试");
          }
          keptIds.add(item.id);
          if (item.profitRate !== null) {
            profitMap[item.id] = String(item.profitRate);
          }
        } else {
          const insertedItem = await client.query<{ id: string }>(
            `insert into quote_items (
               tenant_id, quote_id, product_id, line_no, product_code, customer_sku,
               hs_code, name_cn, name_en, spec_cn, model, material, brand, lead_time,
               moq, carton_spec, unit, unit_price, currency, qty, amount,
               pack_qty, pack_unit, carton_qty, carton_unit, gross_weight, net_weight,
               length, width, height, volume, image_key, remark,
               color, moq_qty, price_tiers, packaging_type, packaging_note
             ) values (
               $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
               $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29,
               $30, $31, $32, $33, $34, $35, $36::jsonb, $37, $38
             )
             returning id`,
            [
              context.tenantId,
              savedId,
              item.productId,
              item.lineNo,
              item.productCode || null,
              item.customerSku || null,
              item.hsCode || null,
              item.nameCn || null,
              item.nameEn || null,
              item.specCn || null,
              item.model || null,
              item.material || null,
              item.brand || null,
              item.leadTime || null,
              item.moq || null,
              item.cartonSpec || null,
              item.unit || null,
              item.unitPrice,
              currency,
              item.qty,
              item.amount,
              item.packQty,
              item.packUnit || null,
              item.cartonQty,
              item.cartonUnit || null,
              item.grossWeight,
              item.netWeight,
              item.length,
              item.width,
              item.height,
              item.volume,
              item.imageKey || null,
              item.remark || null,
              item.color || null,
              item.moqQty ? Number(item.moqQty) : null,
              JSON.stringify(item.priceTiers),
              item.packagingType || null,
              item.packagingNote || null,
            ],
          );
          const newId = insertedItem.rows[0]?.id;
          if (newId) {
            keptIds.add(newId);
            if (item.profitRate !== null) {
              profitMap[newId] = String(item.profitRate);
            }
          }
        }
      }

      const removedIds = [...existingIds].filter((id) => !keptIds.has(id));
      if (removedIds.length > 0) {
        await client.query(
          "delete from quote_items where quote_id = $1 and tenant_id = $2 and id = any($3::uuid[])",
          [savedId, context.tenantId, removedIds],
        );
      }

      const wantsFx = internalFxRate !== null;
      const canPrice = permissions.grants.has("trade:price_read");
      const canFx = permissions.grants.has("trade:fx_lock_read");
      if (wantsFx && !canFx) {
        throw new Error("没有内部锁汇汇率权限，不能修改锁汇汇率");
      }
      if (Object.keys(profitMap).length > 0 && !canPrice) {
        throw new Error("没有成本与毛利率权限，不能修改利润率");
      }
      if (wantsFx || Object.keys(profitMap).length > 0) {
        await client.query("select app.save_quote_financials($1, $2, $3, $4::jsonb)", [
          savedId,
          wantsFx ? internalFxRate : null,
          wantsFx,
          JSON.stringify(profitMap),
        ]);
      }

      const saved = await client.query<{ code: string }>(
        "select code from quotes where id = $1 and tenant_id = $2",
        [savedId, context.tenantId],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: editing ? "trade.quote.updated" : "trade.quote.created",
        targetType: "quote",
        targetId: savedId,
        payload: {
          code: saved.rows[0]?.code ?? null,
          items: parsedItems.length,
          status: "draft",
          financials_changed: wantsFx || Object.keys(profitMap).length > 0,
          approval_reset: approvalReset,
        },
      });
    });

    refresh();
    return {
      ok: true,
      quoteId: savedId,
      message: editing ? "报价单已保存" : "报价单已创建",
      ...(approvalReset ? { approvalReset: true } : {}),
    };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 手工标记已发送：系统外已发送或暂无可用发件邮箱时，允许把草稿推进到已发送 */
export async function markQuoteSent(quoteId: string): Promise<QuoteActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(quoteId, 64);
    if (!UUID_PATTERN.test(id)) {
      throw new Error("报价单标识格式不正确");
    }

    await withUserContext(context, async (client) => {
      const current = await loadQuoteForWrite(client, context, id);
      await requireContextPermission(client, context, "trade:quote_write", {
        kind: "quote",
        id,
        departmentId: current.department_id,
        ownerUserId: current.sales_user_id,
      });
      if (current.status !== "draft") {
        throw new Error("只有草稿状态的报价单可以标记为已发送");
      }
      // 未审批的报价单不允许通过「标记已发送」绕过审批，L1 例外
      if (current.approval_status !== "approved" && context.accessLevel !== "L1") {
        throw new Error("报价单尚未通过审批，不能标记为已发送（L1 除外）");
      }
      const updated = await client.query(
        `update quotes
            set status = 'sent',
                sent_at = coalesce(sent_at, now()),
                updated_at = now()
          where id = $1 and tenant_id = $2 and status = 'draft'`,
        [id, context.tenantId],
      );
      if (!updated.rowCount) {
        throw new Error("报价状态已变化，请刷新后重试");
      }
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: current.department_id,
        action: "trade.quote.mark_sent",
        targetType: "quote",
        targetId: id,
        payload: { from: current.status, to: "sent", channel: "manual" },
      });
    });

    refresh();
    return { ok: true, message: "已标记为已发送" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 报价状态流转：客户拒绝、到期、作废（发送与客户确认走带证据的专用入口） */
export async function updateQuoteStatus(
  quoteId: string,
  action: QuoteStatusAction,
): Promise<QuoteActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(quoteId, 64);
    if (!UUID_PATTERN.test(id)) {
      throw new Error("报价单标识格式不正确");
    }
    const transition = STATUS_ACTION[action];
    if (!transition) {
      throw new Error("状态操作非法");
    }

    await withUserContext(context, async (client) => {
      const current = await loadQuoteForWrite(client, context, id);
      await requireContextPermission(client, context, "trade:quote_write", {
        kind: "quote",
        id,
        departmentId: current.department_id,
        ownerUserId: current.sales_user_id,
      });
      if (!transition.from.includes(current.status)) {
        throw new Error("当前状态不允许该操作");
      }
      await client.query(
        `update quotes
            set status = $1,
                updated_at = now()
          where id = $2 and tenant_id = $3`,
        [transition.to, id, context.tenantId],
      );
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: current.department_id,
        action: `trade.quote.${action}`,
        targetType: "quote",
        targetId: id,
        payload: { from: current.status, to: transition.to },
      });
    });

    refresh();
    const message =
      action === "reject"
        ? "已标记客户拒绝"
        : action === "expire"
          ? "已标记报价过期"
          : "报价单已作废";
    return { ok: true, message };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 复制报价单：仅复制表头与明细，不含敏感金额，状态回到草稿 */
export async function duplicateQuote(quoteId: string): Promise<QuoteActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(quoteId, 64);
    if (!UUID_PATTERN.test(id)) {
      throw new Error("报价单标识格式不正确");
    }

    let newId = "";
    await withUserContext(context, async (client) => {
      const current = await loadQuoteForWrite(client, context, id);
      await requireContextPermission(client, context, "trade:quote_read", {
        kind: "quote",
        id,
        departmentId: current.department_id,
        ownerUserId: current.sales_user_id,
      });
      if (!context.activeDepartmentId) {
        throw new Error("当前账号没有有效任用，无法复制报价");
      }
      await requireContextPermission(client, context, "trade:quote_write", {
        kind: "quote",
        departmentId: context.activeDepartmentId,
        ownerUserId: context.userId,
      });

      const code = await client.query<{ code: string }>(
        "select app.next_trade_code($1, 'quote') as code",
        [context.tenantId],
      );
      const inserted = await client.query<{ id: string }>(
        `insert into quotes (
           tenant_id, department_id, code, quote_date, valid_until, sales_user_id,
           account_id, contact_id, customer_grade, inquiry_ref, exporter, brand,
           total_amount, currency, fx_rate, amount_cny, price_term, price_term_note,
           payment_term, port_loading, port_destination, bank_account, bank_name,
           remark, additional_label, additional_amount, status, revision_no, created_by
         )
         select tenant_id, $2, $3, current_date, valid_until, $4,
                account_id, contact_id, customer_grade, inquiry_ref, exporter, brand,
                total_amount, currency, fx_rate, amount_cny, price_term, price_term_note,
                payment_term, port_loading, port_destination, bank_account, bank_name,
                remark, additional_label, additional_amount, 'draft', 1, $4
           from quotes
          where id = $1 and tenant_id = $5
         returning id`,
        [id, context.activeDepartmentId, code.rows[0]?.code ?? "", context.userId, context.tenantId],
      );
      newId = inserted.rows[0]?.id ?? "";
      if (!newId) {
        throw new Error("报价单复制失败");
      }
      await client.query(
        `insert into quote_items (
           tenant_id, quote_id, product_id, line_no, product_code, customer_sku,
           hs_code, name_cn, name_en, spec_cn, model, material, brand, lead_time,
           moq, carton_spec, unit, unit_price, currency, qty, amount,
           pack_qty, pack_unit, carton_qty, carton_unit, gross_weight, net_weight,
           length, width, height, volume, image_key, remark,
           color, moq_qty, price_tiers, packaging_type, packaging_note
         )
         select tenant_id, $1, product_id, line_no, product_code, customer_sku,
                hs_code, name_cn, name_en, spec_cn, model, material, brand, lead_time,
                moq, carton_spec, unit, unit_price, currency, qty, amount,
                pack_qty, pack_unit, carton_qty, carton_unit, gross_weight, net_weight,
                length, width, height, volume, image_key, remark,
                color, moq_qty, price_tiers, packaging_type, packaging_note
           from quote_items
          where quote_id = $2 and tenant_id = $3`,
        [newId, id, context.tenantId],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "trade.quote.duplicated",
        targetType: "quote",
        targetId: newId,
        payload: { from: id },
      });
    });

    refresh();
    return { ok: true, quoteId: newId, message: "已复制为新报价单（草稿）" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

interface QuoteEmailHeader {
  code: string;
  quote_date: string;
  valid_until: string | null;
  account_name: string | null;
  contact_name: string | null;
  exporter: string | null;
  brand: string | null;
  currency: string;
  total_amount: string;
  price_term: string | null;
  price_term_note: string | null;
  payment_term: string | null;
  port_loading: string | null;
  port_destination: string | null;
  bank_name: string | null;
  bank_account: string | null;
  remark: string | null;
  approval_status: string | null;
  /** 抬头快照：取对外联系方式的邮箱作为回复地址 */
  letterhead_snapshot: Record<string, unknown> | null;
}

interface QuoteEmailItem {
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
}

function buildQuoteEmailContent(
  header: QuoteEmailHeader,
  items: QuoteEmailItem[],
  intro: string,
): { html: string; plain: string } {
  // 与 PDF / Excel 保持一致：产品块 + 阶梯价，不再输出数量、金额与合计。
  const displayTiers = (item: QuoteEmailItem) => {
    const tiers = normalizeQuoteTiers(item.price_tiers);
    if (tiers.length > 0) {
      return sortQuoteTiers(tiers);
    }
    return [{ minQty: item.moq_qty || item.qty, maxQty: "", unitPrice: item.unit_price }];
  };
  const productTitle = (item: QuoteEmailItem) => item.name_en || item.name_cn || item.product_code || "—";
  const productSpec = (item: QuoteEmailItem) =>
    [specWithUnit(item.spec_cn || "", item.unit || ""), item.model, item.material, item.brand]
      .filter((value): value is string => Boolean(value))
      .join(" / ");
  const productMeta = (item: QuoteEmailItem) =>
    [
      item.customer_sku ? `SKU ${item.customer_sku}` : "",
      item.hs_code ? `HS Code ${item.hs_code}` : "",
      item.color ? `Color ${item.color}` : "",
      item.carton_spec || "",
    ]
      .filter((value): value is string => Boolean(value))
      .join(" / ");
  const rangeLabel = (tier: { minQty: string; maxQty: string; unitPrice: string }, item: QuoteEmailItem) =>
    tier.minQty ? tierRangeLabel(tier, item.unit || "") : "Unit Price";

  const htmlRows = items
    .map((item) => {
      const tiers = displayTiers(item);
      const spec = productSpec(item);
      const meta = productMeta(item);
      return tiers
        .map((tier, index) => {
          const productCell =
            index === 0
              ? `<td rowspan="${tiers.length}" style="padding:6px 8px;border-bottom:1px solid #eee;vertical-align:top;"><strong>${escapeHtml(
                  productTitle(item),
                )}</strong>${
                  spec ? `<br><span style="color:#666;font-size:11px;">${escapeHtml(spec)}</span>` : ""
                }${meta ? `<br><span style="color:#888;font-size:11px;">${escapeHtml(meta)}</span>` : ""}${
                  item.remark ? `<br><span style="color:#999;font-size:11px;">${escapeHtml(item.remark)}</span>` : ""
                }</td>`
              : "";
          return `<tr>
  <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:center;vertical-align:top;">${
    index === 0 ? item.line_no : ""
  }</td>
  ${productCell}
  <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right;">${escapeHtml(rangeLabel(tier, item))}</td>
  <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right;">${escapeHtml(
    header.currency,
  )} ${escapeHtml(formatMoneyValue(tier.unitPrice))}</td>
</tr>`;
        })
        .join("");
    })
    .join("");

  const introHtml = intro
    ? intro
        .split(/\n{2,}/)
        .map((paragraph) => `<p style="margin:0 0 12px;">${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`)
        .join("")
    : `<p style="margin:0 0 12px;">您好${header.contact_name ? ` ${escapeHtml(header.contact_name)}` : ""}，以下是我们的正式报价，请查收。</p>`;

  const termLines = [
    header.price_term ? `价格条款：${header.price_term}${header.price_term_note ? `（${header.price_term_note}）` : ""}` : "",
    header.payment_term ? `付款方式：${header.payment_term}` : "",
    header.port_loading || header.port_destination
      ? `装运港 / 目的港：${[header.port_loading, header.port_destination].filter(Boolean).join(" → ")}`
      : "",
    header.valid_until ? `报价有效期至：${header.valid_until}` : "",
    header.bank_name || header.bank_account
      ? `银行信息：${[header.bank_name, header.bank_account].filter(Boolean).join(" · ")}`
      : "",
    header.remark ? `备注：${header.remark}` : "",
  ].filter(Boolean);

  const html = `<div style="font-family:-apple-system,'Segoe UI',Arial,sans-serif;font-size:14px;color:#222;line-height:1.6;">
${introHtml}
<div style="margin:16px 0 8px;font-size:16px;font-weight:600;">报价单 ${escapeHtml(header.code)}</div>
<table style="border-collapse:collapse;font-size:12px;color:#555;margin-bottom:16px;">
  <tr><td style="padding:2px 12px 2px 0;">报价日期</td><td>${escapeHtml(header.quote_date)}</td></tr>
  <tr><td style="padding:2px 12px 2px 0;">有效期至</td><td>${escapeHtml(header.valid_until || "—")}</td></tr>
  <tr><td style="padding:2px 12px 2px 0;">客户</td><td>${escapeHtml(header.account_name || "—")}</td></tr>
  <tr><td style="padding:2px 12px 2px 0;">币种</td><td>${escapeHtml(header.currency)}</td></tr>
</table>
<table style="width:100%;border-collapse:collapse;font-size:12px;">
  <thead>
    <tr style="background:#f6f7f9;">
      <th style="padding:7px 8px;text-align:center;border-bottom:1px solid #ddd;">#</th>
      <th style="padding:7px 8px;text-align:left;border-bottom:1px solid #ddd;">产品信息</th>
      <th style="padding:7px 8px;text-align:right;border-bottom:1px solid #ddd;">数量区间</th>
      <th style="padding:7px 8px;text-align:right;border-bottom:1px solid #ddd;">单价</th>
    </tr>
  </thead>
  <tbody>${htmlRows || `<tr><td colspan="4" style="padding:12px;text-align:center;color:#999;">暂无明细</td></tr>`}</tbody>
</table>
${termLines.length ? `<div style="margin-top:14px;font-size:12px;color:#555;">${termLines.map(escapeHtml).join("<br>")}</div>` : ""}
<p style="margin:18px 0 0;font-size:12px;color:#888;">本报价由系统生成，金额以双方书面确认为准。</p>
</div>`;

  const plainItems = items
    .map((item) => {
      const tiers = displayTiers(item);
      const head = [String(item.line_no), productTitle(item), productSpec(item), productMeta(item), item.remark || ""]
        .filter((value) => value !== "")
        .join(" | ");
      return [
        head,
        ...tiers.map((tier) => `  ${rangeLabel(tier, item)} | ${header.currency} ${formatMoneyValue(tier.unitPrice)}`),
      ].join("\n");
    })
    .join("\n\n");

  const plain = [
    intro || `您好${header.contact_name ? ` ${header.contact_name}` : ""}，以下是我们的正式报价，请查收。`,
    "",
    `报价单 ${header.code}`,
    `报价日期：${header.quote_date}`,
    `有效期至：${header.valid_until || "—"}`,
    `客户：${header.account_name || "—"}`,
    "",
    plainItems,
    "",
    ...termLines,
    "",
    "本报价由系统生成，金额以双方书面确认为准。",
  ].join("\n");

  return { html, plain };
}

export interface QuoteEmailInput {
  quoteId: string;
  accountId: string;
  to: string;
  cc: string;
  subject: string;
  intro: string;
  attachDocuments: boolean;
}

/** 发送报价邮件：SMTP 真正发信成功后，报价才进入 sent，并回写收件人与邮件 id */
export async function sendQuoteEmail(input: QuoteEmailInput): Promise<QuoteActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const quoteId = text(input.quoteId, 64);
    const accountId = text(input.accountId, 64);
    if (!UUID_PATTERN.test(quoteId)) {
      throw new Error("报价单标识格式不正确");
    }
    if (!UUID_PATTERN.test(accountId)) {
      throw new Error("请选择发件邮箱");
    }
    const to = parseEmails(input.to, "收件人");
    if (to.length === 0) {
      throw new Error("请填写收件人");
    }
    const cc = parseEmails(input.cc, "抄送");
    const subject = text(input.subject, 500).replace(/[\r\n]+/g, " ").trim();
    if (!subject) {
      throw new Error("请填写邮件主题");
    }
    const intro = typeof input.intro === "string" ? input.intro.trim().slice(0, 5000) : "";
    const attachDocuments = Boolean(input.attachDocuments);

    const loaded = await withUserContext(context, async (client) => {
      const quote = await client.query<
        QuoteEmailHeader & {
          id: string;
          status: string;
          department_id: string;
          sales_user_id: string | null;
          account_id: string;
          contact_id: string | null;
        }
      >(
        `select q.id, q.code, q.status, q.department_id, q.sales_user_id, q.account_id,
                q.contact_id, q.quote_date::text as quote_date,
                q.valid_until::text as valid_until, q.currency,
                q.total_amount::text as total_amount, q.price_term, q.price_term_note,
                q.payment_term, q.port_loading, q.port_destination, q.bank_name,
                q.bank_account, q.remark, q.exporter, q.brand,
                q.approval_status, q.letterhead_snapshot,
                a.name as account_name, c.name as contact_name
           from quotes q
           left join crm_accounts a on a.id = q.account_id
           left join crm_contacts c on c.id = q.contact_id
          where q.id = $1 and q.tenant_id = $2`,
        [quoteId, context.tenantId],
      );
      const row = quote.rows[0];
      if (!row) {
        throw new Error("报价单不存在或你无权操作");
      }
      await requireContextPermission(client, context, "trade:quote_write", {
        kind: "quote",
        id: quoteId,
        departmentId: row.department_id,
        ownerUserId: row.sales_user_id,
      });
      if (row.status !== "draft" && row.status !== "sent") {
        throw new Error("只有草稿或已发送的报价可以发送邮件");
      }
      // 未通过审批不得对外发送；L1 例外（保留管理员兜底能力）
      if (row.approval_status !== "approved" && context.accessLevel !== "L1") {
        throw new Error("报价单尚未通过审批，不能发送报价邮件（L1 除外）");
      }

      const items = await client.query<QuoteEmailItem>(
        `select line_no, product_code, customer_sku, hs_code, name_cn, name_en, spec_cn,
                model, material, brand, lead_time, moq, carton_spec, unit, color,
                moq_qty::text as moq_qty, price_tiers,
                unit_price::text as unit_price, qty::text as qty, amount::text as amount, remark
           from quote_items
          where quote_id = $1 and tenant_id = $2
          order by line_no`,
        [quoteId, context.tenantId],
      );
      if (items.rows.length === 0) {
        throw new Error("请先添加产品明细再发送报价");
      }

      const account = await loadSendAccount(client, context, accountId);
      const secret = await loadMailSecret(client, accountId);
      const documents = attachDocuments
        ? await client.query<{ id: string; name: string; mime: string | null; storage_key: string; size_bytes: number }>(
            `select id, name, mime, storage_key, size_bytes
               from quote_documents
              where quote_id = $1 and tenant_id = $2
              order by created_at desc
              limit 10`,
            [quoteId, context.tenantId],
          )
        : { rows: [] as { id: string; name: string; mime: string | null; storage_key: string; size_bytes: number }[] };

      return { row, items: items.rows, account, secret, documents: documents.rows };
    });

    const attachments: { filename: string; mime: string; sha256: string; bytes: Uint8Array }[] = [];
    let totalBytes = 0;
    for (const document of loaded.documents) {
      if (document.size_bytes > 25 * 1024 * 1024) {
        continue;
      }
      const object = await getObject(document.storage_key).catch(() => null);
      if (!object) {
        continue;
      }
      totalBytes += object.body.byteLength;
      if (totalBytes > 40 * 1024 * 1024) {
        throw new Error("随邮件附件总大小超过 40MB，请减少相关文档后再发送");
      }
      attachments.push({
        filename: document.name,
        mime: document.mime || object.contentType,
        sha256: createHash("sha256").update(object.body).digest("hex"),
        bytes: object.body,
      });
    }

    const content = buildQuoteEmailContent(loaded.row, loaded.items, intro);
    // 回复地址默认取本单据固化的对外联系方式邮箱，避免回复落到个人邮箱
    const replyTo = snapshotContactEmail(loaded.row.letterhead_snapshot);
    const result = await sendMailCore({
      context,
      account: loaded.account,
      secret: loaded.secret,
      to,
      cc,
      bcc: [],
      subject,
      body: content.plain,
      bodyHtml: content.html,
      replyTo,
      signature: null,
      attachments,
      dsnRequested: false,
      mdnRequested: false,
      threadKey: null,
      draft: null,
      crmAccountId: loaded.row.account_id,
      crmContactId: loaded.row.contact_id ?? "",
    });

    let stateWarning = "";
    try {
      await withUserContext(context, async (client) => {
        const updated = await client.query(
          `update quotes
              set status = 'sent',
                  sent_at = coalesce(sent_at, now()),
                  sent_to = $1,
                  sent_mail_id = $2,
                  updated_at = now()
            where id = $3 and tenant_id = $4 and status in ('draft', 'sent')`,
          [to.join(", "), result.persistedId || null, quoteId, context.tenantId],
        );
        if (!updated.rowCount) {
          throw new Error("报价状态已变化");
        }
        await auditInTx(client, context, {
          actorUserId: context.userId,
          departmentId: loaded.row.department_id,
          action: "trade.quote.send",
          targetType: "quote",
          targetId: quoteId,
          payload: {
            code: loaded.row.code,
            from: loaded.row.status,
            to,
            cc,
            subject,
            mailMessageId: result.persistedId || null,
            attachments: attachments.map((item) => item.filename),
          },
        });
      });
    } catch (error) {
      stateWarning = `；邮件已发送，但报价状态更新失败：${toPermissionMessage(error)}`;
    }

    refresh();
    return { ok: true, message: `${result.message}${stateWarning}` };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 转合同时客户确认的最终数量与单价；只作用于合同快照，不回写原报价 */
export interface QuoteConvertOverride {
  /** 报价明细 id，用于定位合同里对应的 source_quote_item_id */
  itemId: string;
  qty: number;
  unitPrice: number;
}

/** 转合同：真实创建合同草稿并复制报价表头与明细，敏感字段由库内函数搬运 */
export async function convertQuoteToContract(
  quoteId: string,
  overrides?: QuoteConvertOverride[],
): Promise<QuoteActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(quoteId, 64);
    if (!UUID_PATTERN.test(id)) {
      throw new Error("报价单标识格式不正确");
    }
    const overrideMap = new Map<string, { qty: number; unitPrice: number }>();
    for (const item of overrides ?? []) {
      const itemId = text(item.itemId, 64);
      if (!UUID_PATTERN.test(itemId)) {
        throw new Error("明细标识格式不正确");
      }
      if (!Number.isFinite(item.qty) || item.qty <= 0) {
        throw new Error("最终数量必须是大于 0 的数字");
      }
      if (!Number.isFinite(item.unitPrice) || item.unitPrice < 0) {
        throw new Error("最终单价必须是不小于 0 的数字");
      }
      overrideMap.set(itemId, { qty: item.qty, unitPrice: item.unitPrice });
    }

    let contractCode = "";
    let contractId = "";
    await withUserContext(context, async (client) => {
      const current = await loadQuoteForWrite(client, context, id);
      await requireContextPermission(client, context, "trade:quote_write", {
        kind: "quote",
        id,
        departmentId: current.department_id,
        ownerUserId: current.sales_user_id,
      });
      await requireContextPermission(client, context, "trade:contract_write", {
        kind: "contract",
        departmentId: current.department_id,
        ownerUserId: current.sales_user_id || context.userId,
      });
      if (current.status !== "accepted") {
        throw new Error("只有客户已确认的报价可以转合同");
      }

      const quote = await client.query<{
        code: string;
        quote_date: string;
        sales_user_id: string | null;
        account_id: string;
        contact_id: string | null;
        customer_grade: string | null;
        exporter: string | null;
        port_loading: string | null;
        port_destination: string | null;
        total_amount: string;
        currency: string;
        fx_rate: string | null;
        amount_cny: string | null;
        price_term: string | null;
        price_term_note: string | null;
        payment_term: string | null;
        bank_account: string | null;
        bank_name: string | null;
        remark: string | null;
        account_address: string | null;
      }>(
        `select q.code, q.quote_date::text as quote_date, q.sales_user_id, q.account_id,
                q.contact_id, q.customer_grade, q.exporter, q.port_loading,
                q.port_destination, q.total_amount::text as total_amount, q.currency,
                q.fx_rate::text as fx_rate, q.amount_cny::text as amount_cny,
                q.price_term, q.price_term_note, q.payment_term, q.bank_account,
                q.bank_name, q.remark, a.address as account_address
           from quotes q
           left join crm_accounts a on a.id = q.account_id
          where q.id = $1 and q.tenant_id = $2`,
        [id, context.tenantId],
      );
      const header = quote.rows[0];
      if (!header) {
        throw new Error("报价单不存在或无权操作");
      }

      const code = await client.query<{ code: string }>(
        "select app.next_trade_code($1, 'contract') as code",
        [context.tenantId],
      );
      contractCode = code.rows[0]?.code ?? "";
      const inserted = await client.query<{ id: string }>(
        `insert into contracts (
           tenant_id, department_id, code, from_quote_id, quote_code, contract_date,
           sales_user_id, account_id, contact_id, customer_grade, account_address,
           exporter, port_loading, port_destination, total_amount, currency, fx_rate,
           amount_cny, price_term, price_term_note, payment_term, bank_account,
           bank_name, remark, status, revision_no, created_by
         ) values (
           $1, $2, $3, $4, $5, $6::date, $7, $8, $9, $10, $11, $12, $13, $14,
           $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, 'draft', 1, $25
         )
         returning id`,
        [
          context.tenantId,
          current.department_id,
          contractCode,
          id,
          header.code,
          header.quote_date,
          header.sales_user_id || context.userId,
          header.account_id,
          header.contact_id,
          header.customer_grade,
          header.account_address,
          header.exporter,
          header.port_loading,
          header.port_destination,
          header.total_amount,
          header.currency,
          header.fx_rate,
          header.amount_cny,
          header.price_term,
          header.price_term_note,
          header.payment_term,
          header.bank_account,
          header.bank_name,
          header.remark,
          context.userId,
        ],
      );
      contractId = inserted.rows[0]?.id ?? "";
      if (!contractId) {
        throw new Error("合同创建失败");
      }

      await client.query(
        `insert into contract_items (
           tenant_id, contract_id, source_quote_item_id, product_id, line_no, product_code,
           customer_sku, hs_code, name_cn, name_en, spec_cn, model, material, brand,
           lead_time, moq, carton_spec, unit, unit_price, currency, qty, amount,
           shipped_qty, remaining_qty, pack_qty, pack_unit, carton_qty, carton_unit,
           gross_weight, net_weight, length, width, height, volume, image_key, remark,
           color, packaging_type, packaging_note
         )
         select tenant_id, $1, id, product_id, line_no, product_code, customer_sku,
                hs_code, name_cn, name_en, spec_cn, model, material, brand, lead_time,
                moq, carton_spec, unit,
                case when jsonb_array_length(price_tiers) > 0
                     then (price_tiers->0->>'unitPrice')::numeric
                     else unit_price end,
                currency,
                coalesce(moq_qty, qty),
                round(
                  coalesce(moq_qty, qty) *
                  case when jsonb_array_length(price_tiers) > 0
                       then (price_tiers->0->>'unitPrice')::numeric
                       else unit_price end,
                  2
                ),
                0, coalesce(moq_qty, qty), pack_qty, pack_unit, carton_qty, carton_unit,
                gross_weight, net_weight, length, width, height, volume, image_key, remark,
                color, packaging_type, packaging_note
           from quote_items
          where quote_id = $2 and tenant_id = $3`,
        [contractId, id, context.tenantId],
      );

      await client.query("select app.copy_quote_financials_to_contract($1, $2)", [id, contractId]);

      // 客户最终确认的数量/单价只覆盖合同快照，不回写原报价；合同总额按差额同步。
      if (overrideMap.size > 0) {
        const beforeSum = await client.query<{ total: string }>(
          `select coalesce(sum(amount), 0)::text as total
             from contract_items
            where contract_id = $1 and tenant_id = $2`,
          [contractId, context.tenantId],
        );
        for (const [itemId, patch] of overrideMap) {
          await client.query(
            `update contract_items
                set qty = $1, unit_price = $2,
                    amount = round($1::numeric * $2::numeric, 2),
                    remaining_qty = $1
              where contract_id = $3 and tenant_id = $4 and source_quote_item_id = $5`,
            [patch.qty, patch.unitPrice, contractId, context.tenantId, itemId],
          );
        }
        const afterSum = await client.query<{ total: string }>(
          `select coalesce(sum(amount), 0)::text as total
             from contract_items
            where contract_id = $1 and tenant_id = $2`,
          [contractId, context.tenantId],
        );
        const delta = Number(afterSum.rows[0]?.total ?? 0) - Number(beforeSum.rows[0]?.total ?? 0);
        if (delta !== 0) {
          await client.query(
            `update contracts
                set total_amount = round(total_amount + $1::numeric, 2),
                    updated_at = now()
              where id = $2 and tenant_id = $3`,
            [delta, contractId, context.tenantId],
          );
        }
      }

      const updated = await client.query(
        `update quotes
            set status = 'converted',
                contract_id = $1,
                contract_code = $2,
                converted_at = now(),
                converted_by = $3,
                updated_at = now()
          where id = $4 and tenant_id = $5 and status = 'accepted'`,
        [contractId, contractCode, context.userId, id, context.tenantId],
      );
      if (!updated.rowCount) {
        throw new Error("报价状态已变化，请刷新后重试");
      }
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: current.department_id,
        action: "trade.quote.convert",
        targetType: "quote",
        targetId: id,
        payload: { from: current.status, to: "converted", contractCode, contractId },
      });
    });

    refresh();
    revalidatePath("/crm/contracts");
    return {
      ok: true,
      message: `已转合同 ${contractCode}，合同草稿已生成`,
    };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 删除报价相关文档：先删库记录，提交后清理磁盘文件 */
export async function deleteQuoteDocument(documentId: string): Promise<QuoteActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(documentId, 64);
    if (!UUID_PATTERN.test(id)) {
      throw new Error("文档标识格式不正确");
    }

    const storageKey = await withUserContext(context, async (client) => {
      const document = await client.query<{
        name: string;
        storage_key: string;
        quote_id: string;
        department_id: string;
        sales_user_id: string | null;
      }>(
        `select d.name, d.storage_key, d.quote_id, q.department_id, q.sales_user_id
           from quote_documents d
           join quotes q on q.id = d.quote_id
          where d.id = $1 and d.tenant_id = $2`,
        [id, context.tenantId],
      );
      const row = document.rows[0];
      if (!row) {
        throw new Error("文档不存在或你无权删除");
      }
      await requireContextPermission(client, context, "trade:quote_write", {
        kind: "quote",
        id: row.quote_id,
        departmentId: row.department_id,
        ownerUserId: row.sales_user_id,
      });
      const removed = await client.query(
        "delete from quote_documents where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      if (!removed.rowCount) {
        throw new Error("文档不存在或你无权删除");
      }
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: row.department_id,
        action: "trade.quote.document_deleted",
        targetType: "quote",
        targetId: row.quote_id,
        payload: { documentId: id, name: row.name },
      });
      return row.storage_key;
    });

    await deleteObject(storageKey);
    refresh();
    return { ok: true, message: "文档已删除" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}
