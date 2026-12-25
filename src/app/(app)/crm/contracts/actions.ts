"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import {
  REJECT_REASON_REQUIRED_MESSAGE,
  clampRejectReason,
  isRejectReasonFilled,
} from "@/lib/crm/approval-reason";
import {
  getCompanyLetterhead,
  getDefaultCompanyLetterhead,
  toLetterheadSnapshot,
} from "@/lib/crm/letterheads";
import { resolveSelectableQuoteContact } from "@/lib/crm/quote-contact";
import { collectCjkIssues } from "@/lib/crm/outward-format";
import { resolveUserContext, withUserContext, type UserContext } from "@/lib/db/user-context";
import { loadNotifyEmail, notifyApprovalDecision } from "@/lib/notifications/approval";
import { authorize } from "@/lib/permissions/authorize";
import { PermissionDeniedError, toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission, resolveContextPermissions } from "@/lib/permissions/server";
import { deleteObject } from "@/lib/storage/local";

export type ContractActionResult =
  | { ok: true; message: string; contractId?: string }
  | { ok: false; message: string };

export type ContractStatusAction =
  | "submit"
  | "approve"
  | "reject"
  | "reopen"
  | "ship"
  | "complete"
  | "cancel"
  | "archive";

export interface ContractItemInput {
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

export interface ContractInput {
  id?: string;
  contractDate: string;
  latestShipDate: string;
  salesUserId: string;
  accountId: string;
  contactId: string;
  accountAddress: string;
  exporter: string;
  exporterAddress: string;
  exporterPhone: string;
  transportMode: string;
  customsCode: string;
  portLoading: string;
  portDestination: string;
  currency: string;
  fxRate: string;
  internalFxRate: string;
  priceTerm: string;
  priceTermNote: string;
  paymentTerm: string;
  paymentMethod: string;
  paymentAccountId: string;
  subtotalAmount: string;
  discountAmount: string;
  freightAmount: string;
  otherChargesAmount: string;
  termsTemplateId: string;
  buyerSnapshot?: Record<string, string>;
  bankAccount: string;
  bankName: string;
  shippingDeadline: string;
  documentsNote: string;
  inspectionNote: string;
  specialNote: string;
  remark: string;
  expectedRatio: string;
  exporterSignature: string;
  importerSignature: string;
  displayInfo: Record<string, string>;
  terms: Record<string, string>;
  otherInfo: Record<string, string>;
  approvalRequired: boolean;
  /** 公司抬头 id：服务端按 id 读取并固化为快照；为空时使用当前默认抬头 */
  letterheadId: string;
  /** 对外联系方式（成员 id）：不传时默认当前用户 */
  contactUserId?: string;
  items: ContractItemInput[];
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;
const STATUS_ACTION: Record<ContractStatusAction, { from: string[]; to: string }> = {
  submit: { from: ["draft", "rejected", "revising"], to: "pending_approval" },
  approve: { from: ["pending_approval"], to: "approved" },
  reject: { from: ["pending_approval"], to: "rejected" },
  reopen: { from: ["approved", "shipping"], to: "revising" },
  ship: { from: ["approved"], to: "shipping" },
  complete: { from: ["shipping", "signed"], to: "completed" },
  cancel: { from: ["draft", "revising", "rejected", "pending_approval", "approved"], to: "cancelled" },
  archive: { from: ["draft", "rejected", "cancelled", "completed"], to: "archived" },
};

function text(value: unknown, max = 200): string {
  return (typeof value === "string" ? value.trim() : "").slice(0, max);
}

function stringRecord(value: unknown, max = 500): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const name = text(key, 40);
    const content = text(item, max);
    if (name && content) {
      out[name] = content;
    }
  }
  return out;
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

function optionalInteger(value: unknown, label: string, max: number): number | null {
  const parsed = optionalNumber(value, label, max);
  if (parsed === null) {
    return null;
  }
  if (!Number.isInteger(parsed)) {
    throw new Error(`${label}必须是整数`);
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

function refresh(): void {
  revalidatePath("/crm/contracts");
  revalidatePath("/crm/quotes");
  // 审批状态在列表、审批中心与合同审批页之间同步，避免其他页面仍显示旧状态
  revalidatePath("/me/approvals");
  revalidatePath("/crm/contracts/approvals");
  revalidatePath("/crm/contracts/query");
}

async function loadContractForWrite(
  client: PoolClient,
  context: UserContext,
  contractId: string,
): Promise<{ department_id: string; sales_user_id: string | null; status: string; revision_no: number; approval_required: boolean }> {
  const { rows } = await client.query<{
    department_id: string;
    sales_user_id: string | null;
    status: string;
    revision_no: number;
    approval_required: boolean;
  }>(
    `select department_id, sales_user_id, status, revision_no, approval_required
       from contracts
      where id = $1 and tenant_id = $2`,
    [contractId, context.tenantId],
  );
  const row = rows[0];
  if (!row) {
    throw new Error("合同不存在或你无权操作");
  }
  return row;
}

async function snapshotRevision(
  client: PoolClient,
  context: UserContext,
  contractId: string,
  revisionNo: number,
): Promise<void> {
  await client.query(
    `insert into contract_revisions (tenant_id, contract_id, revision_no, snapshot, created_by)
     select $1, c.id, $3,
            jsonb_build_object(
              'quote', jsonb_build_object(
                'code', c.code, 'from_quote_id', c.from_quote_id, 'quote_code', c.quote_code,
                'contract_date', c.contract_date, 'latest_ship_date', c.latest_ship_date,
                'sales_user_id', c.sales_user_id, 'account_id', c.account_id,
                'contact_id', c.contact_id, 'customer_grade', c.customer_grade,
                'account_address', c.account_address, 'exporter', c.exporter,
                'exporter_address', c.exporter_address, 'exporter_phone', c.exporter_phone,
                'transport_mode', c.transport_mode, 'port_loading', c.port_loading,
                'port_destination', c.port_destination, 'total_amount', c.total_amount,
                'currency', c.currency, 'fx_rate', c.fx_rate, 'amount_cny', c.amount_cny,
                'price_term', c.price_term, 'price_term_note', c.price_term_note,
                'payment_term', c.payment_term, 'bank_account', c.bank_account,
                'bank_name', c.bank_name, 'shipping_deadline', c.shipping_deadline,
                'documents_note', c.documents_note, 'inspection_note', c.inspection_note,
                'special_note', c.special_note, 'remark', c.remark, 'status', c.status,
                'customs_code', c.customs_code, 'approval_required', c.approval_required,
                'expected_ratio', c.expected_ratio,
                'exporter_signature', c.exporter_signature, 'importer_signature', c.importer_signature,
                'display_info', c.display_info, 'terms', c.terms, 'other_info', c.other_info,
                'payment_method', c.payment_method, 'payment_account_id', c.payment_account_id,
                'payment_snapshot', c.payment_snapshot, 'terms_template_id', c.terms_template_id,
                'subtotal_amount', c.subtotal_amount, 'discount_amount', c.discount_amount,
                'freight_amount', c.freight_amount, 'other_charges_amount', c.other_charges_amount,
                'buyer_snapshot', c.buyer_snapshot, 'letterhead_snapshot', c.letterhead_snapshot
              ),
              'items', coalesce((
                select jsonb_agg(jsonb_build_object(
                  'product_id', i.product_id, 'line_no', i.line_no,
                  'product_code', i.product_code, 'customer_sku', i.customer_sku,
                  'hs_code', i.hs_code, 'name_cn', i.name_cn, 'name_en', i.name_en,
                  'spec_cn', i.spec_cn, 'model', i.model, 'material', i.material,
                  'brand', i.brand, 'lead_time', i.lead_time, 'moq', i.moq,
                  'carton_spec', i.carton_spec, 'unit', i.unit, 'unit_price', i.unit_price,
                  'currency', i.currency, 'qty', i.qty, 'amount', i.amount,
                  'shipped_qty', i.shipped_qty, 'remaining_qty', i.remaining_qty,
                  'pack_qty', i.pack_qty, 'pack_unit', i.pack_unit,
                  'carton_qty', i.carton_qty, 'carton_unit', i.carton_unit,
                  'gross_weight', i.gross_weight, 'net_weight', i.net_weight,
                  'length', i.length, 'width', i.width, 'height', i.height,
                  'volume', i.volume, 'image_key', i.image_key, 'remark', i.remark
                ))
                  from contract_items i
                 where i.contract_id = c.id and i.tenant_id = c.tenant_id
              ), '[]'::jsonb)
            ),
            $4
       from contracts c
      where c.id = $2 and c.tenant_id = $1`,
    [context.tenantId, contractId, revisionNo, context.userId],
  );
}

/** 新建 / 保存合同：仅草稿可编辑，明细按行 id 增量更新 */
export async function saveContract(input: ContractInput): Promise<ContractActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const contractId = text(input.id, 64);
    const editing = Boolean(contractId);
    if (editing && !UUID_PATTERN.test(contractId)) {
      throw new Error("合同标识格式不正确");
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
    const contractDate = optionalDate(input.contractDate, "签约日期") ?? new Date().toISOString().slice(0, 10);
    const latestShipDate = optionalDate(input.latestShipDate, "最迟出口日期");
    if (latestShipDate && latestShipDate < contractDate) {
      throw new Error("最迟出口日期不能早于签约日期");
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
      throw new Error("单张合同最多 200 条明细");
    }
    const fxRate = optionalNumber(input.fxRate, "汇率", 999999);
    const internalFxRate = optionalNumber(input.internalFxRate, "内部锁汇汇率", 999999);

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
      const unitPrice = requiredNumber(item.unitPrice, `第 ${line} 行单价`, 999999999);
      const qty = requiredNumber(item.qty, `第 ${line} 行数量`, 999999999);
      const amount = Math.round(unitPrice * qty * 100) / 100;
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
        moq: text(item.moq, 80),
        cartonSpec: text(item.cartonSpec, 120),
        unit: text(item.unit, 24),
        color: text(item.color, 80),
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

    const subtotalAmount =
      Math.round(parsedItems.reduce((sum, item) => sum + item.amount, 0) * 100) / 100;
    const discountAmount = optionalNumber(input.discountAmount, "折扣金额", 999999999) ?? 0;
    const freightAmount = optionalNumber(input.freightAmount, "运费", 999999999) ?? 0;
    const otherChargesAmount = optionalNumber(input.otherChargesAmount, "其他费用", 999999999) ?? 0;
    const totalAmount =
      Math.round((subtotalAmount - discountAmount + freightAmount + otherChargesAmount) * 100) / 100;
    const amountCny = fxRate === null ? null : Math.round(totalAmount * fxRate * 100) / 100;

    if (!context.activeDepartmentId) {
      throw new Error("当前账号没有有效任用，无法维护合同");
    }

    let savedId = contractId;
    await withUserContext(context, async (client) => {
      const permissions = await resolveContextPermissions(client, context);
      const currentForWrite = editing ? await loadContractForWrite(client, context, contractId) : null;
      const departmentId = currentForWrite ? currentForWrite.department_id : context.activeDepartmentId;
      if (!departmentId) {
        throw new Error("缺少部门上下文");
      }
      const writeResource = {
        kind: "contract",
        id: editing ? contractId : undefined,
        departmentId,
        ownerUserId: currentForWrite ? currentForWrite.sales_user_id : salesUserId || context.userId,
      };
      await requireContextPermission(client, context, "trade:contract_write", writeResource);

      // 免审批只能由持有审批权限的人设置；否则客户端伪造 approvalRequired=false 即可绕过审批
      const wantsSkipApproval = input.approvalRequired === false;
      const canSkipApproval =
        wantsSkipApproval && authorize(permissions, "trade:contract_approve", writeResource).allowed;

      const account = await client.query<{
        grade: string | null;
        address: string | null;
        company_name: string | null;
        country: string | null;
        company_name_en: string | null;
        address_en: string | null;
      }>(
        `select grade, address, company_name, country, company_name_en, address_en
           from crm_accounts
          where id = $1 and tenant_id = $2 and archived_at is null`,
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

      // 抬头快照：按所选 id 在库内读取后固化；未选择时使用当前默认抬头兜底
      const requestedLetterheadId = text(input.letterheadId, 64);
      const contactUserId = text(input.contactUserId, 64);
      if (contactUserId && !UUID_PATTERN.test(contactUserId)) {
        throw new Error("对外联系方式格式不正确");
      }
      // 对外联系方式：按当前账号等级校验（L3 本人 / L2 本人+同部门 L3 / L1 全租户），
      // 只写入本单据快照，不回写员工主档
      const contactMember = await resolveSelectableQuoteContact(
        client,
        context,
        contactUserId || context.userId,
      );
      let letterheadSnapshot: string | null = null;
      if (requestedLetterheadId) {
        if (!UUID_PATTERN.test(requestedLetterheadId)) {
          throw new Error("公司抬头标识格式不正确");
        }
        const record = await getCompanyLetterhead(client, context.tenantId, requestedLetterheadId);
        if (!record) {
          throw new Error("公司抬头不存在或不可用");
        }
        letterheadSnapshot = JSON.stringify({
          ...toLetterheadSnapshot(record),
          contactUserId: contactMember.id,
          contactName: contactMember.name,
          contactEmail: contactMember.email,
          contactPhone: contactMember.phone,
        });
      } else {
        const fallback = await getDefaultCompanyLetterhead(client, context.tenantId);
        if (fallback) {
          letterheadSnapshot = JSON.stringify({
            ...toLetterheadSnapshot(fallback),
            contactUserId: contactMember.id,
            contactName: contactMember.name,
            contactEmail: contactMember.email,
            contactPhone: contactMember.phone,
          });
        }
      }

      const requestedPaymentAccountId = text(input.paymentAccountId, 64);
      let paymentSnapshot: string | null = null;
      if (requestedPaymentAccountId) {
        if (!UUID_PATTERN.test(requestedPaymentAccountId)) {
          throw new Error("收款账户标识格式不正确");
        }
        const paymentAccount = await client.query<{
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
        }>(
          `select id, method, currency, beneficiary, bank_name, bank_address,
                  account_number, swift_code, paypal_email, wu_receiver_name,
                  wu_receiver_country, wu_receiver_phone
             from company_payment_accounts
            where id = $1 and tenant_id = $2 and enabled`,
          [requestedPaymentAccountId, context.tenantId],
        );
        const record = paymentAccount.rows[0];
        if (!record) {
          throw new Error("收款账户不存在或已停用");
        }
        paymentSnapshot = JSON.stringify({
          id: record.id,
          method: record.method,
          currency: record.currency ?? "",
          beneficiary: record.beneficiary ?? "",
          bankName: record.bank_name ?? "",
          bankAddress: record.bank_address ?? "",
          accountNumber: record.account_number ?? "",
          swiftCode: record.swift_code ?? "",
          paypalEmail: record.paypal_email ?? "",
          wuReceiverName: record.wu_receiver_name ?? "",
          wuReceiverCountry: record.wu_receiver_country ?? "",
          wuReceiverPhone: record.wu_receiver_phone ?? "",
        });
      }

      const buyerRecord = account.rows[0];
      const buyerSnapshot = JSON.stringify({
        companyName:
          text(input.buyerSnapshot?.companyName, 200) ||
          text(buyerRecord?.company_name_en, 200) ||
          text(buyerRecord?.company_name, 200),
        address:
          text(input.buyerSnapshot?.address, 300) ||
          text(buyerRecord?.address_en, 300) ||
          text(buyerRecord?.address, 300),
        country: text(input.buyerSnapshot?.country, 120) || text(buyerRecord?.country, 120),
      });

      const header = {
        contractDate,
        latestShipDate,
        salesUserId: salesUserId || context.userId,
        accountId,
        contactId: contactId || null,
        accountAddress: text(input.accountAddress, 300) || text(account.rows[0]?.address ?? "", 300) || null,
        exporter: text(input.exporter, 160) || null,
        exporterAddress: text(input.exporterAddress, 300) || null,
        exporterPhone: text(input.exporterPhone, 60) || null,
        transportMode: text(input.transportMode, 40) || null,
        customsCode: text(input.customsCode, 40) || null,
        portLoading: text(input.portLoading, 120) || null,
        portDestination: text(input.portDestination, 120) || null,
        totalAmount,
        currency,
        fxRate,
        amountCny,
        priceTerm: text(input.priceTerm, 40) || null,
        priceTermNote: text(input.priceTermNote, 500) || null,
        paymentTerm: text(input.paymentTerm, 120) || null,
        paymentMethod: text(input.paymentMethod, 80) || null,
        paymentAccountId: requestedPaymentAccountId ? requestedPaymentAccountId : null,
        paymentSnapshot,
        subtotalAmount,
        discountAmount,
        freightAmount,
        otherChargesAmount,
        termsTemplateId: text(input.termsTemplateId, 64) || null,
        buyerSnapshot,
        bankAccount: text(input.bankAccount, 160) || null,
        bankName: text(input.bankName, 160) || null,
        shippingDeadline: text(input.shippingDeadline, 120) || null,
        documentsNote: text(input.documentsNote, 500) || null,
        inspectionNote: text(input.inspectionNote, 500) || null,
        specialNote: text(input.specialNote, 2000) || null,
        remark: text(input.remark, 2000) || null,
        expectedRatio: optionalNumber(input.expectedRatio, "预计收汇比例", 100),
        exporterSignature: text(input.exporterSignature, 120) || null,
        importerSignature: text(input.importerSignature, 120) || null,
        displayInfo: stringRecord(input.displayInfo, 1000),
        terms: stringRecord(input.terms, 2000),
        otherInfo: stringRecord(input.otherInfo, 2000),
        approvalRequired: !canSkipApproval,
      };

      if (editing) {
        const current = await loadContractForWrite(client, context, contractId);
        if (!["draft", "rejected", "revising"].includes(current.status)) {
          throw new Error("只有草稿、审批退回或修改中的合同可以编辑");
        }
        // 已提交过的合同再次修改时先存上一版快照，再推进 revision_no
        const snapshotTaken = ["rejected", "revising"].includes(current.status);
        if (snapshotTaken) {
          await snapshotRevision(client, context, contractId, current.revision_no);
        }
        const updated = await client.query(
          `update contracts
              set contract_date = $1, latest_ship_date = $2, sales_user_id = $3, account_id = $4,
                  contact_id = $5, account_address = $6, exporter = $7, exporter_address = $8,
                  exporter_phone = $9, transport_mode = $10, customs_code = $11,
                  port_loading = $12, port_destination = $13, total_amount = $14,
                  currency = $15, fx_rate = $16, amount_cny = $17, price_term = $18,
                  price_term_note = $19, payment_term = $20, bank_account = $21,
                  bank_name = $22, shipping_deadline = $23, documents_note = $24,
                  inspection_note = $25, special_note = $26, remark = $27,
                  status = case when status in ('rejected', 'revising') then 'revising' else status end,
                  updated_at = now()
            where id = $28 and tenant_id = $29 and status in ('draft', 'rejected', 'revising')`,
          [
            header.contractDate,
            header.latestShipDate,
            header.salesUserId,
            header.accountId,
            header.contactId,
            header.accountAddress,
            header.exporter,
            header.exporterAddress,
            header.exporterPhone,
            header.transportMode,
            header.customsCode,
            header.portLoading,
            header.portDestination,
            header.totalAmount,
            header.currency,
            header.fxRate,
            header.amountCny,
            header.priceTerm,
            header.priceTermNote,
            header.paymentTerm,
            header.bankAccount,
            header.bankName,
            header.shippingDeadline,
            header.documentsNote,
            header.inspectionNote,
            header.specialNote,
            header.remark,
            contractId,
            context.tenantId,
          ],
        );
        if (!updated.rowCount) {
          throw new Error("合同不存在或状态已变化");
        }
        if (snapshotTaken) {
          await client.query(
            "update contracts set revision_no = revision_no + 1 where id = $1 and tenant_id = $2",
            [contractId, context.tenantId],
          );
        }
      } else {
        const code = await client.query<{ code: string }>(
          "select app.next_trade_code($1, 'contract') as code",
          [context.tenantId],
        );
        const inserted = await client.query<{ id: string }>(
          `insert into contracts (
             tenant_id, department_id, code, contract_date, latest_ship_date, sales_user_id,
             account_id, contact_id, customer_grade, account_address, exporter,
             exporter_address, exporter_phone, transport_mode, customs_code,
             port_loading, port_destination, total_amount, currency, fx_rate, amount_cny,
             price_term, price_term_note, payment_term, bank_account, bank_name,
             shipping_deadline, documents_note, inspection_note, special_note, remark,
             status, revision_no, created_by
           ) values (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
             $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30,
             $31, 'draft', 1, $32
           )
           returning id`,
          [
            context.tenantId,
            departmentId,
            code.rows[0]?.code ?? "",
            header.contractDate,
            header.latestShipDate,
            header.salesUserId,
            header.accountId,
            header.contactId,
            account.rows[0]?.grade ?? null,
            header.accountAddress,
            header.exporter,
            header.exporterAddress,
            header.exporterPhone,
            header.transportMode,
            header.customsCode,
            header.portLoading,
            header.portDestination,
            header.totalAmount,
            header.currency,
            header.fxRate,
            header.amountCny,
            header.priceTerm,
            header.priceTermNote,
            header.paymentTerm,
            header.bankAccount,
            header.bankName,
            header.shippingDeadline,
            header.documentsNote,
            header.inspectionNote,
            header.specialNote,
            header.remark,
            context.userId,
          ],
        );
        savedId = inserted.rows[0]?.id ?? "";
        if (!savedId) {
          throw new Error("合同创建失败");
        }
      }

      await client.query(
        `update contracts
            set expected_ratio = $1, exporter_signature = $2, importer_signature = $3,
                display_info = $4::jsonb, terms = $5::jsonb, other_info = $6::jsonb,
                approval_required = $7, letterhead_snapshot = $8::jsonb,
                payment_method = $9, payment_account_id = $10, payment_snapshot = $11::jsonb,
                subtotal_amount = $12, discount_amount = $13, freight_amount = $14,
                other_charges_amount = $15, terms_template_id = $16,
                buyer_snapshot = $17::jsonb
          where id = $18 and tenant_id = $19`,
        [
          header.expectedRatio,
          header.exporterSignature,
          header.importerSignature,
          JSON.stringify(header.displayInfo),
          JSON.stringify(header.terms),
          JSON.stringify(header.otherInfo),
          header.approvalRequired,
          letterheadSnapshot,
          header.paymentMethod,
          header.paymentAccountId,
          header.paymentSnapshot,
          header.subtotalAmount,
          header.discountAmount,
          header.freightAmount,
          header.otherChargesAmount,
          header.termsTemplateId,
          header.buyerSnapshot,
          savedId,
          context.tenantId,
        ],
      );

      const existing = await client.query<{ id: string }>(
        "select id from contract_items where contract_id = $1 and tenant_id = $2",
        [savedId, context.tenantId],
      );
      const existingIds = new Set(existing.rows.map((row) => row.id));
      const keptIds = new Set<string>();
      const profitMap: Record<string, string> = {};

      for (const item of parsedItems) {
        if (item.id) {
          if (!existingIds.has(item.id)) {
            throw new Error("合同明细已变化，请刷新后重试");
          }
          const updatedItem = await client.query<{ id: string }>(
            `update contract_items
                set line_no = $1, product_id = $2, product_code = $3, customer_sku = $4,
                    hs_code = $5, name_cn = $6, name_en = $7, spec_cn = $8,
                    model = $9, material = $10, brand = $11, lead_time = $12,
                    moq = $13, carton_spec = $14, unit = $15,
                    unit_price = $16, currency = $17, qty = $18, amount = $19,
                    shipped_qty = 0, remaining_qty = $18,
                    pack_qty = $20, pack_unit = $21, carton_qty = $22, carton_unit = $23,
                    gross_weight = $24, net_weight = $25, length = $26, width = $27,
                    height = $28, volume = $29, image_key = $30, remark = $31,
                    color = $32, packaging_type = $33, packaging_note = $34
              where id = $35 and contract_id = $36 and tenant_id = $37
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
              item.packagingType || null,
              item.packagingNote || null,
              item.id,
              savedId,
              context.tenantId,
            ],
          );
          if (!updatedItem.rowCount) {
            throw new Error("合同明细已变化，请刷新后重试");
          }
          keptIds.add(item.id);
          if (item.profitRate !== null) {
            profitMap[item.id] = String(item.profitRate);
          }
        } else {
          const insertedItem = await client.query<{ id: string }>(
            `insert into contract_items (
               tenant_id, contract_id, product_id, line_no, product_code, customer_sku,
               hs_code, name_cn, name_en, spec_cn, model, material, brand, lead_time,
               moq, carton_spec, unit, unit_price, currency, qty, amount,
               shipped_qty, remaining_qty, pack_qty, pack_unit, carton_qty, carton_unit,
               gross_weight, net_weight, length, width, height, volume, image_key, remark,
               color, packaging_type, packaging_note
             ) values (
               $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
               $16, $17, $18, $19, $20, $21, 0, $20, $22, $23, $24, $25, $26, $27,
               $28, $29, $30, $31, $32, $33, $34, $35, $36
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
          "delete from contract_items where contract_id = $1 and tenant_id = $2 and id = any($3::uuid[])",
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
        await client.query("select app.save_contract_financials($1, $2, $3, $4::jsonb)", [
          savedId,
          wantsFx ? internalFxRate : null,
          wantsFx,
          JSON.stringify(profitMap),
        ]);
      }

      const saved = await client.query<{ code: string }>(
        "select code from contracts where id = $1 and tenant_id = $2",
        [savedId, context.tenantId],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: editing ? "trade.contract.updated" : "trade.contract.created",
        targetType: "contract",
        targetId: savedId,
        payload: {
          code: saved.rows[0]?.code ?? null,
          items: parsedItems.length,
          status: "draft",
          financials_changed: wantsFx || Object.keys(profitMap).length > 0,
        },
      });
    });

    refresh();
    return { ok: true, contractId: savedId, message: editing ? "合同已保存" : "合同已创建" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 合同状态机：提交审批、审批通过/驳回、出货、完成、取消、归档 */
export async function updateContractStatus(
  contractId: string,
  action: ContractStatusAction,
  reason = "",
): Promise<ContractActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(contractId, 64);
    if (!UUID_PATTERN.test(id)) {
      throw new Error("合同标识格式不正确");
    }
    const transition = STATUS_ACTION[action];
    if (!transition) {
      throw new Error("状态操作非法");
    }
    // 退回必须写明原因：业务员需要据此修改，空原因会让驳回变成无信息阻断
    const rejectReason = clampRejectReason(reason);
    if (action === "reject" && !isRejectReasonFilled(rejectReason)) {
      throw new Error(REJECT_REASON_REQUIRED_MESSAGE);
    }

    let autoApproved = false;
    let notice:
      | {
          code: string;
          accountName: string | null;
          approverName: string | null;
          submitterEmail: string | null;
          submitterUserId: string | null;
        }
      | null = null;
    await withUserContext(context, async (client) => {
      const current = await loadContractForWrite(client, context, id);
      await requireContextPermission(client, context, "trade:contract_write", {
        kind: "contract",
        id,
        departmentId: current.department_id,
        ownerUserId: current.sales_user_id,
      });
      if (!transition.from.includes(current.status)) {
        throw new Error("当前状态不允许该操作");
      }
      if (action === "submit") {
        const items = await client.query<{
          line_no: number;
          name_en: string | null;
          name_cn: string | null;
          spec_cn: string | null;
          model: string | null;
          material: string | null;
          brand: string | null;
          color: string | null;
          packaging_type: string | null;
          packaging_note: string | null;
        }>(
          `select line_no, name_en, name_cn, spec_cn, model, material, brand,
                  color, packaging_type, packaging_note
             from contract_items
            where contract_id = $1 and tenant_id = $2
            order by line_no`,
          [id, context.tenantId],
        );
        if (items.rows.length === 0) {
          throw new Error("请先添加产品明细再提交审批");
        }
        // 对外 PDF 全英文：提交审批前拦截仍含中文的客户可见字段
        const outward = await client.query<{
          exporter: string | null;
          exporter_address: string | null;
          port_loading: string | null;
          port_destination: string | null;
          price_term: string | null;
          price_term_note: string | null;
          payment_term: string | null;
          buyer_snapshot: Record<string, unknown> | null;
          terms: Record<string, unknown> | null;
          account_company_en: string | null;
          account_company: string | null;
          account_name: string | null;
          account_address_en: string | null;
          account_address: string | null;
        }>(
          `select c.exporter, c.exporter_address, c.port_loading, c.port_destination,
                  c.price_term, c.price_term_note, c.payment_term, c.buyer_snapshot, c.terms,
                  a.company_name_en as account_company_en, a.company_name as account_company,
                  a.name as account_name, a.address_en as account_address_en,
                  a.address as account_address
             from contracts c
             left join crm_accounts a on a.id = c.account_id
            where c.id = $1 and c.tenant_id = $2`,
          [id, context.tenantId],
        );
        const header = outward.rows[0];
        const buyerText = (key: string) => {
          const value = header?.buyer_snapshot?.[key];
          return typeof value === "string" ? value : "";
        };
        const buyerCompany =
          buyerText("companyName") ||
          header?.account_company_en ||
          header?.account_company ||
          header?.account_name ||
          "";
        const buyerAddress = buyerText("address") || header?.account_address_en || header?.account_address || "";
        const termFields = Object.entries(header?.terms ?? {})
          .filter(([, value]) => typeof value === "string")
          .map(([key, value]) => ({
            key: `term.${key}`,
            label: `合同条款（${key}）`,
            value: value as string,
          }));
        const itemFields = items.rows.flatMap((item) => {
          const lineLabel = `第 ${item.line_no} 行`;
          return [
            { key: `item.${item.line_no}.name`, label: `${lineLabel}产品名称`, value: item.name_en || item.name_cn || "" },
            { key: `item.${item.line_no}.spec`, label: `${lineLabel}规格`, value: item.spec_cn || "" },
            { key: `item.${item.line_no}.model`, label: `${lineLabel}型号`, value: item.model || "" },
            { key: `item.${item.line_no}.material`, label: `${lineLabel}材质`, value: item.material || "" },
            { key: `item.${item.line_no}.brand`, label: `${lineLabel}品牌`, value: item.brand || "" },
            { key: `item.${item.line_no}.color`, label: `${lineLabel}颜色`, value: item.color || "" },
            { key: `item.${item.line_no}.packaging`, label: `${lineLabel}包装方式`, value: item.packaging_type || "" },
            { key: `item.${item.line_no}.packagingNote`, label: `${lineLabel}包装要求`, value: item.packaging_note || "" },
          ];
        });
        const issues = collectCjkIssues([
          { key: "buyer.companyName", label: "买方公司名称", value: buyerCompany },
          { key: "buyer.address", label: "买方地址", value: buyerAddress },
          { key: "exporter", label: "卖方名称", value: header?.exporter ?? "" },
          { key: "exporterAddress", label: "卖方地址", value: header?.exporter_address ?? "" },
          { key: "portLoading", label: "装运港", value: header?.port_loading ?? "" },
          { key: "portDestination", label: "目的港", value: header?.port_destination ?? "" },
          { key: "priceTerm", label: "价格条款", value: header?.price_term ?? "" },
          { key: "priceTermNote", label: "价格条款说明", value: header?.price_term_note ?? "" },
          { key: "paymentTerm", label: "付款条件", value: header?.payment_term ?? "" },
          ...termFields,
          ...itemFields,
        ]);
        if (issues.length > 0) {
          const labels = issues.slice(0, 6).map((issue) => issue.label).join("、");
          throw new Error(
            `以下对外字段含中文，请补充英文后再提交审批：${labels}${
              issues.length > 6 ? ` 等 ${issues.length} 项` : ""
            }`,
          );
        }
      }
      if (action === "approve" || action === "reject") {
        await requireContextPermission(client, context, "trade:contract_approve", {
          kind: "contract",
          id,
          departmentId: current.department_id,
          ownerUserId: current.sales_user_id,
        });
      }

      // 免审批提交也要求持有审批权限：历史数据 approval_required=false 时，非审批人提交仍应进入审批
      let canSelfApprove = false;
      if (action === "submit" && current.approval_required === false) {
        const check = await requireContextPermission(
          client,
          context,
          "trade:contract_approve",
          {
            kind: "contract",
            id,
            departmentId: current.department_id,
            ownerUserId: current.sales_user_id,
          },
        ).catch((error: unknown) => {
          if (error instanceof PermissionDeniedError) {
            return null;
          }
          throw error;
        });
        canSelfApprove = Boolean(check?.allowed);
      }

      const effectiveTo =
        action === "submit" && current.approval_required === false && canSelfApprove
          ? "approved"
          : transition.to;
      autoApproved = effectiveTo === "approved";

      const updated = await client.query(
        `update contracts
            set status = $1::text,
                submitted_at = case when $1::text in ('pending_approval', 'approved') then now() else submitted_at end,
                approved_at = case when $1::text = 'approved' then now() else approved_at end,
                approved_by = case when $1::text = 'approved' then $4 else approved_by end,
                rejected_reason = case
                  when $1::text = 'rejected' then $5
                  when $1::text in ('pending_approval', 'approved') then null
                  else rejected_reason
                end,
                updated_at = now()
          where id = $3 and tenant_id = $6 and status = $2`,
        [effectiveTo, current.status, id, context.userId, rejectReason || "审批驳回", context.tenantId],
      );
      if (!updated.rowCount) {
        throw new Error("合同状态已变化，请刷新后重试");
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: current.department_id,
        action: `trade.contract.${action}`,
        targetType: "contract",
        targetId: id,
        payload: { from: current.status, to: effectiveTo, reason: rejectReason || null },
      });

      // 审批结果通知：通过 / 驳回后通知合同提交人
      if (action === "approve" || action === "reject") {
        const meta = await client.query<{
          code: string;
          sales_user_id: string | null;
          created_by: string | null;
          account_name: string | null;
        }>(
          `select c.code, c.sales_user_id, c.created_by, a.name as account_name
             from contracts c
             left join crm_accounts a on a.id = c.account_id
            where c.id = $1 and c.tenant_id = $2`,
          [id, context.tenantId],
        );
        const row = meta.rows[0];
        if (row) {
          const approver = await client.query<{ name: string | null }>(
            "select name from users where id = $1",
            [context.userId],
          );
          const submitterUserId = row.sales_user_id ?? row.created_by;
          notice = {
            code: row.code,
            accountName: row.account_name?.trim() || null,
            approverName: approver.rows[0]?.name?.trim() || null,
            submitterEmail: await loadNotifyEmail(client, submitterUserId),
            submitterUserId,
          };
        }
      }
    });

    refresh();
    // 详情页也失效，保证已打开的编辑/详情页状态可及时同步
    revalidatePath(`/crm/contracts/${contractId}/edit`);
    const noticeData = notice as {
      code: string;
      accountName: string | null;
      approverName: string | null;
      submitterEmail: string | null;
      submitterUserId: string | null;
    } | null;
    if (noticeData) {
      await notifyApprovalDecision({
        docType: "合同",
        code: noticeData.code,
        accountName: noticeData.accountName,
        decision: action === "approve" ? "approved" : "rejected",
        approverName: noticeData.approverName,
        note: rejectReason || null,
        at: new Date().toISOString(),
        path: "/crm/contracts",
        submitterEmail: noticeData.submitterEmail,
        submitterUserId: noticeData.submitterUserId,
        tenantId: context.tenantId,
      });
    }
    const message =
      action === "submit"
        ? autoApproved
          ? "合同已提交并直接生效"
          : "合同已提交审批"
        : action === "approve"
          ? "合同审批通过"
          : action === "reject"
            ? "合同已审批退回"
            : action === "reopen"
              ? "合同已进入修改中"
              : action === "ship"
                ? "合同已进入出货"
                : action === "complete"
                  ? "合同已完成"
                  : action === "cancel"
                    ? "合同已作废"
                    : "合同已归档";
    return { ok: true, message };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

export interface ContractShipmentItemInput {
  contractItemId: string;
  qty: string;
  amount: string;
  carton20ftSingle: string;
  carton20ftDouble: string;
  carton20ftBulk: string;
  cartonNetWeight: string;
  cartonGrossWeight: string;
  remark: string;
}

export interface ContractShipmentInput {
  contractId: string;
  invoiceNo: string;
  shipDate: string;
  transportMode: string;
  portLoading: string;
  portDestination: string;
  blNo: string;
  documentsNote: string;
  remark: string;
  items: ContractShipmentItemInput[];
}

async function recomputeExecution(
  client: PoolClient,
  context: UserContext,
  contractId: string,
): Promise<string> {
  const totals = await client.query<{ remaining: string; total: string }>(
    `select coalesce(sum(remaining_qty), 0)::text as remaining,
            coalesce(sum(qty), 0)::text as total
       from contract_items
      where contract_id = $1 and tenant_id = $2`,
    [contractId, context.tenantId],
  );
  const remaining = Number(totals.rows[0]?.remaining ?? 0);
  const total = Number(totals.rows[0]?.total ?? 0);
  const executionStatus = total <= 0 ? "not_started" : remaining <= 0 ? "completed" : "partial";
  await client.query(
    `update contracts
        set execution_status = $1,
            status = case when status = 'approved' then 'shipping' else status end,
            updated_at = now()
      where id = $2 and tenant_id = $3`,
    [executionStatus, contractId, context.tenantId],
  );
  return executionStatus;
}

/** 登记出货：按合同明细扣减未出数量，并回写执行状态（未执行/部分出运/出运完成） */
export async function createContractShipment(input: ContractShipmentInput): Promise<ContractActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const contractId = text(input.contractId, 64);
    if (!UUID_PATTERN.test(contractId)) {
      throw new Error("合同标识格式不正确");
    }
    const shipDate = optionalDate(input.shipDate, "出货日期") ?? new Date().toISOString().slice(0, 10);
    const items = Array.isArray(input.items) ? input.items : [];
    if (items.length === 0) {
      throw new Error("请至少填写一条出货明细");
    }
    if (items.length > 200) {
      throw new Error("单次出货最多 200 条明细");
    }

    let executionStatus = "";
    await withUserContext(context, async (client) => {
      const contract = await client.query<{
        code: string;
        status: string;
        department_id: string;
        sales_user_id: string | null;
        currency: string;
      }>(
        `select code, status, department_id, sales_user_id, currency
           from contracts
          where id = $1 and tenant_id = $2`,
        [contractId, context.tenantId],
      );
      const row = contract.rows[0];
      if (!row) {
        throw new Error("合同不存在或你无权操作");
      }
      await requireContextPermission(client, context, "trade:contract_write", {
        kind: "contract",
        id: contractId,
        departmentId: row.department_id,
        ownerUserId: row.sales_user_id,
      });
      if (row.status !== "approved" && row.status !== "shipping" && row.status !== "signed") {
        throw new Error("只有已审批、已签署或出货中的合同可以登记出货");
      }

      const ids = items.map((item) => text(item.contractItemId, 64));
      if (ids.some((id) => !UUID_PATTERN.test(id))) {
        throw new Error("出货明细标识格式不正确");
      }
      if (new Set(ids).size !== ids.length) {
        throw new Error("同一合同明细不能重复登记出货");
      }
      const contractItems = await client.query<{
        id: string;
        unit_price: string;
        remaining_qty: string;
      }>(
        `select id, unit_price::text as unit_price, remaining_qty::text as remaining_qty
           from contract_items
          where contract_id = $1 and tenant_id = $2 and id = any($3::uuid[])
          for update`,
        [contractId, context.tenantId, ids],
      );
      const byId = new Map(contractItems.rows.map((item) => [item.id, item]));
      if (byId.size !== ids.length) {
        throw new Error("出货明细与合同不匹配，请刷新后重试");
      }

      const shipment = await client.query<{ id: string }>(
        `insert into contract_shipments
           (tenant_id, contract_id, invoice_no, ship_date, transport_mode, port_loading,
            port_destination, bl_no, documents_note, remark, created_by)
         values ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10, $11)
         returning id`,
        [
          context.tenantId,
          contractId,
          text(input.invoiceNo, 60) || null,
          shipDate,
          text(input.transportMode, 40) || null,
          text(input.portLoading, 120) || null,
          text(input.portDestination, 120) || null,
          text(input.blNo, 120) || null,
          text(input.documentsNote, 500) || null,
          text(input.remark, 500) || null,
          context.userId,
        ],
      );
      const shipmentId = shipment.rows[0]?.id;
      if (!shipmentId) {
        throw new Error("出货记录创建失败");
      }

      let shipmentAmount = 0;
      for (const item of items) {
        const contractItemId = text(item.contractItemId, 64);
        const target = byId.get(contractItemId);
        if (!target) {
          throw new Error("出货明细与合同不匹配，请刷新后重试");
        }
        const qty = requiredNumber(item.qty, "出货数量", 999999999);
        if (qty <= 0) {
          throw new Error("出货数量必须大于 0");
        }
        if (qty > Number(target.remaining_qty)) {
          throw new Error("出货数量不能超过未出数量");
        }
        const amount =
          optionalNumber(item.amount, "出货金额", 999999999999) ??
          Math.round(qty * Number(target.unit_price) * 100) / 100;
        shipmentAmount += amount;
        await client.query(
          `insert into contract_shipment_items
             (tenant_id, shipment_id, contract_item_id, qty, amount,
              carton_20ft_single, carton_20ft_double, carton_20ft_bulk,
              carton_net_weight, carton_gross_weight, remark)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            context.tenantId,
            shipmentId,
            contractItemId,
            qty,
            amount,
            optionalInteger(item.carton20ftSingle, "20'FT*1 箱数", 999999) ?? 0,
            optionalInteger(item.carton20ftDouble, "20'FT*2 箱数", 999999) ?? 0,
            optionalInteger(item.carton20ftBulk, "20'不打托箱数", 999999) ?? 0,
            optionalNumber(item.cartonNetWeight, "单箱净重", 999999),
            optionalNumber(item.cartonGrossWeight, "单箱毛重", 999999),
            text(item.remark, 500) || null,
          ],
        );
        // 条件更新兜底：行锁之外的并发写入也不会把未出数量扣成负数
        const shipped = await client.query(
          `update contract_items
              set shipped_qty = shipped_qty + $1,
                  remaining_qty = qty - (shipped_qty + $1)
            where id = $2 and contract_id = $3 and tenant_id = $4
              and remaining_qty >= $1`,
          [qty, contractItemId, contractId, context.tenantId],
        );
        if (!shipped.rowCount) {
          throw new Error("出货数量超过未出数量（可能已被其他出货占用），请刷新后重试");
        }
      }

      if (shipmentAmount > 0) {
        await client.query(
          `insert into receivables
             (tenant_id, contract_id, shipment_id, invoice_no, invoice_date, currency, amount, created_by)
           values ($1, $2, $3, $4, $5::date, $6, $7, $8)
           on conflict (shipment_id) do nothing`,
          [
            context.tenantId,
            contractId,
            shipmentId,
            text(input.invoiceNo, 60) || null,
            shipDate,
            row.currency,
            Math.round(shipmentAmount * 100) / 100,
            context.userId,
          ],
        );
      }

      executionStatus = await recomputeExecution(client, context, contractId);
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: row.department_id,
        action: "trade.contract.ship",
        targetType: "contract",
        targetId: contractId,
        payload: {
          code: row.code,
          shipmentId,
          invoiceNo: text(input.invoiceNo, 60) || null,
          shipDate,
          items: items.length,
          executionStatus,
        },
      });
    });

    refresh();
    return {
      ok: true,
      message:
        executionStatus === "completed"
          ? "出货已登记，合同执行状态为「出运完成」"
          : "出货已登记，合同执行状态为「部分出运」",
    };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 删除出货记录并重算已出/未出数量 */
export async function deleteContractShipment(shipmentId: string): Promise<ContractActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(shipmentId, 64);
    if (!UUID_PATTERN.test(id)) {
      throw new Error("出货记录标识格式不正确");
    }

    await withUserContext(context, async (client) => {
      const shipment = await client.query<{
        contract_id: string;
        code: string;
        department_id: string;
        sales_user_id: string | null;
      }>(
        `select s.contract_id, c.code, c.department_id, c.sales_user_id
           from contract_shipments s
           join contracts c on c.id = s.contract_id
          where s.id = $1 and s.tenant_id = $2`,
        [id, context.tenantId],
      );
      const row = shipment.rows[0];
      if (!row) {
        throw new Error("出货记录不存在或你无权删除");
      }
      await requireContextPermission(client, context, "trade:contract_write", {
        kind: "contract",
        id: row.contract_id,
        departmentId: row.department_id,
        ownerUserId: row.sales_user_id,
      });
      await client.query("delete from contract_shipments where id = $1 and tenant_id = $2", [
        id,
        context.tenantId,
      ]);
      await client.query(
        `update contract_items ci
            set shipped_qty = coalesce((
                  select sum(si.qty) from contract_shipment_items si
                   where si.contract_item_id = ci.id and si.tenant_id = $1
                ), 0),
                remaining_qty = greatest(ci.qty - coalesce((
                  select sum(si.qty) from contract_shipment_items si
                   where si.contract_item_id = ci.id and si.tenant_id = $1
                ), 0), 0)
          where ci.contract_id = $2 and ci.tenant_id = $1`,
        [context.tenantId, row.contract_id],
      );
      const executionStatus = await recomputeExecution(client, context, row.contract_id);
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: row.department_id,
        action: "trade.contract.shipment_deleted",
        targetType: "contract",
        targetId: row.contract_id,
        payload: { code: row.code, shipmentId: id, executionStatus },
      });
    });

    refresh();
    return { ok: true, message: "出货记录已删除，执行数量已重算" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 删除合同相关文件：先删库记录，提交后清理磁盘文件 */
export async function deleteContractDocument(documentId: string): Promise<ContractActionResult> {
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
        contract_id: string;
        department_id: string;
        sales_user_id: string | null;
        kind: string;
        status: string;
      }>(
        `select d.name, d.storage_key, d.contract_id, d.kind, c.department_id, c.sales_user_id, c.status
           from contract_documents d
           join contracts c on c.id = d.contract_id
          where d.id = $1 and d.tenant_id = $2`,
        [id, context.tenantId],
      );
      const row = document.rows[0];
      if (!row) {
        throw new Error("文档不存在或你无权删除");
      }
      if (row.kind === "signed" || row.status === "signed") {
        throw new Error("合同已签署，签署件与合同内容已锁定，不能删除");
      }
      await requireContextPermission(client, context, "trade:contract_write", {
        kind: "contract",
        id: row.contract_id,
        departmentId: row.department_id,
        ownerUserId: row.sales_user_id,
      });
      const removed = await client.query(
        "delete from contract_documents where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      if (!removed.rowCount) {
        throw new Error("文档不存在或你无权删除");
      }
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: row.department_id,
        action: "trade.contract.document_deleted",
        targetType: "contract",
        targetId: row.contract_id,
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

/** 删除合同：仅允许草稿、审批退回或修改中，含明细与附件级联删除 */
export async function deleteContract(contractId: string): Promise<ContractActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(contractId, 64);
    if (!UUID_PATTERN.test(id)) {
      throw new Error("合同标识格式不正确");
    }

    let code = "";
    await withUserContext(context, async (client) => {
      const current = await loadContractForWrite(client, context, id);
      await requireContextPermission(client, context, "trade:contract_write", {
        kind: "contract",
        id,
        departmentId: current.department_id,
        ownerUserId: current.sales_user_id,
      });
      if (!["draft", "rejected", "revising"].includes(current.status)) {
        throw new Error("只有草稿、审批退回或修改中的合同可以删除");
      }
      const row = await client.query<{ code: string }>(
        `delete from contracts where id = $1 and tenant_id = $2 returning code`,
        [id, context.tenantId],
      );
      code = row.rows[0]?.code ?? "";
      if (!row.rowCount) {
        throw new Error("合同不存在或已删除");
      }
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: current.department_id,
        action: "trade.contract.deleted",
        targetType: "contract",
        targetId: id,
        payload: { code, from: current.status },
      });
    });

    refresh();
    return { ok: true, message: `合同「${code}」已删除` };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

export interface ContractMilestoneInput {
  name: string;
  plannedDate: string;
  actualDate: string;
  status: string;
  remark: string;
}

export interface ContractPaymentPlanInput {
  name: string;
  dueDate: string;
  ratio: string;
  amount: string;
  status: string;
  remark: string;
}

/** 保存合同计划与收款计划：整表替换，写入前校验合同写权限 */
export async function saveContractPlans(
  contractId: string,
  milestones: ContractMilestoneInput[],
  plans: ContractPaymentPlanInput[],
): Promise<ContractActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(contractId, 64);
    if (!UUID_PATTERN.test(id)) {
      throw new Error("合同标识格式不正确");
    }
    if (milestones.length > 50 || plans.length > 50) {
      throw new Error("合同计划与收款计划各最多 50 行");
    }

    await withUserContext(context, async (client) => {
      const current = await loadContractForWrite(client, context, id);
      await requireContextPermission(client, context, "trade:contract_write", {
        kind: "contract",
        id,
        departmentId: current.department_id,
        ownerUserId: current.sales_user_id,
      });

      await client.query("delete from contract_milestones where contract_id = $1 and tenant_id = $2", [
        id,
        context.tenantId,
      ]);
      for (const [index, item] of milestones.entries()) {
        const name = text(item.name, 120);
        if (!name) {
          continue;
        }
        const status = ["pending", "done", "delayed"].includes(item.status) ? item.status : "pending";
        await client.query(
          `insert into contract_milestones
             (tenant_id, contract_id, seq, name, planned_date, actual_date, status, remark)
           values ($1, $2, $3, $4, $5::date, $6::date, $7, $8)`,
          [
            context.tenantId,
            id,
            index,
            name,
            optionalDate(item.plannedDate, "计划日期"),
            optionalDate(item.actualDate, "实际日期"),
            status,
            text(item.remark, 500) || null,
          ],
        );
      }

      await client.query("delete from contract_payment_plans where contract_id = $1 and tenant_id = $2", [
        id,
        context.tenantId,
      ]);
      for (const [index, item] of plans.entries()) {
        const name = text(item.name, 120);
        if (!name) {
          continue;
        }
        const status = ["planned", "invoiced", "received", "overdue"].includes(item.status)
          ? item.status
          : "planned";
        await client.query(
          `insert into contract_payment_plans
             (tenant_id, contract_id, seq, name, due_date, ratio, amount, currency, status, remark)
           select $1, $2, $3, $4, $5::date, $6,
                  coalesce($7, case when $6 is null then 0 else round(c.total_amount * $6 / 100, 2) end, 0),
                  c.currency, $8, $9
             from contracts c
            where c.id = $2 and c.tenant_id = $1`,
          [
            context.tenantId,
            id,
            index,
            name,
            optionalDate(item.dueDate, "收款日期"),
            optionalNumber(item.ratio, "收款比例", 100),
            optionalNumber(item.amount, "收款金额", 999999999999),
            status,
            text(item.remark, 500) || null,
          ],
        );
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: current.department_id,
        action: "trade.contract.plans_updated",
        targetType: "contract",
        targetId: id,
        payload: { milestones: milestones.length, paymentPlans: plans.length },
      });
    });

    refresh();
    return { ok: true, message: "合同计划与收款计划已保存" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

export interface ReceivablePaymentInput {
  amount: string;
  paidAt: string;
  method: string;
  note: string;
}

/** 登记回款并重算应收状态 */
export async function registerReceivablePayment(
  receivableId: string,
  input: ReceivablePaymentInput,
): Promise<ContractActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(receivableId, 64);
    if (!UUID_PATTERN.test(id)) {
      throw new Error("应收标识格式不正确");
    }
    const amount = requiredNumber(input.amount, "回款金额", 999999999999);
    if (amount <= 0) {
      throw new Error("回款金额必须大于 0");
    }
    const paidAt = optionalDate(input.paidAt, "回款日期") ?? new Date().toISOString().slice(0, 10);

    await withUserContext(context, async (client) => {
      const receivable = await client.query<{
        contract_id: string;
        department_id: string;
        sales_user_id: string | null;
        amount: string;
        received_amount: string;
        due_date: string | null;
      }>(
        `select r.contract_id, c.department_id, c.sales_user_id,
                r.amount::text as amount, r.received_amount::text as received_amount,
                r.due_date::text as due_date
           from receivables r
           join contracts c on c.id = r.contract_id
          where r.id = $1 and r.tenant_id = $2
          for update of r`,
        [id, context.tenantId],
      );
      const row = receivable.rows[0];
      if (!row) {
        throw new Error("应收记录不存在或你无权操作");
      }
      await requireContextPermission(client, context, "trade:receivable_write", {
        kind: "contract",
        id: row.contract_id,
        departmentId: row.department_id,
        ownerUserId: row.sales_user_id,
      });

      // 行锁内校验余额，避免并发登记导致超过应收金额
      const total = Number(row.amount ?? 0);
      const already = Number(row.received_amount ?? 0);
      if (total > 0 && already + amount > total + 0.005) {
        throw new Error(`回款金额超过应收余额，当前还可收 ${Math.max(0, total - already).toFixed(2)}`);
      }

      await client.query(
        `insert into receivable_payments
           (tenant_id, receivable_id, paid_at, amount, method, note, created_by)
         values ($1, $2, $3::date, $4, $5, $6, $7)`,
        [
          context.tenantId,
          id,
          paidAt,
          amount,
          text(input.method, 40) || null,
          text(input.note, 500) || null,
          context.userId,
        ],
      );

      const totals = await client.query<{ paid: string }>(
        `select coalesce(sum(amount), 0)::text as paid
           from receivable_payments
          where receivable_id = $1 and tenant_id = $2`,
        [id, context.tenantId],
      );
      const paid = Number(totals.rows[0]?.paid ?? 0);
      const baseStatus = paid >= total && total > 0 ? "paid" : paid > 0 ? "partial" : "open";
      // 未收齐且已过到期日直接落逾期，避免要等定时扫描才显示
      const overdue =
        baseStatus !== "paid" && Boolean(row.due_date) && row.due_date! < new Date().toISOString().slice(0, 10);
      const status = overdue ? "overdue" : baseStatus;
      await client.query(
        `update receivables
            set received_amount = $1, status = $2, updated_at = now()
          where id = $3 and tenant_id = $4`,
        [paid, status, id, context.tenantId],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: row.department_id,
        action: "trade.receivable.payment",
        targetType: "receivable",
        targetId: id,
        payload: { amount, paidAt, method: text(input.method, 40) || null, status },
      });
    });

    revalidatePath("/crm/contracts/receivables");
    return { ok: true, message: "回款已登记" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 复制合同为新草稿：仅复制表头与明细，不带出货与审批结果 */
export async function duplicateContract(contractId: string): Promise<ContractActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(contractId, 64);
    if (!UUID_PATTERN.test(id)) {
      throw new Error("合同标识格式不正确");
    }

    let newId = "";
    await withUserContext(context, async (client) => {
      const current = await loadContractForWrite(client, context, id);
      await requireContextPermission(client, context, "trade:contract_read", {
        kind: "contract",
        id,
        departmentId: current.department_id,
        ownerUserId: current.sales_user_id,
      });
      if (!context.activeDepartmentId) {
        throw new Error("当前账号没有有效任用，无法复制合同");
      }
      await requireContextPermission(client, context, "trade:contract_write", {
        kind: "contract",
        departmentId: context.activeDepartmentId,
        ownerUserId: context.userId,
      });
      const code = await client.query<{ code: string }>(
        "select app.next_trade_code($1, 'contract') as code",
        [context.tenantId],
      );
      const inserted = await client.query<{ id: string }>(
        `insert into contracts (
           tenant_id, department_id, code, contract_date, latest_ship_date, sales_user_id,
           account_id, contact_id, customer_grade, account_address, exporter,
           exporter_address, exporter_phone, transport_mode, customs_code,
           port_loading, port_destination, total_amount, currency, fx_rate, amount_cny,
           price_term, price_term_note, payment_term, bank_account, bank_name,
           shipping_deadline, documents_note, inspection_note, special_note, remark,
           expected_ratio, exporter_signature, importer_signature, display_info, terms,
           other_info, approval_required,
           status, revision_no, created_by
         )
         select tenant_id, $2, $3, current_date, latest_ship_date, $4,
                account_id, contact_id, customer_grade, account_address, exporter,
                exporter_address, exporter_phone, transport_mode, customs_code,
                port_loading, port_destination, total_amount, currency, fx_rate, amount_cny,
                price_term, price_term_note, payment_term, bank_account, bank_name,
                shipping_deadline, documents_note, inspection_note, special_note, remark,
                expected_ratio, exporter_signature, importer_signature, display_info, terms,
                other_info, approval_required,
                'draft', 1, $4
           from contracts
          where id = $1 and tenant_id = $5
         returning id`,
        [id, context.activeDepartmentId, code.rows[0]?.code ?? "", context.userId, context.tenantId],
      );
      newId = inserted.rows[0]?.id ?? "";
      if (!newId) {
        throw new Error("合同复制失败");
      }
      await client.query(
        `insert into contract_items (
           tenant_id, contract_id, source_quote_item_id, product_id, line_no, product_code,
           customer_sku, hs_code, name_cn, name_en, spec_cn, model, material, brand,
           lead_time, moq, carton_spec, unit, unit_price, currency, qty, amount,
           shipped_qty, remaining_qty, pack_qty, pack_unit, carton_qty, carton_unit,
           gross_weight, net_weight, length, width, height, volume, image_key, remark
         )
         select tenant_id, $1, source_quote_item_id, product_id, line_no, product_code,
                customer_sku, hs_code, name_cn, name_en, spec_cn, model, material, brand,
                lead_time, moq, carton_spec, unit, unit_price, currency, qty, amount,
                0, qty, pack_qty, pack_unit, carton_qty, carton_unit, gross_weight,
                net_weight, length, width, height, volume, image_key, remark
           from contract_items
          where contract_id = $2 and tenant_id = $3`,
        [newId, id, context.tenantId],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "trade.contract.duplicated",
        targetType: "contract",
        targetId: newId,
        payload: { from: id },
      });
    });

    refresh();
    return { ok: true, contractId: newId, message: "已复制为新合同（草稿）" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}
