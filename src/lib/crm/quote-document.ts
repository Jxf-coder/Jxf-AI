/**
 * 报价单对外文档（PDF / XLSX）的取数与渲染。
 *
 * 设计要点：
 * - 仅服务端使用：读写数据库取上下文、读本地字体与 LOGO、生成二进制；
 * - 取数必须在调用方传入的 `withUserContext` 事务内串行 await，权限统一走 trade:quote_read；
 * - 对外信纸只使用抬头快照与客户信息，不输出成本、利润率、锁汇等内部字段；
 * - PDF 全部文本使用嵌入的 NotoSansSC，保证中英文一致，并按宽度测量自动换行。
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

import { getDefaultCompanyLetterhead, type CompanyLetterhead } from "@/lib/crm/letterheads";
import { websiteDisplay } from "@/lib/crm/website";
import { withUserContext, type UserContext } from "@/lib/db/user-context";
import { requireContextPermission } from "@/lib/permissions/server";
import { getObject } from "@/lib/storage/local";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 对外单据的抬头字段（快照优先，历史单据为空时使用默认抬头兜底） */
export interface QuoteDocumentLetterhead {
  companyName: string;
  address: string;
  website: string;
  /** 对外联系方式：来自报价单快照里选中的成员 */
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  logoKey: string | null;
  logoMime: string | null;
}

/** Bill To 展示字段：customer_info 优先，空字段回退客户 / 联系人档案 */
export interface QuoteDocumentCustomer {
  companyName: string;
  address: string;
  country: string;
  contactName: string;
  email: string;
  phone: string;
}

export interface QuoteDocumentItem {
  lineNo: number;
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
  cartonSpec: string;
  unit: string;
  unitPrice: string;
  qty: string;
  amount: string;
  remark: string;
}

/** 生成 PDF / XLSX 所需的完整快照（不含任何内部敏感字段） */
export interface QuoteDocumentData {
  id: string;
  code: string;
  status: string;
  approvalStatus: string;
  revisionNo: number;
  quoteDate: string;
  validUntil: string;
  currency: string;
  totalAmount: string;
  salesName: string;
  accountId: string;
  contactId: string;
  inquiryRef: string;
  brand: string;
  priceTerm: string;
  priceTermNote: string;
  paymentTerm: string;
  portLoading: string;
  portDestination: string;
  bankName: string;
  bankAccount: string;
  remark: string;
  /** 附加项：说明 + 金额（合计 = 小计 + 附加金额） */
  additionalLabel: string;
  additionalAmount: string;
  letterhead: QuoteDocumentLetterhead | null;
  customer: QuoteDocumentCustomer;
  items: QuoteDocumentItem[];
}

/** jsonb → 抬头快照；结构不完整时返回 null，交由默认抬头兜底 */
function mapLetterheadSnapshot(raw: unknown): QuoteDocumentLetterhead | null {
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
    website: text("website"),
    contactName: text("contactName"),
    contactEmail: text("contactEmail"),
    contactPhone: text("contactPhone"),
    logoKey: typeof source.logoKey === "string" && source.logoKey ? source.logoKey : null,
    logoMime: typeof source.logoMime === "string" && source.logoMime ? source.logoMime : null,
  };
}

function toLetterheadFallback(record: CompanyLetterhead): QuoteDocumentLetterhead {
  return {
    companyName: record.companyName,
    address: record.address,
    website: record.website,
    // 对外联系方式不再随抬头固定；历史单据无联系方式时留空
    contactName: "",
    contactEmail: "",
    contactPhone: "",
    logoKey: record.logoKey,
    logoMime: record.logoMime,
  };
}

