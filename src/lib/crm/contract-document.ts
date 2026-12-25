/**
 * 合同对外文档（PDF / XLSX）的取数与渲染。
 *
 * - 仅服务端使用；取数在调用方传入的用户上下文事务内串行 await；
 * - 权限统一走 trade:contract_read；
 * - 对外只输出合同本身与抬头快照，不输出内部锁汇、利润率等敏感字段。
 */

import { readFile } from "node:fs/promises";
import path from "node:path";

import fontkit from "@pdf-lib/fontkit";
import ExcelJS from "exceljs";
import {
  PDFDocument,
  rgb,
  type PDFFont,
  type PDFImage,
  type PDFPage,
  type RGB,
} from "pdf-lib";

import {
  getCompanyLetterhead,
  getDefaultCompanyLetterhead,
  type CompanyLetterhead,
} from "@/lib/crm/letterheads";
import {
  amountInWords,
} from "@/lib/crm/number-to-words";
import {
  englishCountryName,
  englishShippingMode,
  formatContractDate,
  formatInputNumber,
  formatMoneyValue,
  moneyText as formatMoneyText,
  paymentDetailLines,
  specWithUnit,
} from "@/lib/crm/outward-format";
import { websiteDisplay } from "@/lib/crm/website";
import { withUserContext, type UserContext } from "@/lib/db/user-context";
import { requireContextPermission } from "@/lib/permissions/server";
import { getObject } from "@/lib/storage/local";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ContractDocumentLetterhead {
  companyName: string;
  address: string;
  addressEn: string;
  website: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  logoKey: string | null;
  logoMime: string | null;
  /** 后台配置的公司公章：仅审批通过的合同对外加盖 */
  sealKey: string | null;
  sealMime: string | null;
}

/** 审批通过（含其后执行状态）的合同才加盖公章；草稿/待审批/退回不显示 */
export function contractSealVisible(status: string): boolean {
  return ["approved", "approved_group", "signed", "shipping", "completed"].includes(status);
}

export interface ContractDocumentCustomer {
  companyName: string;
  address: string;
  country: string;
  contactName: string;
  email: string;
  phone: string;
}

export interface ContractDocumentItem {
  lineNo: number;
  productCode: string;
  customerSku: string;
  hsCode: string;
  nameCn: string;
  nameEn: string;
  specCn: string;
  model: string;
  material: string;
  unit: string;
  color: string;
  packagingType: string;
  packagingNote: string;
  qty: string;
  unitPrice: string;
  amount: string;
  remark: string;
}

export interface ContractDocumentData {
  id: string;
  code: string;
  status: string;
  revisionNo: number;
  contractDate: string;
  latestShipDate: string;
  currency: string;
  totalAmount: string;
  quoteCode: string;
  salesName: string;
  accountId: string;
  contactId: string;
  exporter: string;
  exporterAddress: string;
  exporterPhone: string;
  transportMode: string;
  portLoading: string;
  portDestination: string;
  priceTerm: string;
  priceTermNote: string;
  paymentTerm: string;
  paymentMethod: string;
  paymentSnapshot: Record<string, string> | null;
  subtotalAmount: string;
  discountAmount: string;
  freightAmount: string;
  otherChargesAmount: string;
  terms: Record<string, string>;
  bankName: string;
  bankAccount: string;
  shippingDeadline: string;
  documentsNote: string;
  inspectionNote: string;
  specialNote: string;
  remark: string;
  letterhead: ContractDocumentLetterhead | null;
  customer: ContractDocumentCustomer;
  items: ContractDocumentItem[];
}

function mapLetterheadSnapshot(raw: unknown): ContractDocumentLetterhead | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const source = raw as Record<string, unknown>;
  const text = (key: string) => (typeof source[key] === "string" ? (source[key] as string) : "");
  if (!text("companyName") && !text("letterheadId")) {
    return null;
  }
  return {
    companyName: text("companyName"),
    address: text("address"),
    addressEn: text("addressEn"),
    website: text("website"),
    contactName: text("contactName"),
    contactEmail: text("contactEmail"),
    contactPhone: text("contactPhone"),
    logoKey: typeof source.logoKey === "string" && source.logoKey ? source.logoKey : null,
    logoMime: typeof source.logoMime === "string" && source.logoMime ? source.logoMime : null,
    sealKey: typeof source.sealKey === "string" && source.sealKey ? source.sealKey : null,
    sealMime: typeof source.sealMime === "string" && source.sealMime ? source.sealMime : null,
  };
}

function toLetterheadFallback(record: CompanyLetterhead): ContractDocumentLetterhead {
  return {
    companyName: record.companyName,
    address: record.address,
    addressEn: record.addressEn,
    website: record.website,
    // 对外联系方式不随抬头固定；历史合同无联系方式时留空
    contactName: "",
    contactEmail: "",
    contactPhone: "",
    logoKey: record.logoKey,
    logoMime: record.logoMime,
    sealKey: record.sealKey,
    sealMime: record.sealMime,
  };
}