/** jsonb 客户信息六字段，缺失一律空串 */
function mapCustomerInfo(raw: unknown): QuoteDocumentCustomer {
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

/**
 * 读取报价单对外文档数据。
 * 找不到、无权限时返回 null（调用方决定 404 / 错误卡片）。
 */
export async function loadQuoteDocumentData(
  context: UserContext,
  quoteId: string,
): Promise<QuoteDocumentData | null> {
  if (!UUID_PATTERN.test(quoteId)) {
    return null;
  }

  return await withUserContext(context, async (client) => {
    const header = await client.query<{
      id: string;
      code: string;
      status: string;
      revision_no: number;
      quote_date: string;
      valid_until: string | null;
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
      additional_label: string | null;
      additional_amount: string;
      inquiry_ref: string | null;
      brand: string | null;
      approval_status: string | null;
      department_id: string;
      sales_user_id: string | null;
      account_id: string;
      contact_id: string | null;
      letterhead_snapshot: Record<string, unknown> | null;
      customer_info: Record<string, unknown> | null;
      account_name: string | null;
      account_company: string | null;
      account_address: string | null;
      account_country: string | null;
      account_email: string | null;
      account_phone: string | null;
      contact_name: string | null;
      contact_email: string | null;
      contact_phone: string | null;
      contact_mobile: string | null;
      sales_name: string | null;
    }>(
      `select q.id, q.code, q.status, q.revision_no, q.quote_date::text as quote_date,
              q.valid_until::text as valid_until, q.currency,
              q.total_amount::text as total_amount, q.price_term, q.price_term_note,
              q.payment_term, q.port_loading, q.port_destination, q.bank_name,
              q.bank_account, q.remark, q.inquiry_ref, q.brand, q.approval_status,
              q.additional_label, q.additional_amount::text as additional_amount,
              q.department_id, q.sales_user_id, q.account_id, q.contact_id,
              q.letterhead_snapshot, q.customer_info,
              a.name as account_name, a.company_name as account_company,
              a.address as account_address, a.country as account_country,
              a.email as account_email, a.phone as account_phone,
              c.name as contact_name, c.email as contact_email,
              c.phone as contact_phone, c.mobile as contact_mobile,
              u.name as sales_name
         from quotes q
         left join crm_accounts a on a.id = q.account_id
         left join crm_contacts c on c.id = q.contact_id
         left join users u on u.id = q.sales_user_id
        where q.id = $1 and q.tenant_id = $2`,
      [quoteId, context.tenantId],
    );
    const row = header.rows[0];
    if (!row) {
      return null;
    }
    await requireContextPermission(client, context, "trade:quote_read", {
      kind: "quote",
      id: row.id,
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
      brand: string | null;
      lead_time: string | null;
      carton_spec: string | null;
      unit: string | null;
      unit_price: string;
      qty: string;
      amount: string;
      remark: string | null;
    }>(
      `select line_no, product_code, customer_sku, hs_code, name_cn, name_en, spec_cn,
              model, material, brand, lead_time, carton_spec, unit,
              unit_price::text as unit_price, qty::text as qty, amount::text as amount, remark
         from quote_items
        where quote_id = $1 and tenant_id = $2
        order by line_no`,
      [quoteId, context.tenantId],
    );

    // 抬头：单据快照优先；历史单据快照为空时回退当前默认抬头，都没有则留空
    const snapshot = mapLetterheadSnapshot(row.letterhead_snapshot);
    const letterhead =
      snapshot ??
      (await getDefaultCompanyLetterhead(client, context.tenantId).then((record) =>
        record ? toLetterheadFallback(record) : null,
      ));

    // 客户信息：customer_info 优先，空字段逐项回退客户 / 联系人档案
    const customerInfo = mapCustomerInfo(row.customer_info);
    const customer: QuoteDocumentCustomer = {
      companyName: customerInfo.companyName || row.account_company || row.account_name || "",
      address: customerInfo.address || row.account_address || "",
      country: customerInfo.country || row.account_country || "",
      contactName: customerInfo.contactName || row.contact_name || "",
      email: customerInfo.email || row.contact_email || "",
      phone: customerInfo.phone || row.contact_phone || row.contact_mobile || "",
    };

    return {
      id: row.id,
      code: row.code,
      status: row.status,
      approvalStatus: row.approval_status ?? "draft",
      revisionNo: row.revision_no,
      quoteDate: row.quote_date,
      validUntil: row.valid_until ?? "",
      currency: row.currency,
      totalAmount: row.total_amount,
      salesName: row.sales_name ?? "",
      accountId: row.account_id,
      contactId: row.contact_id ?? "",
      inquiryRef: row.inquiry_ref ?? "",
      brand: row.brand ?? "",
      priceTerm: row.price_term ?? "",
      priceTermNote: row.price_term_note ?? "",
      paymentTerm: row.payment_term ?? "",
      portLoading: row.port_loading ?? "",
      portDestination: row.port_destination ?? "",
      bankName: row.bank_name ?? "",
      bankAccount: row.bank_account ?? "",
      remark: row.remark ?? "",
      additionalLabel: row.additional_label ?? "",
      additionalAmount: row.additional_amount,
      letterhead,
      customer,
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
        brand: item.brand ?? "",
        leadTime: item.lead_time ?? "",
        cartonSpec: item.carton_spec ?? "",
        unit: item.unit ?? "",
        unitPrice: item.unit_price,
        qty: item.qty,
        amount: item.amount,
        remark: item.remark ?? "",
      })),
    } satisfies QuoteDocumentData;
  });
}