/** 读取合同对外文档数据；不存在或无权限返回 null */
export async function loadContractDocumentData(
  context: UserContext,
  contractId: string,
): Promise<ContractDocumentData | null> {
  if (!UUID_PATTERN.test(contractId)) {
    return null;
  }

  return await withUserContext(context, async (client) => {
    const header = await client.query<{
      id: string;
      code: string;
      status: string;
      revision_no: number;
      contract_date: string;
      latest_ship_date: string | null;
      currency: string;
      total_amount: string;
      quote_code: string | null;
      sales_name: string | null;
      account_id: string;
      contact_id: string | null;
      department_id: string;
      sales_user_id: string | null;
      account_name: string | null;
      account_company: string | null;
      account_company_en: string | null;
      account_address: string | null;
      account_address_en: string | null;
      account_country: string | null;
      contact_name: string | null;
      contact_email: string | null;
      contact_phone: string | null;
      exporter: string | null;
      exporter_address: string | null;
      exporter_phone: string | null;
      transport_mode: string | null;
      port_loading: string | null;
      port_destination: string | null;
      price_term: string | null;
      price_term_note: string | null;
      payment_term: string | null;
      payment_method: string | null;
      payment_snapshot: unknown;
      subtotal_amount: string;
      discount_amount: string;
      freight_amount: string;
      other_charges_amount: string;
      terms: unknown;
      buyer_snapshot: unknown;
      bank_name: string | null;
      bank_account: string | null;
      shipping_deadline: string | null;
      documents_note: string | null;
      inspection_note: string | null;
      special_note: string | null;
      remark: string | null;
      letterhead_snapshot: unknown;
    }>(
      `select c.id, c.code, c.status, c.revision_no,
              c.contract_date::text as contract_date,
              c.latest_ship_date::text as latest_ship_date,
              c.currency, c.total_amount::text as total_amount, c.quote_code,
              su.name as sales_name, c.account_id, c.contact_id,
              c.department_id, c.sales_user_id,
              a.name as account_name, a.company_name as account_company,
              a.company_name_en as account_company_en,
              c.account_address, a.address as account_address_en,
              a.country as account_country,
              ct.name as contact_name, ct.email as contact_email, ct.phone as contact_phone,
              c.exporter, c.exporter_address, c.exporter_phone, c.transport_mode,
              c.port_loading, c.port_destination, c.price_term, c.price_term_note,
              c.payment_term, c.payment_method, c.payment_snapshot,
              c.subtotal_amount::text as subtotal_amount,
              c.discount_amount::text as discount_amount,
              c.freight_amount::text as freight_amount,
              c.other_charges_amount::text as other_charges_amount,
              c.terms, c.buyer_snapshot,
              c.bank_name, c.bank_account, c.shipping_deadline,
              c.documents_note, c.inspection_note, c.special_note, c.remark,
              c.letterhead_snapshot
         from contracts c
         left join crm_accounts a on a.id = c.account_id
         left join crm_contacts ct on ct.id = c.contact_id
         left join users su on su.id = c.sales_user_id
        where c.id = $1 and c.tenant_id = $2`,
      [contractId, context.tenantId],
    );
    const row = header.rows[0];
    if (!row) {
      return null;
    }
    await requireContextPermission(client, context, "trade:contract_read", {
      kind: "contract",
      id: contractId,
      departmentId: row.department_id,
      ownerUserId: row.sales_user_id,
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
      unit: string | null;
      color: string | null;
      packaging_type: string | null;
      packaging_note: string | null;
      qty: string;
      unit_price: string;
      amount: string;
      remark: string | null;
    }>(
      `select line_no, product_code, customer_sku, hs_code, name_cn, name_en, spec_cn, model,
              material, unit, color, packaging_type, packaging_note,
              qty::text as qty, unit_price::text as unit_price,
              amount::text as amount, remark
         from contract_items
        where contract_id = $1 and tenant_id = $2
        order by line_no`,
      [contractId, context.tenantId],
    );

    const snapshot = mapLetterheadSnapshot(row.letterhead_snapshot);
    const fallback = snapshot ? null : await getDefaultCompanyLetterhead(client, context.tenantId);
    let letterhead: ContractDocumentLetterhead | null = snapshot ?? (fallback ? toLetterheadFallback(fallback) : null);
    // 公章始终取抬头库当前配置（后台更换公章后，已保存的合同也自动生效）
    if (letterhead) {
      const rawSnapshot =
        row.letterhead_snapshot && typeof row.letterhead_snapshot === "object"
          ? (row.letterhead_snapshot as Record<string, unknown>)
          : null;
      const snapshotLetterheadId =
        typeof rawSnapshot?.letterheadId === "string" ? rawSnapshot.letterheadId : "";
      const currentLetterhead = snapshotLetterheadId
        ? await getCompanyLetterhead(client, context.tenantId, snapshotLetterheadId)
        : await getDefaultCompanyLetterhead(client, context.tenantId);
      if (currentLetterhead) {
        letterhead = {
          ...letterhead,
          sealKey: currentLetterhead.sealKey,
          sealMime: currentLetterhead.sealMime,
        };
      }
    }
    const buyerSnapshot =
      row.buyer_snapshot && typeof row.buyer_snapshot === "object"
        ? (row.buyer_snapshot as Record<string, unknown>)
        : {};
    const buyerText = (key: string) =>
      typeof buyerSnapshot[key] === "string" ? String(buyerSnapshot[key]) : "";
    const paymentSnapshot =
      row.payment_snapshot && typeof row.payment_snapshot === "object"
        ? Object.fromEntries(
            Object.entries(row.payment_snapshot as Record<string, unknown>).map(([key, value]) => [
              key,
              typeof value === "string" ? value : "",
            ]),
          )
        : null;
    const terms =
      row.terms && typeof row.terms === "object" && !Array.isArray(row.terms)
        ? Object.fromEntries(
            Object.entries(row.terms as Record<string, unknown>).map(([key, value]) => [
              key,
              typeof value === "string" ? value : "",
            ]),
          )
        : {};

    return {
      id: row.id,
      code: row.code,
      status: row.status,
      revisionNo: row.revision_no,
      contractDate: row.contract_date,
      latestShipDate: row.latest_ship_date ?? "",
      currency: row.currency,
      totalAmount: row.total_amount,
      quoteCode: row.quote_code ?? "",
      salesName: row.sales_name ?? "",
      accountId: row.account_id,
      contactId: row.contact_id ?? "",
      exporter: row.exporter ?? "",
      exporterAddress: row.exporter_address ?? "",
      exporterPhone: row.exporter_phone ?? "",
      transportMode: englishShippingMode(row.transport_mode ?? ""),
      portLoading: row.port_loading ?? "",
      portDestination: row.port_destination ?? "",
      priceTerm: row.price_term ?? "",
      priceTermNote: row.price_term_note ?? "",
      paymentTerm: row.payment_term ?? "",
      paymentMethod: row.payment_method ?? "",
      paymentSnapshot,
      subtotalAmount: row.subtotal_amount,
      discountAmount: row.discount_amount,
      freightAmount: row.freight_amount,
      otherChargesAmount: row.other_charges_amount,
      terms,
      bankName: row.bank_name ?? "",
      bankAccount: row.bank_account ?? "",
      shippingDeadline: row.shipping_deadline ?? "",
      documentsNote: row.documents_note ?? "",
      inspectionNote: row.inspection_note ?? "",
      specialNote: row.special_note ?? "",
      remark: row.remark ?? "",
      letterhead,
      customer: {
        companyName:
          buyerText("companyName") ||
          row.account_company_en ||
          row.account_company ||
          row.account_name ||
          "",
        address: buyerText("address") || row.account_address_en || row.account_address || "",
        country: englishCountryName(buyerText("country") || row.account_country || ""),
        contactName: row.contact_name ?? "",
        email: row.contact_email ?? "",
        phone: row.contact_phone ?? "",
      },
      items: items.rows.map((item) => ({
        lineNo: item.line_no,
        productCode: item.product_code ?? "",
        customerSku: item.customer_sku ?? "",
        hsCode: item.hs_code ?? "",
        nameCn: item.name_cn ?? "",
        nameEn: item.name_en ?? "",
        specCn: item.spec_cn ?? "",
        model: item.model ?? "",
        material: item.material ?? "",
        unit: item.unit ?? "",
        color: item.color ?? "",
        packagingType: item.packaging_type ?? "",
        packagingNote: item.packaging_note ?? "",
        qty: item.qty,
        unitPrice: item.unit_price,
        amount: item.amount,
        remark: item.remark ?? "",
      })),
    } satisfies ContractDocumentData;
  });
}

/**
 * 对外收款信息：优先使用固定收款账户快照；
 * 历史合同没有快照时回退到手工填写的开户行 / 账号，避免 PDF 缺信息。
 */
export function contractPaymentLines(data: ContractDocumentData): Array<{ label: string; value: string }> {
  const lines = paymentDetailLines(data.paymentSnapshot);
  if (lines.length > 0) {
    return lines;
  }
  return [
    ...(data.bankName ? [{ label: "Bank Name", value: data.bankName }] : []),
    ...(data.bankAccount ? [{ label: "Account No.", value: data.bankAccount }] : []),
  ];
}

export function contractPdfFilename(data: ContractDocumentData): string {
  const safe = data.code.replace(/[\\/:*?"<>|]/g, "_").slice(0, 80) || "contract";
  return `Contract-${safe}.pdf`;
}

export function contractXlsxFilename(data: ContractDocumentData): string {
  const safe = data.code.replace(/[\\/:*?"<>|]/g, "_").slice(0, 80) || "contract";
  return `Contract-${safe}.xlsx`;
}

export function contractDownloadDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/* ---------------------------------- PDF ---------------------------------- */

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 40;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
const CONTENT_BOTTOM = MARGIN + 16;

const COLOR_DARK = rgb(0.11, 0.11, 0.13);
const COLOR_TEXT = rgb(0.25, 0.25, 0.28);
const COLOR_MUTED = rgb(0.45, 0.45, 0.48);
const COLOR_LINE = rgb(0.8, 0.8, 0.83);

let contractFontBytes: Uint8Array | null = null;

async function loadContractFontBytes(): Promise<Uint8Array> {
  if (!contractFontBytes) {
    // 与报价单共用 HarmonyOS Sans SC（TrueType），subset 后中文不会丢字形。
    const fontPath = path.join(process.cwd(), "assets", "fonts", "HarmonyOS_Sans_SC_Regular.ttf");
    contractFontBytes = new Uint8Array(await readFile(fontPath));
  }
  return contractFontBytes;
}

type Align = "left" | "right" | "center";

function wrapText(text: string, size: number, maxWidth: number, font: PDFFont): string[] {
  const paragraphs = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    if (!paragraph) {
      lines.push("");
      continue;
    }
    let current = "";
    for (const char of Array.from(paragraph)) {
      const candidate = current + char;
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth || !current) {
        current = candidate;
        continue;
      }
      const lastSpace = current.lastIndexOf(" ");
      if (lastSpace > 0) {
        lines.push(current.slice(0, lastSpace).trimEnd());
        current = `${current.slice(lastSpace + 1)}${char}`;
      } else {
        lines.push(current);
        current = char;
      }
    }
    lines.push(current.trimEnd());
  }
  return lines.length > 0 ? lines : [""];
}

interface TableColumn {
  label: string;
  width: number;
  align: Align;
}

const TABLE_COLUMNS: TableColumn[] = [
  { label: "#", width: 20, align: "center" },
  { label: "Product Code", width: 62, align: "left" },
  { label: "Description", width: 180, align: "left" },
  { label: "Customer SKU", width: 55, align: "left" },
  { label: "Qty", width: 40, align: "right" },
  { label: "Unit", width: 28, align: "center" },
  { label: "Unit Price", width: 60, align: "right" },
  { label: "Amount", width: 70, align: "right" },
];

function columnLeft(index: number): number {
  let x = MARGIN;
  for (let i = 0; i < index; i += 1) {
    x += TABLE_COLUMNS[i].width;
  }
  return x;
}

function formatMoney(value: string): string {
  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? parsed.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : "0.00";
}

async function renderContractPdfLegacy(data: ContractDocumentData): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(await loadContractFontBytes(), { subset: true });
  doc.setTitle(`Sales Contract ${data.code}`);
  doc.setAuthor(data.letterhead?.companyName || data.exporter || "");
  doc.setSubject("Sales Contract");

  const pages: PDFPage[] = [];
  let page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  pages.push(page);
  let y = PAGE_HEIGHT - MARGIN;

  function newPage(): void {
    page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    pages.push(page);
    y = PAGE_HEIGHT - MARGIN;
  }

  function drawText(
    target: PDFPage,
    value: string,
    x: number,
    baseline: number,
    size: number,
    color: RGB,
    align: Align = "left",
    width = 0,
  ): void {
    const content = value ?? "";
    if (!content) {
      return;
    }
    const textWidth = font.widthOfTextAtSize(content, size);
    let drawX = x;
    if (align === "right") {
      drawX = x + width - textWidth;
    } else if (align === "center") {
      drawX = x + (width - textWidth) / 2;
    }
    target.drawText(content, { x: drawX, y: baseline, size, font, color });
  }

  function drawWrapped(
    value: string,
    x: number,
    width: number,
    size: number,
    color: RGB,
    startY: number,
  ): number {
    let cursor = startY;
    for (const line of wrapText(value, size, width, font)) {
      cursor -= size;
      ensureSpace(size + 2);
      drawText(page, line, x, cursor, size, color);
      cursor -= size * 0.3;
    }
    return cursor;
  }

  function ensureSpace(height: number): void {
    if (y - height < CONTENT_BOTTOM) {
      newPage();
    }
  }

  // 页眉：LOGO + 公司信息 + 右侧标题
  const letterhead = data.letterhead;
  let logo: PDFImage | null = null;
  if (letterhead?.logoKey) {
    try {
      const object = await getObject(letterhead.logoKey);
      const mime = (letterhead.logoMime || object.contentType || "").toLowerCase();
      if (mime.includes("png")) {
        logo = await doc.embedPng(object.body);
      } else if (mime.includes("jpeg") || mime.includes("jpg")) {
        logo = await doc.embedJpg(object.body);
      }
    } catch {
      logo = null;
    }
  }

  const headerTop = y;
  let textX = MARGIN;
  if (logo) {
    const scale = Math.min(120 / logo.width, 42 / logo.height);
    const logoWidth = logo.width * scale;
    const logoHeight = logo.height * scale;
    page.drawImage(logo, { x: MARGIN, y: headerTop - logoHeight, width: logoWidth, height: logoHeight });
    textX = MARGIN + logoWidth + 12;
  }
  const leftWidth = Math.max(150, 290 - (textX - MARGIN));
  let textY = headerTop - 11;
  if (letterhead?.companyName) {
    drawText(page, letterhead.companyName, textX, textY, 11.5, COLOR_DARK);
    textY -= 14;
  }
  if (letterhead?.address) {
    textY = drawWrapped(letterhead.address, textX, leftWidth, 7.5, COLOR_TEXT, textY);
  }
  const website = letterhead ? websiteDisplay(letterhead.website) : "";
  if (website) {
    textY = drawWrapped(website, textX, leftWidth, 7.5, COLOR_TEXT, textY);
  }
  const contactLine = [
    letterhead?.contactName ? `Contact: ${letterhead.contactName}` : "",
    letterhead?.contactPhone ? `Tel: ${letterhead.contactPhone}` : "",
    letterhead?.contactEmail ? `Email: ${letterhead.contactEmail}` : "",
  ]
    .filter(Boolean)
    .join("   ");
  if (contactLine) {
    textY = drawWrapped(contactLine, textX, leftWidth, 7.5, COLOR_TEXT, textY);
  }

  drawText(page, "SALES CONTRACT", PAGE_WIDTH - MARGIN, headerTop - 16, 18, COLOR_DARK, "right", 220);
  drawText(page, data.code, PAGE_WIDTH - MARGIN, headerTop - 30, 8.5, COLOR_MUTED, "right", 220);

  y = Math.min(textY, headerTop - 34) - 8;
  page.drawLine({
    start: { x: MARGIN, y },
    end: { x: MARGIN + CONTENT_WIDTH, y },
    thickness: 1,
    color: COLOR_DARK,
  });
  y -= 14;

  // 买卖双方
  const infoTop = y;
  const sellerLines = [
    { text: "SELLER", size: 7, color: COLOR_MUTED },
    { text: data.exporter || letterhead?.companyName || "—", size: 9.5, color: COLOR_DARK },
    ...(data.exporterAddress ? [{ text: data.exporterAddress, size: 7.5, color: COLOR_TEXT }] : []),
    ...(data.exporterPhone ? [{ text: `Tel: ${data.exporterPhone}`, size: 7.5, color: COLOR_TEXT }] : []),
  ];
  let sellerY = infoTop;
  for (const line of sellerLines) {
    for (const part of wrapText(line.text, line.size, 250, font)) {
      sellerY -= line.size;
      drawText(page, part, MARGIN, sellerY, line.size, line.color);
      sellerY -= line.size * 0.3;
    }
  }

  const buyerX = PAGE_WIDTH - MARGIN - 250;
  const buyerLines = [
    { text: "BUYER", size: 7, color: COLOR_MUTED },
    { text: data.customer.companyName || "—", size: 9.5, color: COLOR_DARK },
    ...(data.customer.address ? [{ text: data.customer.address, size: 7.5, color: COLOR_TEXT }] : []),
    ...(data.customer.contactName ? [{ text: `Attn: ${data.customer.contactName}`, size: 7.5, color: COLOR_TEXT }] : []),
    ...(data.customer.email ? [{ text: `Email: ${data.customer.email}`, size: 7.5, color: COLOR_TEXT }] : []),
    ...(data.customer.phone ? [{ text: `Tel: ${data.customer.phone}`, size: 7.5, color: COLOR_TEXT }] : []),
  ];
  let buyerY = infoTop;
  for (const line of buyerLines) {
    for (const part of wrapText(line.text, line.size, 250, font)) {
      buyerY -= line.size;
      drawText(page, part, buyerX, buyerY, line.size, line.color);
      buyerY -= line.size * 0.3;
    }
  }

  y = Math.min(sellerY, buyerY) - 10;
  page.drawLine({
    start: { x: MARGIN, y },
    end: { x: MARGIN + CONTENT_WIDTH, y },
    thickness: 0.6,
    color: COLOR_LINE,
  });
  y -= 10;

  // 合同基础信息（两列）
  const metaRows: Array<[string, string]> = [
    ["Contract Date", data.contractDate || "—"],
    ["Latest Shipment", data.latestShipDate || "—"],
    ["Currency", data.currency],
    ["Price Term", [data.priceTerm, data.priceTermNote].filter(Boolean).join(" · ") || "—"],
    ["Payment Term", data.paymentTerm || "—"],
    ["Transport", data.transportMode || "—"],
    ["Loading Port", data.portLoading || "—"],
    ["Destination", data.portDestination || "—"],
  ];
  const metaColumnWidth = CONTENT_WIDTH / 2;
  for (let index = 0; index < metaRows.length; index += 2) {
    ensureSpace(14);
    y -= 7;
    for (let col = 0; col < 2; col += 1) {
      const row = metaRows[index + col];
      if (!row) {
        continue;
      }
      const x = MARGIN + col * metaColumnWidth;
      drawText(page, row[0], x, y, 7.5, COLOR_MUTED, "left", 90);
      drawText(page, row[1], x + 90, y, 7.5, COLOR_DARK, "left", metaColumnWidth - 94);
    }
    y -= 4;
  }
  y -= 6;

  // 明细表
  function drawTableHeader(): void {
    const headerHeight = 17;
    page.drawRectangle({
      x: MARGIN,
      y: y - headerHeight,
      width: CONTENT_WIDTH,
      height: headerHeight,
      color: rgb(0.955, 0.955, 0.965),
    });
    TABLE_COLUMNS.forEach((column, index) => {
      drawText(
        page,
        column.label,
        columnLeft(index) + 3,
        y - headerHeight + 5.5,
        7,
        COLOR_DARK,
        column.align,
        column.width - 6,
      );
    });
    y -= headerHeight;
  }

  function rowHeight(item: ContractDocumentItem): number {
    const description = [item.nameEn || item.productCode, item.specCn, item.model, item.material]
      .filter(Boolean)
      .join(" · ");
    const lines = wrapText(description || "—", 7.2, TABLE_COLUMNS[2].width - 6, font).length;
    return Math.max(14, lines * 8.6 + 7);
  }

  ensureSpace(40);
  drawTableHeader();

  for (const item of data.items) {
    const height = rowHeight(item);
    if (y - height < CONTENT_BOTTOM) {
      newPage();
      drawTableHeader();
    }
    const top = y;
    const description = [item.nameEn || item.productCode, item.specCn, item.model, item.material]
      .filter(Boolean)
      .join(" · ");
    const values = [
      String(item.lineNo),
      item.productCode || "—",
      description || "—",
      item.customerSku || "—",
      item.qty,
      item.unit || "—",
      formatMoney(item.unitPrice),
      formatMoney(item.amount),
    ];
    values.forEach((value, index) => {
      const column = TABLE_COLUMNS[index];
      const lines = wrapText(value, 7.2, column.width - 6, font);
      lines.forEach((line, lineIndex) => {
        drawText(
          page,
          line,
          columnLeft(index) + 3,
          top - 10 - lineIndex * 8.6,
          7.2,
          index === 0 ? COLOR_MUTED : COLOR_TEXT,
          column.align,
          column.width - 6,
        );
      });
    });
    y = top - height;
    page.drawLine({
      start: { x: MARGIN, y },
      end: { x: MARGIN + CONTENT_WIDTH, y },
      thickness: 0.5,
      color: COLOR_LINE,
    });
  }

  ensureSpace(26);
  y -= 6;
  const totalLabelWidth = CONTENT_WIDTH - 140;
  drawText(page, "TOTAL", MARGIN, y - 10, 8.5, COLOR_DARK, "right", totalLabelWidth);
  drawText(
    page,
    `${data.currency} ${formatMoney(data.totalAmount)}`,
    MARGIN,
    y - 10,
    9,
    COLOR_DARK,
    "right",
    CONTENT_WIDTH,
  );
  y -= 24;

  // 条款与备注
  const sections: Array<[string, string]> = [
    ["Documents", data.documentsNote],
    ["Inspection", data.inspectionNote],
    ["Special Terms", data.specialNote],
    ["Remark", data.remark],
  ];
  for (const [label, value] of sections) {
    if (!value.trim()) {
      continue;
    }
    ensureSpace(28);
    drawText(page, label.toUpperCase(), MARGIN, y - 9, 7.5, COLOR_MUTED);
    y -= 14;
    y = drawWrapped(value, MARGIN, CONTENT_WIDTH, 8, COLOR_TEXT, y) - 6;
  }

  // 银行信息与签署
  ensureSpace(80);
  if (data.bankName || data.bankAccount) {
    drawText(page, "BANK INFORMATION", MARGIN, y - 9, 7.5, COLOR_MUTED);
    y -= 14;
    if (data.bankName) {
      drawText(page, data.bankName, MARGIN, y, 8, COLOR_TEXT);
      y -= 11;
    }
    if (data.bankAccount) {
      drawText(page, `Account: ${data.bankAccount}`, MARGIN, y, 8, COLOR_TEXT);
      y -= 11;
    }
    y -= 8;
  }

  ensureSpace(70);
  const signatureTop = y - 20;
  const half = CONTENT_WIDTH / 2 - 20;
  drawText(page, "THE SELLER", MARGIN, signatureTop, 7.5, COLOR_MUTED);
  drawText(page, "THE BUYER", MARGIN + half + 40, signatureTop, 7.5, COLOR_MUTED);
  for (const x of [MARGIN, MARGIN + half + 40]) {
    page.drawLine({
      start: { x, y: signatureTop - 44 },
      end: { x: x + half, y: signatureTop - 44 },
      thickness: 0.6,
      color: COLOR_LINE,
    });
  }
  y = signatureTop - 58;

  // 页码
  const totalPages = pages.length;
  pages.forEach((target, index) => {
    drawText(
      target,
      `${data.code} · Page ${index + 1} / ${totalPages}`,
      MARGIN,
      MARGIN - 10,
      7,
      COLOR_MUTED,
      "right",
      CONTENT_WIDTH,
    );
  });

  return await doc.save();
}

/* --------------------------------- XLSX ---------------------------------- */

async function renderContractXlsxLegacy(data: ContractDocumentData): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = data.letterhead?.companyName || data.exporter || "JXF-AI";
  workbook.created = new Date();

  const sheet = workbook.addWorksheet("Contract", {
    pageSetup: { paperSize: 9, orientation: "portrait", fitToPage: true },
  });
  sheet.columns = [
    { width: 6 },
    { width: 18 },
    { width: 44 },
    { width: 16 },
    { width: 10 },
    { width: 8 },
    { width: 14 },
    { width: 16 },
  ];

  const titleFont = { name: "Arial", size: 16, bold: true };
  const labelFont = { name: "Arial", size: 9, color: { argb: "FF6B7280" } };
  const bodyFont = { name: "Arial", size: 10 };

  sheet.mergeCells("A1:H1");
  sheet.getCell("A1").value = data.letterhead?.companyName || data.exporter || "";
  sheet.getCell("A1").font = titleFont;
  sheet.getCell("A1").alignment = { horizontal: "left" };

  if (data.letterhead?.address) {
    sheet.mergeCells("A2:H2");
    sheet.getCell("A2").value = data.letterhead.address;
    sheet.getCell("A2").font = bodyFont;
  }
  const website = data.letterhead ? websiteDisplay(data.letterhead.website) : "";
  if (website) {
    sheet.mergeCells("A3:H3");
    sheet.getCell("A3").value = website;
    sheet.getCell("A3").font = bodyFont;
  }
  const contactLine = [
    data.letterhead?.contactName ? `Contact: ${data.letterhead.contactName}` : "",
    data.letterhead?.contactPhone ? `Tel: ${data.letterhead.contactPhone}` : "",
    data.letterhead?.contactEmail ? `Email: ${data.letterhead.contactEmail}` : "",
  ]
    .filter(Boolean)
    .join("   ");
  if (contactLine) {
    sheet.mergeCells("A4:H4");
    sheet.getCell("A4").value = contactLine;
    sheet.getCell("A4").font = bodyFont;
  }

  sheet.mergeCells("A5:H5");
  sheet.getCell("A5").value = "SALES CONTRACT";
  sheet.getCell("A5").font = { name: "Arial", size: 14, bold: true };
  sheet.getCell("A5").alignment = { horizontal: "center" };

  const metaRows: Array<[string, string]> = [
    ["Contract No.", data.code],
    ["Contract Date", data.contractDate],
    ["Latest Shipment", data.latestShipDate],
    ["Currency", data.currency],
    ["Price Term", [data.priceTerm, data.priceTermNote].filter(Boolean).join(" · ")],
    ["Payment Term", data.paymentTerm],
    ["Loading Port", data.portLoading],
    ["Destination", data.portDestination],
    ["Transport", data.transportMode],
    ["Quote No.", data.quoteCode],
  ];
  let rowIndex = 7;
  for (const [label, value] of metaRows) {
    sheet.getCell(`A${rowIndex}`).value = label;
    sheet.getCell(`A${rowIndex}`).font = labelFont;
    sheet.mergeCells(`B${rowIndex}:D${rowIndex}`);
    sheet.getCell(`B${rowIndex}`).value = value || "—";
    sheet.getCell(`B${rowIndex}`).font = bodyFont;
    rowIndex += 1;
  }

  rowIndex += 1;
  sheet.getCell(`A${rowIndex}`).value = "SELLER";
  sheet.getCell(`A${rowIndex}`).font = labelFont;
  sheet.getCell(`E${rowIndex}`).value = "BUYER";
  sheet.getCell(`E${rowIndex}`).font = labelFont;
  rowIndex += 1;
  sheet.mergeCells(`A${rowIndex}:D${rowIndex}`);
  sheet.getCell(`A${rowIndex}`).value = [data.exporter, data.exporterAddress, data.exporterPhone]
    .filter(Boolean)
    .join("\n");
  sheet.getCell(`A${rowIndex}`).font = bodyFont;
  sheet.getCell(`A${rowIndex}`).alignment = { wrapText: true, vertical: "top" };
  sheet.mergeCells(`E${rowIndex}:H${rowIndex}`);
  sheet.getCell(`E${rowIndex}`).value = [
    data.customer.companyName,
    data.customer.address,
    data.customer.contactName,
    data.customer.email,
    data.customer.phone,
  ]
    .filter(Boolean)
    .join("\n");
  sheet.getCell(`E${rowIndex}`).font = bodyFont;
  sheet.getCell(`E${rowIndex}`).alignment = { wrapText: true, vertical: "top" };
  rowIndex += 2;

  const headerRow = sheet.getRow(rowIndex);
  ["#", "Product Code", "Description", "Customer SKU", "Qty", "Unit", "Unit Price", "Amount"].forEach(
    (label, index) => {
      const cell = headerRow.getCell(index + 1);
      cell.value = label;
      cell.font = { name: "Arial", size: 10, bold: true };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF3F4F6" } };
      cell.alignment = { vertical: "middle", horizontal: index === 2 ? "left" : "center" };
    },
  );
  rowIndex += 1;

  for (const item of data.items) {
    const description = [item.nameEn || item.productCode, item.specCn, item.model, item.material]
      .filter(Boolean)
      .join(" · ");
    const row = sheet.getRow(rowIndex);
    row.values = [
      item.lineNo,
      item.productCode,
      description,
      item.customerSku,
      Number(item.qty) || item.qty,
      item.unit,
      Number(item.unitPrice) || item.unitPrice,
      Number(item.amount) || item.amount,
    ];
    row.font = bodyFont;
    row.alignment = { wrapText: true, vertical: "top" };
    row.getCell(7).numFmt = "#,##0.00";
    row.getCell(8).numFmt = "#,##0.00";
    rowIndex += 1;
  }

  const totalRow = sheet.getRow(rowIndex);
  totalRow.getCell(7).value = "TOTAL";
  totalRow.getCell(7).font = { name: "Arial", size: 10, bold: true };
  totalRow.getCell(7).alignment = { horizontal: "right" };
  totalRow.getCell(8).value = `${data.currency} ${formatMoney(data.totalAmount)}`;
  totalRow.getCell(8).font = { name: "Arial", size: 10, bold: true };
  totalRow.getCell(8).alignment = { horizontal: "right" };
  rowIndex += 2;

  const sections: Array<[string, string]> = [
    ["Documents", data.documentsNote],
    ["Inspection", data.inspectionNote],
    ["Special Terms", data.specialNote],
    ["Remark", data.remark],
    ["Bank", [data.bankName, data.bankAccount].filter(Boolean).join(" · ")],
    ["Shipping Deadline", data.shippingDeadline],
  ];
  for (const [label, value] of sections) {
    if (!value.trim()) {
      continue;
    }
    sheet.getCell(`A${rowIndex}`).value = label;
    sheet.getCell(`A${rowIndex}`).font = labelFont;
    sheet.mergeCells(`B${rowIndex}:H${rowIndex}`);
    sheet.getCell(`B${rowIndex}`).value = value;
    sheet.getCell(`B${rowIndex}`).font = bodyFont;
    sheet.getCell(`B${rowIndex}`).alignment = { wrapText: true, vertical: "top" };
    rowIndex += 1;
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer);
}

/* ------------------------------ 正式英文合同 ------------------------------ */

const TERM_SECTION_LABELS: Array<[string, string]> = [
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

export async function renderContractPdf(data: ContractDocumentData): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(await loadContractFontBytes(), { subset: true });
  doc.setTitle(`Sales Contract ${data.code}`);
  doc.setAuthor(data.letterhead?.companyName || data.exporter || "");
  doc.setSubject("Sales Contract");

  const pages: PDFPage[] = [];
  let page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  pages.push(page);
  let y = PAGE_HEIGHT - MARGIN;
  /** 续页页眉：首屏页眉绘制完成后赋值，后续每页重复公司信息与单据标题 */
  let paintRunningHeader: ((target: PDFPage) => void) | null = null;
  const RUNNING_HEADER_HEIGHT = 36;

  function newPage(): void {
    page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    pages.push(page);
    if (paintRunningHeader) {
      paintRunningHeader(page);
      y = PAGE_HEIGHT - MARGIN - RUNNING_HEADER_HEIGHT;
    } else {
      y = PAGE_HEIGHT - MARGIN;
    }
  }

  function drawText(
    target: PDFPage,
    value: string,
    x: number,
    baseline: number,
    size: number,
    color: RGB,
    align: Align = "left",
    width = 0,
  ): void {
    const content = String(value ?? "");
    if (!content) {
      return;
    }
    const textWidth = font.widthOfTextAtSize(content, size);
    let drawX = x;
    if (align === "right") {
      drawX = x + width - textWidth;
    } else if (align === "center") {
      drawX = x + (width - textWidth) / 2;
    }
    target.drawText(content, { x: drawX, y: baseline, size, font, color });
  }

  function ensureSpace(height: number): void {
    if (y - height < CONTENT_BOTTOM) {
      newPage();
    }
  }

  function drawWrapped(
    value: string,
    x: number,
    width: number,
    size: number,
    color: RGB,
    startY: number,
  ): number {
    let cursor = startY;
    for (const line of wrapText(value, size, width, font)) {
      ensureSpace(size + 2);
      cursor -= size;
      drawText(page, line, x, cursor, size, color);
      cursor -= size * 0.3;
    }
    return cursor;
  }

  // 页眉
  const letterhead = data.letterhead;
  let logo: PDFImage | null = null;
  if (letterhead?.logoKey) {
    try {
      const object = await getObject(letterhead.logoKey);
      const mime = (letterhead.logoMime || object.contentType || "").toLowerCase();
      if (mime.includes("png")) {
        logo = await doc.embedPng(object.body);
      } else if (mime.includes("jpeg") || mime.includes("jpg")) {
        logo = await doc.embedJpg(object.body);
      }
    } catch {
      logo = null;
    }
  }

  const headerTop = y;
  let textX = MARGIN;
  if (logo) {
    const scale = Math.min(110 / logo.width, 40 / logo.height);
    const logoWidth = logo.width * scale;
    const logoHeight = logo.height * scale;
    page.drawImage(logo, { x: MARGIN, y: headerTop - logoHeight, width: logoWidth, height: logoHeight });
    textX = MARGIN + logoWidth + 12;
  }

  // 后台配置的公司公章：仅审批通过（及之后执行状态）的合同加盖
  let seal: PDFImage | null = null;
  if (contractSealVisible(data.status) && letterhead?.sealKey) {
    try {
      const object = await getObject(letterhead.sealKey);
      const mime = (letterhead.sealMime || object.contentType || "").toLowerCase();
      if (mime.includes("png")) {
        seal = await doc.embedPng(object.body);
      } else if (mime.includes("jpeg") || mime.includes("jpg")) {
        seal = await doc.embedJpg(object.body);
      }
    } catch {
      seal = null;
    }
  }
  const leftWidth = Math.max(180, 320 - (textX - MARGIN));
  let textY = headerTop - 12;
  const sellerCompany = letterhead?.companyName || data.exporter || "";
  const sellerAddress = letterhead?.addressEn || letterhead?.address || data.exporterAddress || "";
  const sellerPhone = letterhead?.contactPhone || data.exporterPhone || "";
  const sellerEmail = letterhead?.contactEmail || "";
  const sellerWebsite = letterhead ? websiteDisplay(letterhead.website) : "";
  if (sellerCompany) {
    drawText(page, sellerCompany, textX, textY, 12, COLOR_DARK);
    textY -= 15;
  }
  for (const line of [sellerAddress, sellerPhone ? `Tel: ${sellerPhone}` : "", sellerEmail ? `Email: ${sellerEmail}` : "", sellerWebsite].filter(Boolean)) {
    textY = drawWrapped(line, textX, leftWidth, 7.5, COLOR_TEXT, textY);
    textY -= 1;
  }
  drawText(page, "SALES CONTRACT", PAGE_WIDTH - MARGIN - 220, headerTop - 18, 20, COLOR_DARK, "right", 220);
  drawText(page, `Contract No.: ${data.code}`, PAGE_WIDTH - MARGIN - 220, headerTop - 34, 8.5, COLOR_MUTED, "right", 220);
  drawText(page, `Contract Date: ${formatContractDate(data.contractDate)}`, PAGE_WIDTH - MARGIN - 220, headerTop - 46, 8.5, COLOR_MUTED, "right", 220);
  y = Math.min(textY, headerTop - 50) - 8;
  page.drawLine({ start: { x: MARGIN, y }, end: { x: MARGIN + CONTENT_WIDTH, y }, thickness: 1, color: COLOR_DARK });
  y -= 14;

  // 续页页眉：每页重复公司信息 + 单据标题 / 合同号，避免第 2 页起只剩正文
  paintRunningHeader = (target) => {
    const top = PAGE_HEIGHT - MARGIN;
    drawText(target, sellerCompany || "—", MARGIN, top - 11, 10, COLOR_DARK);
    const subParts = [
      sellerAddress,
      sellerPhone ? `Tel: ${sellerPhone}` : "",
      sellerEmail ? `Email: ${sellerEmail}` : "",
      sellerWebsite,
    ].filter(Boolean);
    if (subParts.length > 0) {
      const subLine = wrapText(subParts.join("  ·  "), 6.6, 340, font)[0] ?? "";
      drawText(target, subLine, MARGIN, top - 21, 6.6, COLOR_TEXT);
    }
    drawText(target, "SALES CONTRACT", PAGE_WIDTH - MARGIN - 220, top - 11, 10, COLOR_DARK, "right", 220);
    drawText(target, `Contract No.: ${data.code}`, PAGE_WIDTH - MARGIN - 220, top - 21, 6.8, COLOR_MUTED, "right", 220);
    target.drawLine({
      start: { x: MARGIN, y: top - 28 },
      end: { x: MARGIN + CONTENT_WIDTH, y: top - 28 },
      thickness: 0.6,
      color: COLOR_LINE,
    });
  };

  // 买卖双方
  const infoTop = y;
  const columnWidth = CONTENT_WIDTH / 2 - 12;
  const sellerLines = [
    "SELLER",
    sellerCompany || "—",
    sellerAddress,
    sellerPhone ? `Tel: ${sellerPhone}` : "",
    sellerEmail ? `Email: ${sellerEmail}` : "",
    sellerWebsite,
  ].filter(Boolean);
  let sellerY = infoTop;
  sellerLines.forEach((line, index) => {
    const size = index === 0 ? 7 : index === 1 ? 9.5 : 7.5;
    const color = index === 0 ? COLOR_MUTED : index === 1 ? COLOR_DARK : COLOR_TEXT;
    for (const part of wrapText(line, size, columnWidth, font)) {
      sellerY -= size;
      drawText(page, part, MARGIN, sellerY, size, color);
      sellerY -= size * 0.3;
    }
  });

  const buyerX = PAGE_WIDTH - MARGIN - columnWidth;
  const buyerLines = [
    "BUYER",
    data.customer.companyName || "—",
    data.customer.address,
    data.customer.country,
    data.customer.contactName ? `Attn: ${data.customer.contactName}` : "",
    data.customer.email ? `Email: ${data.customer.email}` : "",
    data.customer.phone ? `Tel: ${data.customer.phone}` : "",
  ].filter(Boolean);
  let buyerY = infoTop;
  buyerLines.forEach((line, index) => {
    const size = index === 0 ? 7 : index === 1 ? 9.5 : 7.5;
    const color = index === 0 ? COLOR_MUTED : index === 1 ? COLOR_DARK : COLOR_TEXT;
    for (const part of wrapText(line, size, columnWidth, font)) {
      buyerY -= size;
      drawText(page, part, buyerX, buyerY, size, color);
      buyerY -= size * 0.3;
    }
  });
  y = Math.min(sellerY, buyerY) - 10;
  page.drawLine({ start: { x: MARGIN, y }, end: { x: MARGIN + CONTENT_WIDTH, y }, thickness: 0.6, color: COLOR_LINE });
  y -= 10;

  // 合同基础信息
  const metaRows: Array<[string, string]> = [
    ["Contract Date", formatContractDate(data.contractDate) || "—"],
    ["Latest Shipment Date", formatContractDate(data.latestShipDate) || "—"],
    ["Currency", data.currency],
    ["Trade Terms", [data.priceTerm, data.priceTermNote].filter(Boolean).join(" · ") || "—"],
    ["Payment Method", data.paymentMethod || "—"],
    ["Payment Terms", data.paymentTerm || "—"],
    ["Mode of Transport", data.transportMode || "—"],
    ["Port of Loading", data.portLoading || "—"],
    ["Port of Destination", data.portDestination || "—"],
  ];
  const metaColumnWidth = CONTENT_WIDTH / 2;
  for (let index = 0; index < metaRows.length; index += 2) {
    ensureSpace(14);
    y -= 8;
    let rowLines = 1;
    for (let col = 0; col < 2; col += 1) {
      const row = metaRows[index + col];
      if (!row) {
        continue;
      }
      const x = MARGIN + col * metaColumnWidth;
      const lines = wrapText(row[1], 7.5, metaColumnWidth - 104, font);
      rowLines = Math.max(rowLines, lines.length);
      drawText(page, row[0], x, y, 7, COLOR_MUTED, "left", 100);
      lines.forEach((line, lineIndex) => {
        drawText(page, line, x + 100, y - lineIndex * 9.2, 7.5, COLOR_DARK, "left", metaColumnWidth - 104);
      });
    }
    y -= (rowLines - 1) * 9.2 + 4;
  }
  y -= 8;

  // 收款账户：使用保存时固化的快照，合同上不允许手改
  const payLines = contractPaymentLines(data);
  if (payLines.length > 0) {
    ensureSpace(20 + payLines.length * 11);
    drawText(page, "BENEFICIARY BANK DETAILS", MARGIN, y - 9, 8, COLOR_DARK);
    y -= 16;
    const valueX = MARGIN + 100;
    const valueWidth = CONTENT_WIDTH - 104;
    payLines.forEach((line) => {
      drawText(page, line.label, MARGIN, y, 7, COLOR_MUTED, "left", 100);
      // 单条字段尽量一行完整显示：超出时先缩小字号，极端长度才折行，避免客户复制时漏字符
      const naturalWidth = font.widthOfTextAtSize(line.value, 7.5);
      let size = 7.5;
      if (naturalWidth > valueWidth) {
        size = Math.max(5.4, (valueWidth / naturalWidth) * 7.5);
      }
      const parts =
        font.widthOfTextAtSize(line.value, size) <= valueWidth
          ? [line.value]
          : wrapText(line.value, size, valueWidth, font);
      parts.forEach((part, lineIndex) => {
        drawText(page, part, valueX, y - lineIndex * (size + 1.6), size, COLOR_TEXT);
      });
      y -= 11 + (parts.length - 1) * (size + 1.6);
    });
    y -= 4;
  }

  // 产品明细：整列都没有内容的列自动隐藏，描述列占用剩余宽度，表头与单元格均按列宽换行避免重叠
  const showProductCode = data.items.some((item) => item.productCode.trim());
  const showCustomerSku = data.items.some((item) => item.customerSku.trim());
  const showHsCode = data.items.some((item) => item.hsCode.trim());
  const showColor = data.items.some((item) => item.color.trim());
  const showPackaging = data.items.some(
    (item) => item.packagingType.trim() || item.packagingNote.trim(),
  );
  const showUnit = data.items.some((item) => item.unit.trim());
  type DetailColumnKey =
    | "lineNo"
    | "productCode"
    | "description"
    | "customerSku"
    | "hsCode"
    | "color"
    | "packaging"
    | "qty"
    | "unit"
    | "unitPrice"
    | "amount";
  interface DetailColumn {
    key: DetailColumnKey;
    label: string;
    width: number;
    align: Align;
  }
  const fixedColumns: DetailColumn[] = [
    { key: "lineNo", label: "#", width: 18, align: "center" },
    ...(showProductCode
      ? [{ key: "productCode" as const, label: "Product Code", width: 46, align: "left" as const }]
      : []),
    { key: "description", label: "Product Description / Specification", width: 0, align: "left" },
    ...(showCustomerSku
      ? [{ key: "customerSku" as const, label: "Buyer's Item No.", width: 42, align: "left" as const }]
      : []),
    ...(showHsCode
      ? [{ key: "hsCode" as const, label: "HS Code", width: 38, align: "left" as const }]
      : []),
    ...(showColor
      ? [{ key: "color" as const, label: "Colour", width: 36, align: "left" as const }]
      : []),
    ...(showPackaging
      ? [{ key: "packaging" as const, label: "Packaging", width: 50, align: "left" as const }]
      : []),
    { key: "qty", label: "Qty", width: 42, align: "right" },
    ...(showUnit
      ? [{ key: "unit" as const, label: "Unit", width: 34, align: "center" as const }]
      : []),
    { key: "unitPrice", label: "Unit Price", width: 50, align: "right" },
    { key: "amount", label: "Amount", width: 48, align: "right" },
  ];
  const fixedWidth = fixedColumns.reduce((sum, column) => sum + column.width, 0);
  const columns: DetailColumn[] = fixedColumns.map((column) =>
    column.key === "description" ? { ...column, width: Math.max(96, CONTENT_WIDTH - fixedWidth) } : column,
  );
  const columnLeft = (index: number) => {
    let x = MARGIN;
    for (let i = 0; i < index; i += 1) {
      x += columns[i].width;
    }
    return x;
  };

  function drawTableHeader(): void {
    const headerSize = 6.4;
    const headerLineHeight = 7.6;
    const wrappedHeaders = columns.map((column) =>
      wrapText(column.label, headerSize, column.width - 4, font),
    );
    const maxLines = Math.max(...wrappedHeaders.map((lines) => lines.length), 1);
    const height = Math.max(18, maxLines * headerLineHeight + 7);
    page.drawRectangle({
      x: MARGIN,
      y: y - height,
      width: CONTENT_WIDTH,
      height,
      color: rgb(0.955, 0.955, 0.965),
    });
    wrappedHeaders.forEach((lines, index) => {
      const column = columns[index];
      const firstBaseline = y - 4 - headerSize;
      lines.forEach((line, lineIndex) => {
        drawText(
          page,
          line,
          columnLeft(index) + 2,
          firstBaseline - lineIndex * headerLineHeight,
          headerSize,
          COLOR_DARK,
          column.align,
          column.width - 4,
        );
      });
    });
    y -= height;
    page.drawLine({ start: { x: MARGIN, y }, end: { x: MARGIN + CONTENT_WIDTH, y }, thickness: 0.6, color: COLOR_LINE });
  }

  ensureSpace(50);
  drawTableHeader();

  for (const item of data.items) {
    const descriptionLines = [
      item.nameEn || item.productCode || "—",
      specWithUnit(item.specCn, item.unit),
      ...(showPackaging ? [] : [item.packagingType, item.packagingNote]),
      item.remark,
    ].filter(Boolean);
    const cellValues: Record<DetailColumnKey, string> = {
      lineNo: String(item.lineNo),
      productCode: item.productCode || "—",
      description: descriptionLines.join("\n"),
      customerSku: item.customerSku || "—",
      hsCode: item.hsCode || "—",
      color: item.color || "—",
      packaging: [item.packagingType, item.packagingNote].filter(Boolean).join(" · ") || "—",
      qty: formatInputNumber(item.qty) || "—",
      unit: item.unit || "—",
      unitPrice: formatMoneyValue(item.unitPrice),
      amount: formatMoneyValue(item.amount),
    };
    const values = columns.map((column) => cellValues[column.key]);
    const wrapped = values.map((value, index) =>
      wrapText(value, 6.8, columns[index].width - 4, font),
    );
    const lineCount = Math.max(...wrapped.map((lines) => lines.length), 1);
    const rowHeight = Math.max(16, lineCount * 8 + 6);
    if (y - rowHeight < CONTENT_BOTTOM) {
      newPage();
      drawTableHeader();
    }
    const top = y;
    wrapped.forEach((lines, index) => {
      lines.forEach((line, lineIndex) => {
        drawText(
          page,
          line,
          columnLeft(index) + 2,
          top - 8 - lineIndex * 8,
          6.8,
          columns[index].key === "lineNo" ? COLOR_MUTED : COLOR_TEXT,
          columns[index].align,
          columns[index].width - 4,
        );
      });
    });
    y = top - rowHeight;
    page.drawLine({ start: { x: MARGIN, y }, end: { x: MARGIN + CONTENT_WIDTH, y }, thickness: 0.4, color: COLOR_LINE });
  }

  // 金额：Discount 未填写（为空或 0）时不显示该行
  const subtotal = Number(data.subtotalAmount) || data.items.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const discount = Number(data.discountAmount) || 0;
  const freight = Number(data.freightAmount) || 0;
  const other = Number(data.otherChargesAmount) || 0;
  const grandTotal = Number(data.totalAmount) || subtotal - discount + freight + other;
  const summaryRows: Array<[string, string]> = [
    ["Subtotal", formatMoneyText(subtotal, data.currency)],
    ...(Math.abs(discount) > 0.000001
      ? ([["Discount", formatMoneyText(discount, data.currency)]] as Array<[string, string]>)
      : []),
    ["Freight", formatMoneyText(freight, data.currency)],
    ["Other Charges", formatMoneyText(other, data.currency)],
    ["Grand Total", formatMoneyText(grandTotal, data.currency)],
  ];
  ensureSpace(24 + summaryRows.length * 12 + 18);
  y -= 10;
  summaryRows.forEach((row, index) => {
    const baseline = y - 10 - index * 12;
    const strong = row[0] === "Grand Total";
    drawText(page, row[0], MARGIN + CONTENT_WIDTH - 230, baseline, strong ? 9 : 7.5, strong ? COLOR_DARK : COLOR_TEXT, "right", 140);
    drawText(page, row[1], MARGIN + CONTENT_WIDTH - 90, baseline, strong ? 9 : 7.5, strong ? COLOR_DARK : COLOR_TEXT, "right", 90);
  });
  y -= summaryRows.length * 12 + 4;
  drawText(page, "Amount in Words", MARGIN, y - 8, 7, COLOR_MUTED);
  y = drawWrapped(amountInWords(grandTotal, data.currency), MARGIN + 90, CONTENT_WIDTH - 90, 7.5, COLOR_TEXT, y) - 4;
  page.drawLine({ start: { x: MARGIN, y }, end: { x: MARGIN + CONTENT_WIDTH, y }, thickness: 0.8, color: COLOR_LINE });
  y -= 14;

  // 条款
  const seenLabels = new Set<string>();
  const termBlocks = TERM_SECTION_LABELS.map(([key, label]) => {
    const value = data.terms[key] ?? "";
    if (!value || seenLabels.has(label)) {
      return null;
    }
    seenLabels.add(label);
    return { label, value };
  }).filter((item): item is { label: string; value: string } => Boolean(item));
  if (termBlocks.length > 0) {
    ensureSpace(24);
    drawText(page, "TERMS AND CONDITIONS", MARGIN, y - 9, 8, COLOR_DARK);
    y -= 18;
    termBlocks.forEach((item, index) => {
      ensureSpace(28);
      drawText(page, `${index + 1}. ${item.label}`, MARGIN, y - 8, 7.5, COLOR_DARK);
      y -= 12;
      y = drawWrapped(item.value, MARGIN, CONTENT_WIDTH, 7.5, COLOR_TEXT, y) - 4;
    });
  }

  // 签署
  ensureSpace(110);
  y -= 10;
  const signatureTop = y;
  const half = CONTENT_WIDTH / 2 - 24;
  drawText(page, "SELLER", MARGIN, signatureTop, 8, COLOR_MUTED);
  drawText(page, sellerCompany || "—", MARGIN, signatureTop - 12, 8.5, COLOR_DARK);
  drawText(page, "Authorized Signatory: ____________________", MARGIN, signatureTop - 34, 7.5, COLOR_TEXT);
  drawText(page, "Signature / Company Stamp", MARGIN, signatureTop - 50, 7, COLOR_MUTED);
  drawText(page, `Date: ${formatContractDate(data.contractDate) || "____________"}`, MARGIN, signatureTop - 66, 7.5, COLOR_TEXT);

  const buyerSignatureX = MARGIN + half + 48;
  drawText(page, "BUYER", buyerSignatureX, signatureTop, 8, COLOR_MUTED);
  drawText(page, data.customer.companyName || "—", buyerSignatureX, signatureTop - 12, 8.5, COLOR_DARK);
  drawText(page, "Authorized Signatory: ____________________", buyerSignatureX, signatureTop - 34, 7.5, COLOR_TEXT);
  drawText(page, "Signature / Company Stamp", buyerSignatureX, signatureTop - 50, 7, COLOR_MUTED);
  drawText(page, "Date: ____________________", buyerSignatureX, signatureTop - 66, 7.5, COLOR_TEXT);
  for (const x of [MARGIN, buyerSignatureX]) {
    page.drawLine({
      start: { x, y: signatureTop - 82 },
      end: { x: x + half, y: signatureTop - 82 },
      thickness: 0.6,
      color: COLOR_LINE,
    });
  }
  // 审批通过的合同：卖方签署区自动加盖后台配置的公司公章
  if (seal) {
    const maxSeal = 62;
    const sealScale = Math.min(maxSeal / seal.width, maxSeal / seal.height);
    const sealWidth = seal.width * sealScale;
    const sealHeight = seal.height * sealScale;
    page.drawImage(seal, {
      x: MARGIN + 132,
      y: signatureTop - 88,
      width: sealWidth,
      height: sealHeight,
      opacity: 0.92,
    });
  }
  y = signatureTop - 96;

  // 页脚
  pages.forEach((target, index) => {
    const baseline = MARGIN - 12;
    target.drawLine({
      start: { x: MARGIN, y: baseline + 7 },
      end: { x: MARGIN + CONTENT_WIDTH, y: baseline + 7 },
      thickness: 0.4,
      color: COLOR_LINE,
    });
    drawText(target, "This contract is system generated. Please sign and return one copy for confirmation.", MARGIN, baseline, 6.5, COLOR_MUTED);
    drawText(target, `Page ${index + 1} of ${pages.length}`, PAGE_WIDTH - MARGIN - 90, baseline, 6.5, COLOR_MUTED, "right", 90);
  });

  return await doc.save();
}

/* ------------------------------ 英文合同 Excel ------------------------------ */

type ContractXlsxColumnKey =
  | "lineNo"
  | "productCode"
  | "description"
  | "customerSku"
  | "hsCode"
  | "color"
  | "packaging"
  | "qty"
  | "unit"
  | "unitPrice"
  | "amount";

interface ContractXlsxColumn {
  key: ContractXlsxColumnKey;
  label: string;
  width: number;
  align: "left" | "center" | "right";
}

/** 生成与 PDF 预览同版式的 Excel 合同（A4 纵向，空列隐藏，审批通过含公章） */
export async function renderContractXlsx(data: ContractDocumentData): Promise<Uint8Array> {
  const DARK = "FF1D1D1F";
  const TEXT = "FF3A3A3C";
  const MUTED = "FF6B7280";
  const LINE = "FFD9D9DE";
  const HAIR = "FFE5E5E8";
  const HEAD_FILL = "FFF3F3F5";
  const FONT = "Arial";
  const cellBorder = (style: "thin" | "hair", color: string) => ({
    top: { style, color: { argb: color } },
    bottom: { style, color: { argb: color } },
    left: { style, color: { argb: color } },
    right: { style, color: { argb: color } },
  });
  const richText = (
    parts: Array<{ text: string; bold?: boolean; muted?: boolean; size?: number }>,
  ) => ({
    richText: parts.map((part) => ({
      text: part.text,
      font: {
        name: FONT,
        size: part.size ?? 8.5,
        bold: part.bold,
        color: { argb: part.muted ? MUTED : DARK },
      },
    })),
  });
  const numericOrText = (value: string): number | string => {
    const parsed = Number(value);
    return value.trim() !== "" && Number.isFinite(parsed) ? parsed : value;
  };
  const embedImage = async (
    workbook: ExcelJS.Workbook,
    key: string | null,
    mimeHint: string | null,
  ): Promise<number | null> => {
    if (!key) {
      return null;
    }
    try {
      const object = await getObject(key);
      const mime = (mimeHint || object.contentType || "").toLowerCase();
      const extension = mime.includes("png") ? "png" : mime.includes("jpeg") || mime.includes("jpg") ? "jpeg" : null;
      if (!extension) {
        return null;
      }
      return workbook.addImage({
        base64: Buffer.from(object.body).toString("base64"),
        extension,
      });
    } catch {
      return null;
    }
  };

  const workbook = new ExcelJS.Workbook();
  workbook.creator = data.letterhead?.companyName || data.exporter || "JXF-AI";
  workbook.created = new Date();

  // 明细整列无内容时与 PDF 一致：隐藏该列，描述列占用剩余宽度
  const showProductCode = data.items.some((item) => item.productCode.trim());
  const showCustomerSku = data.items.some((item) => item.customerSku.trim());
  const showHsCode = data.items.some((item) => item.hsCode.trim());
  const showColor = data.items.some((item) => item.color.trim());
  const showPackaging = data.items.some((item) => item.packagingType.trim() || item.packagingNote.trim());
  const showUnit = data.items.some((item) => item.unit.trim());

  const columns: ContractXlsxColumn[] = [
    { key: "lineNo", label: "#", width: 5, align: "center" },
    ...(showProductCode ? [{ key: "productCode" as const, label: "Product Code", width: 13, align: "left" as const }] : []),
    { key: "description", label: "Product Description / Specification", width: 34, align: "left" },
    ...(showCustomerSku
      ? [{ key: "customerSku" as const, label: "Buyer's Item No.", width: 12, align: "left" as const }]
      : []),
    ...(showHsCode ? [{ key: "hsCode" as const, label: "HS Code", width: 11, align: "left" as const }] : []),
    ...(showColor ? [{ key: "color" as const, label: "Colour", width: 10, align: "left" as const }] : []),
    ...(showPackaging ? [{ key: "packaging" as const, label: "Packaging", width: 13, align: "left" as const }] : []),
    { key: "qty", label: "Qty", width: 11, align: "right" },
    ...(showUnit ? [{ key: "unit" as const, label: "Unit", width: 8, align: "center" as const }] : []),
    { key: "unitPrice", label: "Unit Price", width: 12, align: "right" },
    { key: "amount", label: "Amount", width: 12, align: "right" },
  ];
  const lastCol = columns.length;
  const midCol = Math.ceil(lastCol / 2);
  const colLetter = (index: number) => String.fromCharCode(64 + index);

  const sheet = workbook.addWorksheet("Contract", {
    views: [{ showGridLines: false }],
    pageSetup: {
      paperSize: 9,
      orientation: "portrait",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      horizontalCentered: true,
      margins: { left: 0.35, right: 0.35, top: 0.45, bottom: 0.45, header: 0.2, footer: 0.2 },
    },
    headerFooter: {
      oddFooter:
        "&LThis contract is system generated. Please sign and return one copy for confirmation.&RPage &P of &N",
    },
  });
  sheet.columns = columns.map((column) => ({ width: column.width }));
  const totalWidth = columns.reduce((sum, column) => sum + column.width, 0);
  const halfWidth = Math.max(10, totalWidth / 2 - 1);
  // 合并单元格不会自动撑高行，按字符显示宽度估算换行数显式设置行高
  const displayWidth = (text: string) =>
    [...text].reduce((sum, ch) => sum + (ch.charCodeAt(0) > 255 ? 2 : 1), 0);
  const wrappedLines = (text: string, widthChars: number) =>
    text
      .split("\n")
      .reduce((sum, line) => sum + Math.max(1, Math.ceil(displayWidth(line) / Math.max(6, widthChars))), 0);
  const rowHeightFor = (text: string, widthChars: number, lineHeight = 12, minHeight = 15) =>
    Math.max(minHeight, wrappedLines(text, widthChars * 0.95) * lineHeight + 4);

  const mergeCells = (rowNumber: number, from: number, to: number) => {
    if (to > from) {
      sheet.mergeCells(`${colLetter(from)}${rowNumber}:${colLetter(to)}${rowNumber}`);
    }
  };
  const mergeAll = (rowNumber: number) => mergeCells(rowNumber, 1, lastCol);
  let rowIndex = 1;
  const separator = (style: "thin" | "medium", color: string, height = 5) => {
    const row = sheet.getRow(rowIndex);
    row.height = height;
    for (let col = 1; col <= lastCol; col += 1) {
      row.getCell(col).border = { bottom: { style, color: { argb: color } } };
    }
    rowIndex += 1;
  };

  // LOGO 与公章：PNG/JPG 嵌入；公章只在审批通过及之后状态显示
  const logoId = await embedImage(workbook, data.letterhead?.logoKey ?? null, data.letterhead?.logoMime ?? null);
  const sealId =
    contractSealVisible(data.status) && data.letterhead?.sealKey
      ? await embedImage(workbook, data.letterhead.sealKey, data.letterhead.sealMime ?? null)
      : null;

  const letterhead = data.letterhead;
  const sellerCompany = letterhead?.companyName || data.exporter || "";
  const sellerAddress = letterhead?.addressEn || letterhead?.address || data.exporterAddress || "";
  const sellerPhone = letterhead?.contactPhone || data.exporterPhone || "";
  const sellerEmail = letterhead?.contactEmail || "";
  const sellerWebsite = letterhead ? websiteDisplay(letterhead.website) : "";

  const headerInfoStart = logoId !== null ? 2 : 1;
  const headerInfoEnd = Math.max(headerInfoStart, lastCol - 2);

  // 页眉：左侧公司信息，右侧 SALES CONTRACT 与单号/日期
  const headerRow = sheet.getRow(rowIndex);
  headerRow.height = logoId !== null ? 44 : 24;
  mergeCells(rowIndex, headerInfoStart, headerInfoEnd);
  headerRow.getCell(headerInfoStart).value = sellerCompany || "—";
  headerRow.getCell(headerInfoStart).font = { name: FONT, size: 12, bold: true, color: { argb: DARK } };
  headerRow.getCell(headerInfoStart).alignment = { vertical: "middle" };
  mergeCells(rowIndex, lastCol - 1, lastCol);
  headerRow.getCell(lastCol - 1).value = "SALES CONTRACT";
  headerRow.getCell(lastCol - 1).font = { name: FONT, size: 15, bold: true, color: { argb: DARK } };
  headerRow.getCell(lastCol - 1).alignment = { horizontal: "right", vertical: "middle" };
  if (logoId !== null) {
    sheet.addImage(logoId, { tl: { col: 0, row: 0 }, ext: { width: 44, height: 30 } });
  }
  rowIndex += 1;

  const addressRow = sheet.getRow(rowIndex);
  addressRow.height = 24;
  mergeCells(rowIndex, headerInfoStart, headerInfoEnd);
  addressRow.getCell(headerInfoStart).value = sellerAddress;
  addressRow.getCell(headerInfoStart).font = { name: FONT, size: 8, color: { argb: TEXT } };
  addressRow.getCell(headerInfoStart).alignment = { wrapText: true, vertical: "top" };
  mergeCells(rowIndex, lastCol - 1, lastCol);
  addressRow.getCell(lastCol - 1).value = `Contract No.: ${data.code}`;
  addressRow.getCell(lastCol - 1).font = { name: FONT, size: 8.5, color: { argb: MUTED } };
  addressRow.getCell(lastCol - 1).alignment = { horizontal: "right", vertical: "top" };
  rowIndex += 1;

  const contactRow = sheet.getRow(rowIndex);
  mergeCells(rowIndex, headerInfoStart, headerInfoEnd);
  contactRow.getCell(headerInfoStart).value = [
    sellerPhone ? `Tel: ${sellerPhone}` : "",
    sellerEmail ? `Email: ${sellerEmail}` : "",
  ]
    .filter(Boolean)
    .join("   ");
  contactRow.getCell(headerInfoStart).font = { name: FONT, size: 8, color: { argb: TEXT } };
  mergeCells(rowIndex, lastCol - 1, lastCol);
  contactRow.getCell(lastCol - 1).value = `Contract Date: ${formatContractDate(data.contractDate) || "—"}`;
  contactRow.getCell(lastCol - 1).font = { name: FONT, size: 8.5, color: { argb: MUTED } };
  contactRow.getCell(lastCol - 1).alignment = { horizontal: "right", vertical: "top" };
  rowIndex += 1;

  const websiteRow = sheet.getRow(rowIndex);
  mergeCells(rowIndex, headerInfoStart, headerInfoEnd);
  websiteRow.getCell(headerInfoStart).value = sellerWebsite;
  websiteRow.getCell(headerInfoStart).font = { name: FONT, size: 8, color: { argb: TEXT } };
  rowIndex += 1;

  separator("thin", DARK, 5);
  rowIndex += 1;

  // 买卖双方：左右两栏，与 PDF 一致
  const sellerLines = [
    "SELLER",
    sellerCompany || "—",
    sellerAddress,
    sellerPhone ? `Tel: ${sellerPhone}` : "",
    sellerEmail ? `Email: ${sellerEmail}` : "",
    sellerWebsite,
  ].filter(Boolean);
  const buyerLines = [
    "BUYER",
    data.customer.companyName || "—",
    data.customer.address,
    data.customer.country,
    data.customer.contactName ? `Attn: ${data.customer.contactName}` : "",
    data.customer.email ? `Email: ${data.customer.email}` : "",
    data.customer.phone ? `Tel: ${data.customer.phone}` : "",
  ].filter(Boolean);
  const partyRows = Math.max(sellerLines.length, buyerLines.length);
  for (let i = 0; i < partyRows; i += 1) {
    const row = sheet.getRow(rowIndex);
    const leftText = sellerLines[i];
    const rightText = buyerLines[i];
    mergeCells(rowIndex, 1, midCol);
    mergeCells(rowIndex, midCol + 1, lastCol);
    const leftCell = row.getCell(1);
    const rightCell = row.getCell(midCol + 1);
    for (const [cell, text] of [
      [leftCell, leftText],
      [rightCell, rightText],
    ] as const) {
      if (!text) {
        continue;
      }
      cell.value = text;
      cell.font = {
        name: FONT,
        size: i === 0 ? 7.5 : i === 1 ? 9.5 : 8,
        bold: i <= 1,
        color: { argb: i === 0 ? MUTED : i === 1 ? DARK : TEXT },
      };
      cell.alignment = { wrapText: true, vertical: "top" };
    }
    row.height = Math.max(
      rowHeightFor(leftText ?? "", halfWidth, 11),
      rowHeightFor(rightText ?? "", halfWidth, 11),
    );
    rowIndex += 1;
  }

  separator("thin", LINE, 5);
  rowIndex += 1;

  // 合同基础信息：两列并排（标签浅色 + 值深色）
  const metaRows: Array<[string, string]> = [
    ["Contract Date", formatContractDate(data.contractDate) || "—"],
    ["Latest Shipment Date", formatContractDate(data.latestShipDate) || "—"],
    ["Currency", data.currency],
    ["Trade Terms", [data.priceTerm, data.priceTermNote].filter(Boolean).join(" · ") || "—"],
    ["Payment Method", data.paymentMethod || "—"],
    ["Payment Terms", data.paymentTerm || "—"],
    ["Mode of Transport", data.transportMode || "—"],
    ["Port of Loading", data.portLoading || "—"],
    ["Port of Destination", data.portDestination || "—"],
  ];
  for (let index = 0; index < metaRows.length; index += 2) {
    const row = sheet.getRow(rowIndex);
    const metaTexts: string[] = [];
    for (let col = 0; col < 2; col += 1) {
      const item = metaRows[index + col];
      if (!item) {
        continue;
      }
      const from = col === 0 ? 1 : midCol + 1;
      const to = col === 0 ? midCol : lastCol;
      mergeCells(rowIndex, from, to);
      const cell = row.getCell(from);
      cell.value = richText([
        { text: `${item[0]}: `, bold: true, muted: true, size: 8 },
        { text: item[1], size: 8.5 },
      ]);
      cell.alignment = { wrapText: true, vertical: "top" };
      metaTexts.push(`${item[0]}: ${item[1]}`);
    }
    row.height = Math.max(...metaTexts.map((text) => rowHeightFor(text, halfWidth, 11.5)));
    rowIndex += 1;
  }
  rowIndex += 1;

  // 收款账户：单条字段整行展示（shrinkToFit 保持一行，不折行）
  const payLines = contractPaymentLines(data);
  if (payLines.length > 0) {
    const bankTitle = sheet.getRow(rowIndex);
    mergeAll(rowIndex);
    bankTitle.getCell(1).value = "BENEFICIARY BANK DETAILS";
    bankTitle.getCell(1).font = { name: FONT, size: 8.5, bold: true, color: { argb: DARK } };
    rowIndex += 1;
    for (const line of payLines) {
      const row = sheet.getRow(rowIndex);
      mergeAll(rowIndex);
      row.getCell(1).value = richText([
        { text: `${line.label}: `, bold: true, muted: true, size: 8 },
        { text: line.value, size: 8.5 },
      ]);
      row.getCell(1).alignment = { vertical: "middle", shrinkToFit: true };
      rowIndex += 1;
    }
    rowIndex += 1;
  }

  // 明细表头
  const tableHeader = sheet.getRow(rowIndex);
  tableHeader.height = 26;
  columns.forEach((column, index) => {
    const cell = tableHeader.getCell(index + 1);
    cell.value = column.label;
    cell.font = { name: FONT, size: 8, bold: true, color: { argb: DARK } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: HEAD_FILL } };
    cell.alignment = { horizontal: column.align, vertical: "middle", wrapText: true };
    cell.border = cellBorder("thin", LINE);
  });
  rowIndex += 1;

  if (data.items.length === 0) {
    const row = sheet.getRow(rowIndex);
    mergeAll(rowIndex);
    row.getCell(1).value = "No items.";
    row.getCell(1).font = { name: FONT, size: 8.5, color: { argb: MUTED } };
    rowIndex += 1;
  }

  for (const item of data.items) {
    const descriptionLines = [
      item.nameEn || item.productCode || "—",
      specWithUnit(item.specCn, item.unit),
      ...(showPackaging ? [] : [item.packagingType, item.packagingNote]),
      item.remark,
    ].filter(Boolean);
    const cellValues: Record<ContractXlsxColumnKey, string | number> = {
      lineNo: item.lineNo,
      productCode: item.productCode || "—",
      description: descriptionLines.join("\n"),
      customerSku: item.customerSku || "—",
      hsCode: item.hsCode || "—",
      color: item.color || "—",
      packaging: [item.packagingType, item.packagingNote].filter(Boolean).join(" · ") || "—",
      qty: formatInputNumber(item.qty) || "—",
      unit: item.unit || "—",
      unitPrice: numericOrText(item.unitPrice),
      amount: numericOrText(item.amount),
    };
    const row = sheet.getRow(rowIndex);
    let maxLines = 1;
    columns.forEach((column, index) => {
      const cell = row.getCell(index + 1);
      cell.value = cellValues[column.key];
      cell.font = {
        name: FONT,
        size: column.key === "lineNo" ? 7.5 : 8,
        color: { argb: column.key === "lineNo" ? MUTED : TEXT },
      };
      cell.alignment = { horizontal: column.align, vertical: "top", wrapText: true };
      cell.border = cellBorder("hair", HAIR);
      if (column.key === "unitPrice" || column.key === "amount") {
        cell.numFmt = "#,##0.00";
      }
      maxLines = Math.max(maxLines, wrappedLines(String(cellValues[column.key]), Math.max(5, column.width - 1)));
    });
    row.height = Math.max(16, maxLines * 10.5 + 4);
    rowIndex += 1;
  }

  // 汇总：Discount 未填写（为空或 0）时不显示该行
  const subtotal = Number(data.subtotalAmount) || data.items.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const discount = Number(data.discountAmount) || 0;
  const freight = Number(data.freightAmount) || 0;
  const other = Number(data.otherChargesAmount) || 0;
  const grandTotal = Number(data.totalAmount) || subtotal - discount + freight + other;
  const summaryRows: Array<[string, string]> = [
    ["Subtotal", formatMoneyText(subtotal, data.currency)],
    ...(Math.abs(discount) > 0.000001
      ? ([["Discount", formatMoneyText(discount, data.currency)]] as Array<[string, string]>)
      : []),
    ["Freight", formatMoneyText(freight, data.currency)],
    ["Other Charges", formatMoneyText(other, data.currency)],
    ["Grand Total", formatMoneyText(grandTotal, data.currency)],
  ];
  rowIndex += 1;
  for (const [label, value] of summaryRows) {
    const row = sheet.getRow(rowIndex);
    const strong = label === "Grand Total";
    const labelCell = row.getCell(lastCol - 1);
    labelCell.value = label;
    labelCell.font = {
      name: FONT,
      size: strong ? 9.5 : 8.5,
      bold: strong,
      color: { argb: strong ? DARK : TEXT },
    };
    labelCell.alignment = { horizontal: "right", vertical: "middle" };
    const valueCell = row.getCell(lastCol);
    valueCell.value = value;
    valueCell.font = {
      name: FONT,
      size: strong ? 9.5 : 8.5,
      bold: strong,
      color: { argb: strong ? DARK : TEXT },
    };
    valueCell.alignment = { horizontal: "right", vertical: "middle", shrinkToFit: true };
    rowIndex += 1;
  }
  const wordsRow = sheet.getRow(rowIndex);
  mergeAll(rowIndex);
  wordsRow.getCell(1).value = richText([
    { text: "Amount in Words: ", bold: true, muted: true, size: 8 },
    { text: amountInWords(grandTotal, data.currency), size: 8.5 },
  ]);
  wordsRow.getCell(1).alignment = { wrapText: true, vertical: "top" };
  wordsRow.height = rowHeightFor(`Amount in Words: ${amountInWords(grandTotal, data.currency)}`, totalWidth, 12);
  rowIndex += 1;
  separator("medium", LINE, 4);
  rowIndex += 1;

  // 条款：标题行 + 每段条款先标题后正文（与 PDF 一致）
  const seenLabels = new Set<string>();
  const termBlocks = TERM_SECTION_LABELS.map(([key, label]) => ({ label, value: data.terms[key] ?? "" }))
    .filter((item) => {
      if (!item.value || seenLabels.has(item.label)) {
        return false;
      }
      seenLabels.add(item.label);
      return true;
    });
  if (termBlocks.length > 0) {
    const termsTitle = sheet.getRow(rowIndex);
    mergeAll(rowIndex);
    termsTitle.getCell(1).value = "TERMS AND CONDITIONS";
    termsTitle.getCell(1).font = { name: FONT, size: 8.5, bold: true, color: { argb: DARK } };
    rowIndex += 1;
    termBlocks.forEach((item, index) => {
      const labelRow = sheet.getRow(rowIndex);
      mergeAll(rowIndex);
      labelRow.getCell(1).value = `${index + 1}. ${item.label}`;
      labelRow.getCell(1).font = { name: FONT, size: 8.5, bold: true, color: { argb: DARK } };
      rowIndex += 1;
      const valueRow = sheet.getRow(rowIndex);
      mergeAll(rowIndex);
      valueRow.getCell(1).value = item.value;
      valueRow.getCell(1).font = { name: FONT, size: 8.5, color: { argb: TEXT } };
      valueRow.getCell(1).alignment = { wrapText: true, vertical: "top" };
      valueRow.height = rowHeightFor(item.value, totalWidth, 12);
      rowIndex += 1;
    });
  }
  rowIndex += 1;

  // 签署区：左右两栏；审批通过的合同在卖方签署区下方加盖公章图片
  const signatureBlocks: Array<{ company: string; date: string }> = [
    { company: sellerCompany || "—", date: formatContractDate(data.contractDate) || "____________" },
    { company: data.customer.companyName || "—", date: "____________________" },
  ];
  for (let i = 0; i < 5; i += 1) {
    const row = sheet.getRow(rowIndex);
    const lineIndex = i;
    for (let col = 0; col < 2; col += 1) {
      const block = signatureBlocks[col];
      const from = col === 0 ? 1 : midCol + 1;
      const to = col === 0 ? midCol : lastCol;
      mergeCells(rowIndex, from, to);
      const cell = row.getCell(from);
      if (lineIndex === 0) {
        cell.value = col === 0 ? "SELLER" : "BUYER";
        cell.font = { name: FONT, size: 8, bold: true, color: { argb: MUTED } };
      } else if (lineIndex === 1) {
        cell.value = block.company;
        cell.font = { name: FONT, size: 9, bold: true, color: { argb: DARK } };
      } else if (lineIndex === 2) {
        cell.value = "Authorized Signatory: ____________________";
        cell.font = { name: FONT, size: 8.5, color: { argb: TEXT } };
      } else if (lineIndex === 3) {
        cell.value = "Signature / Company Stamp";
        cell.font = { name: FONT, size: 8, color: { argb: MUTED } };
      } else {
        cell.value = `Date: ${block.date}`;
        cell.font = { name: FONT, size: 8.5, color: { argb: TEXT } };
      }
      cell.alignment = { vertical: "middle" };
    }
    rowIndex += 1;
  }
  // 盖章留白：两行高度容纳 68px 公章图片
  const sealSpaceTop = rowIndex;
  sheet.getRow(rowIndex).height = 28;
  rowIndex += 1;
  sheet.getRow(rowIndex).height = 28;
  rowIndex += 1;
  if (sealId !== null) {
    sheet.addImage(sealId, {
      tl: { col: 1, row: sealSpaceTop - 1 },
      ext: { width: 68, height: 68 },
    });
  }
  // 签署底线
  const signLine = sheet.getRow(rowIndex);
  signLine.height = 4;
  for (let col = 1; col <= lastCol; col += 1) {
    signLine.getCell(col).border = { bottom: { style: "thin", color: { argb: LINE } } };
  }
  rowIndex += 1;

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer);
}