/* --------------------------------- 通用工具 -------------------------------- */

/** 金额：两位小数 + 千分位，非法值回落 0.00 */
function formatAmount(value: string | number): string {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed)
    ? parsed.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : "0.00";
}

/** 数值解析：非法值回落 0，用于小计与附加项求和 */
function toAmount(value: string | number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** 币种 + 金额，与打印页保持一致 */
function moneyText(value: string, currency: string): string {
  return `${currency} ${formatAmount(value)}`;
}

/** 文件名安全化：去掉空格与非法符号，保留中英文、数字与 ._- */
function safeFilenamePart(value: string, fallback: string): string {
  const cleaned = value
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}._-]+/gu, "")
    .slice(0, 60);
  return cleaned || fallback;
}

function quoteBaseFilename(data: QuoteDocumentData): string {
  const code = safeFilenamePart(data.code || "Draft", "Quotation");
  const customer = safeFilenamePart(data.customer.companyName || "", "");
  return customer ? `Quotation-${code}-${customer}` : `Quotation-${code}`;
}

export function quotePdfFilename(data: QuoteDocumentData): string {
  return `${quoteBaseFilename(data)}.pdf`;
}

export function quoteXlsxFilename(data: QuoteDocumentData): string {
  return `${quoteBaseFilename(data)}.xlsx`;
}

/** attachment 头：ASCII 兜底 + RFC 5987 UTF-8 文件名 */
export function quoteDownloadDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(filename).replace(/'/g, "%27");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/* ---------------------------------- PDF ---------------------------------- */

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 40;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
/** 正文最低基线：为页脚留出空间 */
const CONTENT_BOTTOM = MARGIN + 14;

const COLOR_DARK = rgb(0.11, 0.11, 0.13);
const COLOR_TEXT = rgb(0.25, 0.25, 0.28);
const COLOR_MUTED = rgb(0.45, 0.45, 0.48);
const COLOR_LINE = rgb(0.8, 0.8, 0.83);

/** 字体只在进程内读一次；dev 挂载 /app/assets，生产镜像已 COPY */
let quoteFontBytes: Uint8Array | null = null;

async function loadQuoteFontBytes(): Promise<Uint8Array> {
  if (!quoteFontBytes) {
    const fontPath = path.join(process.cwd(), "assets", "fonts", "NotoSansSC-Regular.otf");
    quoteFontBytes = new Uint8Array(await readFile(fontPath));
  }
  return quoteFontBytes;
}

interface TextLine {
  text: string;
  size: number;
  color: RGB;
}

type Align = "left" | "right" | "center";

/** 按字体实际宽度换行：优先在空格处断行，中文逐字断行 */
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
      const width = font.widthOfTextAtSize(candidate, size);
      if (width <= maxWidth || !current) {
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
  { label: "#", width: 24, align: "center" },
  { label: "Description", width: 245, align: "left" },
  { label: "Qty", width: 52, align: "right" },
  { label: "Unit", width: 44, align: "center" },
  { label: "Unit Price", width: 72, align: "right" },
  { label: "Amount", width: 78, align: "right" },
];

function columnLeft(index: number): number {
  let x = MARGIN;
  for (let i = 0; i < index; i += 1) {
    x += TABLE_COLUMNS[i].width;
  }
  return x;
}

/** 渲染 A4 英文版面报价单 PDF */
export async function renderQuotePdf(data: QuoteDocumentData): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(await loadQuoteFontBytes(), { subset: true });
  doc.setTitle(`Quotation ${data.code}`);
  doc.setAuthor(data.letterhead?.companyName || "");
  doc.setSubject("Quotation");

  const pages: PDFPage[] = [];
  const firstPage = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  pages.push(firstPage);
  let page: PDFPage = firstPage;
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

  /** 按行绘制块，返回绘制后的光标（下一行顶部基线以下的位置） */
  function drawLines(target: PDFPage, lines: TextLine[], x: number, width: number, startY: number): number {
    let cursor = startY;
    for (const line of lines) {
      const wrapped = wrapText(line.text, line.size, width, font);
      for (const part of wrapped) {
        cursor -= line.size;
        drawText(target, part, x, cursor, line.size, line.color);
        cursor -= line.size * 0.3;
      }
    }
    return cursor;
  }

  function ensureSpace(height: number): void {
    if (y - height < CONTENT_BOTTOM) {
      newPage();
    }
  }

  // 页眉：LOGO + 公司信息 + 右侧 QUOTATION 标题
  const letterhead = data.letterhead;
  const companyName = letterhead?.companyName || "";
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
      // webp / gif 等格式 pdf-lib 不支持，静默降级为文字抬头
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
  if (companyName) {
    drawText(page, companyName, textX, textY, 11.5, COLOR_DARK);
    textY -= 14;
  } else {
    textY -= 2;
  }
  if (letterhead?.address) {
    textY = drawLines(
      page,
      [{ text: letterhead.address, size: 7.5, color: COLOR_TEXT }],
      textX,
      leftWidth,
      textY,
    );
    textY -= 1;
  }
  const contactParts = [
    letterhead?.contactName ? `Contact: ${letterhead.contactName}` : "",
    letterhead?.contactPhone ? `Tel: ${letterhead.contactPhone}` : "",
    letterhead?.contactEmail ? `Email: ${letterhead.contactEmail}` : "",
  ].filter(Boolean);
  if (contactParts.length > 0) {
    textY = drawLines(
      page,
      [{ text: contactParts.join("   "), size: 7.5, color: COLOR_TEXT }],
      textX,
      leftWidth,
      textY,
    );
    textY -= 1;
  }
  const website = letterhead ? websiteDisplay(letterhead.website) : "";
  if (website) {
    textY = drawLines(
      page,
      [{ text: website, size: 7.5, color: COLOR_TEXT }],
      textX,
      leftWidth,
      textY,
    );
  }

  drawText(page, "QUOTATION", PAGE_WIDTH - MARGIN, headerTop - 16, 20, COLOR_DARK, "right", 220);
  drawText(
    page,
    data.code,
    PAGE_WIDTH - MARGIN,
    headerTop - 30,
    8.5,
    COLOR_MUTED,
    "right",
    220,
  );

  const headerBottom = Math.min(textY, headerTop - 34) - 8;
  y = headerBottom;
  page.drawLine({
    start: { x: MARGIN, y },
    end: { x: MARGIN + CONTENT_WIDTH, y },
    thickness: 1,
    color: COLOR_DARK,
  });
  y -= 14;

  // 信息区：左侧 Bill To，右侧单据基础信息
  const infoTop = y;
  const billToLines: TextLine[] = [{ text: "BILL TO", size: 7, color: COLOR_MUTED }];
  billToLines.push({
    text: data.customer.companyName || "—",
    size: 9.5,
    color: COLOR_DARK,
  });
  if (data.customer.address) {
    billToLines.push({ text: data.customer.address, size: 7.5, color: COLOR_TEXT });
  }
  if (data.customer.country) {
    billToLines.push({ text: data.customer.country, size: 7.5, color: COLOR_TEXT });
  }
  if (data.customer.contactName) {
    billToLines.push({ text: `Attn: ${data.customer.contactName}`, size: 7.5, color: COLOR_TEXT });
  }
  if (data.customer.email) {
    billToLines.push({ text: `Email: ${data.customer.email}`, size: 7.5, color: COLOR_TEXT });
  }
  if (data.customer.phone) {
    billToLines.push({ text: `Tel: ${data.customer.phone}`, size: 7.5, color: COLOR_TEXT });
  }
  const billToBottom = drawLines(page, billToLines, MARGIN, 260, infoTop);

  const infoRows = [
    { label: "Quote No.", value: data.code },
    { label: "Date", value: data.quoteDate },
    { label: "Valid Until", value: data.validUntil || "—" },
    { label: "Currency", value: data.currency },
    { label: "Sales", value: data.salesName || "—" },
  ];
  const infoX = PAGE_WIDTH - MARGIN - 220;
  let infoY = infoTop;
  for (const row of infoRows) {
    infoY -= 9;
    drawText(page, row.label, infoX, infoY, 7.5, COLOR_MUTED, "left", 80);
    drawText(page, row.value, infoX + 80, infoY, 7.5, COLOR_DARK, "right", 140);
    infoY -= 4;
  }

  y = Math.min(billToBottom, infoY) - 8;
  page.drawLine({
    start: { x: MARGIN, y },
    end: { x: MARGIN + CONTENT_WIDTH, y },
    thickness: 0.6,
    color: COLOR_LINE,
  });
  y -= 4;

  // 明细表：表头在换页时重复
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
    page.drawLine({
      start: { x: MARGIN, y },
      end: { x: MARGIN + CONTENT_WIDTH, y },
      thickness: 0.6,
      color: COLOR_LINE,
    });
  }

  ensureSpace(60);
  drawTableHeader();

  if (data.items.length === 0) {
    ensureSpace(24);
    drawText(page, "No items.", MARGIN, y - 12, 7.5, COLOR_MUTED);
    y -= 24;
  }

  for (const item of data.items) {
    const descLines: TextLine[] = [
      { text: item.nameEn || item.nameCn || "—", size: 7.5, color: COLOR_DARK },
    ];
    const metaParts = [
      item.specCn,
      item.customerSku ? `SKU ${item.customerSku}` : "",
      item.model ? `Model ${item.model}` : "",
      item.hsCode ? `HS ${item.hsCode}` : "",
      item.material,
      item.cartonSpec ? `Packing ${item.cartonSpec}` : "",
      item.leadTime ? `Lead time ${item.leadTime}` : "",
    ].filter(Boolean);
    if (metaParts.length > 0) {
      descLines.push({ text: metaParts.join(" / "), size: 6.5, color: COLOR_MUTED });
    }
    if (item.remark) {
      descLines.push({ text: item.remark, size: 6.5, color: COLOR_MUTED });
    }

    // 先算行高，再判断是否需要换页
    const descWidth = TABLE_COLUMNS[1].width - 6;
    let descHeight = 0;
    const wrappedDesc = descLines.map((line) => {
      const parts = wrapText(line.text, line.size, descWidth, font);
      descHeight += parts.length * line.size * 1.3;
      return { parts, line };
    });
    const rowHeight = Math.max(16, descHeight + 8);

    if (y - rowHeight < CONTENT_BOTTOM) {
      newPage();
      drawTableHeader();
    }

    const rowTop = y;
    let cursor = rowTop - 4;
    for (const entry of wrappedDesc) {
      for (const part of entry.parts) {
        cursor -= entry.line.size;
        drawText(page, part, columnLeft(1) + 3, cursor, entry.line.size, entry.line.color);
        cursor -= entry.line.size * 0.3;
      }
    }

    const valueBaseline = rowTop - 11;
    drawText(
      page,
      String(item.lineNo),
      columnLeft(0) + 3,
      valueBaseline,
      7,
      COLOR_MUTED,
      "center",
      TABLE_COLUMNS[0].width - 6,
    );
    drawText(
      page,
      item.qty,
      columnLeft(2) + 3,
      valueBaseline,
      7.5,
      COLOR_TEXT,
      "right",
      TABLE_COLUMNS[2].width - 6,
    );
    drawText(
      page,
      item.unit || "—",
      columnLeft(3) + 3,
      valueBaseline,
      7.5,
      COLOR_TEXT,
      "center",
      TABLE_COLUMNS[3].width - 6,
    );
    drawText(
      page,
      formatAmount(item.unitPrice),
      columnLeft(4) + 3,
      valueBaseline,
      7.5,
      COLOR_TEXT,
      "right",
      TABLE_COLUMNS[4].width - 6,
    );
    drawText(
      page,
      formatAmount(item.amount),
      columnLeft(5) + 3,
      valueBaseline,
      7.5,
      COLOR_DARK,
      "right",
      TABLE_COLUMNS[5].width - 6,
    );

    y = rowTop - rowHeight;
    page.drawLine({
      start: { x: MARGIN, y },
      end: { x: MARGIN + CONTENT_WIDTH, y },
      thickness: 0.4,
      color: COLOR_LINE,
    });
  }

  // 汇总：小计 / 附加项（可选）/ 合计
  const subtotalValue = data.items.reduce((sum, item) => sum + toAmount(item.amount), 0);
  const additionalValue = toAmount(data.additionalAmount);
  const summaryRows: Array<{ label: string; value: string; strong: boolean }> = [
    { label: "Subtotal", value: moneyText(String(subtotalValue), data.currency), strong: false },
  ];
  if (additionalValue !== 0) {
    summaryRows.push({
      label: data.additionalLabel ? `Additional (${data.additionalLabel})` : "Additional Charges",
      value: moneyText(String(additionalValue), data.currency),
      strong: false,
    });
  }
  summaryRows.push({
    label: "Total",
    value: moneyText(data.totalAmount, data.currency),
    strong: true,
  });

  let summaryHeight = 14;
  for (const row of summaryRows) {
    summaryHeight += row.strong ? 16 : 12;
  }
  if (y - summaryHeight < CONTENT_BOTTOM) {
    newPage();
  }
  const totalTop = y;
  page.drawLine({
    start: { x: MARGIN, y: totalTop },
    end: { x: MARGIN + CONTENT_WIDTH, y: totalTop },
    thickness: 0.8,
    color: COLOR_LINE,
  });
  let summaryCursor = totalTop;
  for (const row of summaryRows) {
    summaryCursor -= row.strong ? 16 : 12;
    drawText(
      page,
      row.label,
      columnLeft(3) + 3,
      summaryCursor,
      row.strong ? 9 : 7.5,
      row.strong ? COLOR_DARK : COLOR_TEXT,
      "right",
      TABLE_COLUMNS[3].width + TABLE_COLUMNS[4].width - 6,
    );
    drawText(
      page,
      row.value,
      columnLeft(5) + 3,
      summaryCursor,
      row.strong ? 9 : 7.5,
      row.strong ? COLOR_DARK : COLOR_TEXT,
      "right",
      TABLE_COLUMNS[5].width - 6,
    );
  }
  page.drawLine({
    start: { x: MARGIN, y: summaryCursor - 5 },
    end: { x: MARGIN + CONTENT_WIDTH, y: summaryCursor - 5 },
    thickness: 1,
    color: COLOR_DARK,
  });
  y = summaryCursor - 12;

  // 条款
  const terms = [
    {
      label: "Trade Terms",
      value: [data.priceTerm, data.priceTermNote].filter(Boolean).join(" · "),
    },
    { label: "Payment Terms", value: data.paymentTerm },
    { label: "Port of Loading", value: data.portLoading },
    { label: "Port of Destination", value: data.portDestination },
    { label: "Validity", value: data.validUntil },
    { label: "Bank Information", value: [data.bankName, data.bankAccount].filter(Boolean).join(" · ") },
    { label: "Remarks", value: data.remark },
  ].filter((term) => term.value);

  if (terms.length > 0) {
    y -= 18;
    ensureSpace(20);
    drawText(page, "TERMS & CONDITIONS", MARGIN, y, 7.5, COLOR_MUTED);
    y -= 6;
    for (const term of terms) {
      const valueLines = wrapText(term.value, 7.5, CONTENT_WIDTH - 116, font);
      const blockHeight = Math.max(14, valueLines.length * 7.5 * 1.32 + 4);
      ensureSpace(blockHeight);
      let cursor = y;
      cursor -= 7.5;
      drawText(page, `${term.label}`, MARGIN, cursor, 7.5, COLOR_MUTED);
      for (const line of valueLines) {
        drawText(page, line, MARGIN + 116, cursor, 7.5, COLOR_TEXT);
        cursor -= 7.5 * 1.32;
      }
      y = Math.min(y - blockHeight, cursor);
    }
  }

  // 页脚：固定英文说明 + 页码
  const footerText =
    "This quotation is system generated. Amounts are subject to written confirmation by both parties.";
  pages.forEach((target, index) => {
    const baseline = MARGIN - 14;
    target.drawLine({
      start: { x: MARGIN, y: baseline + 8 },
      end: { x: MARGIN + CONTENT_WIDTH, y: baseline + 8 },
      thickness: 0.4,
      color: COLOR_LINE,
    });
    drawText(target, footerText, MARGIN, baseline, 6.5, COLOR_MUTED);
    drawText(
      target,
      `Page ${index + 1} of ${pages.length}`,
      PAGE_WIDTH - MARGIN - 90,
      baseline,
      6.5,
      COLOR_MUTED,
      "right",
      90,
    );
  });

  return await doc.save();
}

/* --------------------------------- XLSX ---------------------------------- */

function numericCellValue(value: string): number | string {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : value;
}

/** 生成单 sheet 的 Excel 报价单 */
export async function renderQuoteXlsx(data: QuoteDocumentData): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "JXF-AI";
  workbook.created = new Date();
  const sheet = workbook.addWorksheet("Quotation", {
    views: [{ showGridLines: false }],
    pageSetup: { paperSize: 9, orientation: "portrait", fitToPage: true, fitToWidth: 1 },
  });
  sheet.columns = [
    { key: "no", width: 6 },
    { key: "desc", width: 46 },
    { key: "qty", width: 10 },
    { key: "unit", width: 9 },
    { key: "price", width: 15 },
    { key: "amount", width: 17 },
  ];

  const mergeRow = (rowNumber: number) => {
    sheet.mergeCells(`A${rowNumber}:F${rowNumber}`);
  };

  // 标题
  const titleRow = sheet.addRow(["QUOTATION"]);
  mergeRow(titleRow.number);
  titleRow.height = 30;
  titleRow.getCell(1).font = { size: 18, bold: true, color: { argb: "FF1D1D1F" } };
  titleRow.getCell(1).alignment = { horizontal: "center", vertical: "middle" };

  sheet.addRow([]);

  // 抬头信息
  const letterhead = data.letterhead;
  if (letterhead?.companyName) {
    const row = sheet.addRow([letterhead.companyName]);
    row.getCell(1).font = { size: 12, bold: true };
    row.height = 18;
  }
  const letterheadLines = [
    letterhead?.address,
    [
      letterhead?.contactName ? `Contact: ${letterhead.contactName}` : "",
      letterhead?.contactPhone ? `Tel: ${letterhead.contactPhone}` : "",
      letterhead?.contactEmail ? `Email: ${letterhead.contactEmail}` : "",
    ]
      .filter(Boolean)
      .join("   "),
    letterhead ? websiteDisplay(letterhead.website) : "",
  ].filter((line): line is string => Boolean(line));
  for (const line of letterheadLines) {
    const row = sheet.addRow([line]);
    row.getCell(1).font = { size: 9, color: { argb: "FF55555A" } };
  }

  sheet.addRow([]);

  // 基础信息
  const infoRows: Array<[string, string]> = [
    ["Quote No.", data.code],
    ["Date", data.quoteDate],
    ["Valid Until", data.validUntil || "—"],
    ["Currency", data.currency],
    ["Sales", data.salesName || "—"],
  ];
  for (const [label, value] of infoRows) {
    const row = sheet.addRow([label, value]);
    row.getCell(1).font = { bold: true, size: 9 };
    row.getCell(2).font = { size: 9 };
  }

  sheet.addRow([]);

  // Bill To
  const billToHeader = sheet.addRow(["BILL TO"]);
  billToHeader.getCell(1).font = { bold: true, size: 9, color: { argb: "FF55555A" } };
  const billToRows = [
    data.customer.companyName || "—",
    data.customer.address,
    data.customer.country,
    data.customer.contactName ? `Attn: ${data.customer.contactName}` : "",
    data.customer.email ? `Email: ${data.customer.email}` : "",
    data.customer.phone ? `Tel: ${data.customer.phone}` : "",
  ].filter((line): line is string => Boolean(line));
  billToRows.forEach((line, index) => {
    const row = sheet.addRow([line]);
    row.getCell(1).font = { size: index === 0 ? 11 : 9, bold: index === 0 };
  });

  sheet.addRow([]);

  // 明细表头
  const headerRow = sheet.addRow(["#", "Description", "Qty", "Unit", "Unit Price", "Amount"]);
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, size: 9 };
    cell.alignment = { vertical: "middle", horizontal: "center" };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF3F3F5" } };
    cell.border = {
      top: { style: "thin", color: { argb: "FFD9D9DE" } },
      bottom: { style: "thin", color: { argb: "FFD9D9DE" } },
    };
  });

  for (const item of data.items) {
    const descriptionParts = [item.nameEn || item.nameCn || "—"];
    const metaParts = [
      item.specCn,
      item.customerSku ? `SKU ${item.customerSku}` : "",
      item.model ? `Model ${item.model}` : "",
      item.hsCode ? `HS ${item.hsCode}` : "",
      item.material,
      item.cartonSpec ? `Packing ${item.cartonSpec}` : "",
      item.leadTime ? `Lead time ${item.leadTime}` : "",
    ].filter(Boolean);
    if (metaParts.length > 0) {
      descriptionParts.push(metaParts.join(" / "));
    }
    if (item.remark) {
      descriptionParts.push(item.remark);
    }
    const row = sheet.addRow([
      item.lineNo,
      descriptionParts.join("\n"),
      numericCellValue(item.qty),
      item.unit || "—",
      numericCellValue(item.unitPrice),
      numericCellValue(item.amount),
    ]);
    row.getCell(1).alignment = { horizontal: "center", vertical: "top" };
    row.getCell(2).alignment = { wrapText: true, vertical: "top" };
    row.getCell(3).alignment = { horizontal: "right", vertical: "top" };
    row.getCell(4).alignment = { horizontal: "center", vertical: "top" };
    row.getCell(5).alignment = { horizontal: "right", vertical: "top" };
    row.getCell(6).alignment = { horizontal: "right", vertical: "top" };
    row.getCell(3).numFmt = "#,##0.###";
    row.getCell(5).numFmt = "#,##0.00";
    row.getCell(6).numFmt = "#,##0.00";
    row.eachCell((cell) => {
      cell.font = { size: 9 };
      cell.border = { bottom: { style: "hair", color: { argb: "FFE5E5E8" } } };
    });
  }

  // 汇总：小计 / 附加项（可选）/ 合计
  const subtotalValue = data.items.reduce((sum, item) => sum + toAmount(item.amount), 0);
  const additionalValue = toAmount(data.additionalAmount);

  const subtotalRow = sheet.addRow([
    "",
    "",
    "",
    "",
    "Subtotal",
    numericCellValue(String(subtotalValue)),
  ]);
  subtotalRow.getCell(5).alignment = { horizontal: "right" };
  subtotalRow.getCell(6).alignment = { horizontal: "right" };
  subtotalRow.getCell(6).numFmt = "#,##0.00";
  subtotalRow.getCell(5).font = { size: 9 };
  subtotalRow.getCell(6).font = { size: 9 };

  if (additionalValue !== 0) {
    const additionalRow = sheet.addRow([
      "",
      "",
      "",
      "",
      data.additionalLabel ? `Additional (${data.additionalLabel})` : "Additional Charges",
      numericCellValue(String(additionalValue)),
    ]);
    additionalRow.getCell(5).alignment = { horizontal: "right" };
    additionalRow.getCell(6).alignment = { horizontal: "right" };
    additionalRow.getCell(6).numFmt = "#,##0.00";
    additionalRow.getCell(5).font = { size: 9 };
    additionalRow.getCell(6).font = { size: 9 };
  }

  const totalRow = sheet.addRow(["", "", "", "", "Total", numericCellValue(data.totalAmount)]);
  totalRow.getCell(5).font = { bold: true, size: 10 };
  totalRow.getCell(5).alignment = { horizontal: "right" };
  totalRow.getCell(6).font = { bold: true, size: 10 };
  totalRow.getCell(6).alignment = { horizontal: "right" };
  totalRow.getCell(6).numFmt = "#,##0.00";
  totalRow.getCell(5).border = { top: { style: "medium", color: { argb: "FF1D1D1F" } } };
  totalRow.getCell(6).border = { top: { style: "medium", color: { argb: "FF1D1D1F" } } };

  sheet.addRow([]);

  // 条款
  const terms: Array<{ label: string; value: string }> = [
    {
      label: "Trade Terms",
      value: [data.priceTerm, data.priceTermNote].filter(Boolean).join(" · "),
    },
    { label: "Payment Terms", value: data.paymentTerm },
    { label: "Port of Loading", value: data.portLoading },
    { label: "Port of Destination", value: data.portDestination },
    { label: "Validity", value: data.validUntil },
    { label: "Bank Information", value: [data.bankName, data.bankAccount].filter(Boolean).join(" · ") },
    { label: "Remarks", value: data.remark },
  ].filter((term) => term.value);

  if (terms.length > 0) {
    const termsHeader = sheet.addRow(["TERMS & CONDITIONS"]);
    termsHeader.getCell(1).font = { bold: true, size: 9, color: { argb: "FF55555A" } };
    for (const term of terms) {
      const row = sheet.addRow([term.label, term.value]);
      row.getCell(1).font = { bold: true, size: 9 };
      row.getCell(2).font = { size: 9 };
      row.getCell(2).alignment = { wrapText: true, vertical: "top" };
    }
  }

  sheet.addRow([]);
  const footer = sheet.addRow([
    "This quotation is system generated. Amounts are subject to written confirmation by both parties.",
  ]);
  footer.getCell(1).font = { size: 8, color: { argb: "FF8A8A8F" } };

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer);
}
