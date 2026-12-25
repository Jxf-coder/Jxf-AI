/**
 * 报价单对外文档（PDF / XLSX）的取数与渲染。
 *
 * 设计要点：
 * - 仅服务端使用：读写数据库取上下文、读本地字体与 LOGO、生成二进制；
 * - 取数必须在调用方传入的 `withUserContext` 事务内串行 await，权限统一走 trade:quote_read；
 * - 对外信纸只使用抬头快照与客户信息，不输出成本、利润率、锁汇等内部字段；
 * - PDF 全部文本使用嵌入的 HarmonyOS Sans SC，保证中英文一致，并按宽度测量自动换行。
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
import {
  englishCountryName,
  formatInputNumber,
  formatMoneyValue,
  moneyText as outwardMoney,
  specWithUnit,
  stripBankDetailsFromRemark,
} from "@/lib/crm/outward-format";
import {
  firstTierPrice,
  normalizeQuoteTiers,
  tierRangeLabel,
  type QuotePriceTier,
} from "@/lib/crm/quote-tiers";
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
  color: string;
  moqQty: string;
  priceTiers: QuotePriceTier[];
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
    // 对外单据优先英文地址，未维护时回退中文地址
    address: text("addressEn") || text("address"),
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
    address: record.addressEn || record.address,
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
      account_company_en: string | null;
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
              a.company_name_en as account_company_en,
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
      color: string | null;
      moq_qty: string | null;
      price_tiers: unknown;
      unit_price: string;
      qty: string;
      amount: string;
      remark: string | null;
    }>(
      `select line_no, product_code, customer_sku, hs_code, name_cn, name_en, spec_cn,
              model, material, brand, lead_time, carton_spec, unit,
              color, moq_qty::text as moq_qty, price_tiers,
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

    // 客户信息：customer_info 优先，空字段逐项回退客户 / 联系人档案；客户名优先「客户名字」
    const customerInfo = mapCustomerInfo(row.customer_info);
    const customer: QuoteDocumentCustomer = {
      companyName:
        customerInfo.companyName ||
        row.account_company_en ||
        row.account_company ||
        row.account_name ||
        "",
      address: customerInfo.address || row.account_address || "",
      country: englishCountryName(customerInfo.country || row.account_country || ""),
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
        color: item.color ?? "",
        moqQty: item.moq_qty ?? "",
        priceTiers: normalizeQuoteTiers(item.price_tiers),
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
    // HarmonyOS Sans SC 为 TrueType 轮廓，subset 后中文不会丢字形；
    // 使用须遵守 assets/fonts/HarmonyOS_Sans_SC_LICENSE.txt。
    const fontPath = path.join(process.cwd(), "assets", "fonts", "HarmonyOS_Sans_SC_Regular.ttf");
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
  /** 续页页眉：首屏页眉绘制完成后赋值，后续每页重复公司信息与单据标题 */
  let paintRunningHeader: ((target: PDFPage) => void) | null = null;
  const RUNNING_HEADER_HEIGHT = 34;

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

  drawText(page, "QUOTATION", PAGE_WIDTH - MARGIN - 220, headerTop - 16, 20, COLOR_DARK, "right", 220);
  drawText(
    page,
    data.code,
    PAGE_WIDTH - MARGIN - 220,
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

  // 续页页眉：每页重复公司信息 + QUOTATION / 报价单号，避免第 2 页起只剩正文
  paintRunningHeader = (target) => {
    const top = PAGE_HEIGHT - MARGIN;
    drawText(target, companyName || "—", MARGIN, top - 10, 10, COLOR_DARK);
    const subParts = [
      letterhead?.address ?? "",
      contactParts.join("  ·  "),
      website,
    ].filter(Boolean);
    if (subParts.length > 0) {
      const subLine = wrapText(subParts.join("  ·  "), 6.6, 340, font)[0] ?? "";
      drawText(target, subLine, MARGIN, top - 20, 6.6, COLOR_TEXT);
    }
    drawText(target, "QUOTATION", PAGE_WIDTH - MARGIN - 220, top - 10, 10, COLOR_DARK, "right", 220);
    drawText(target, data.code, PAGE_WIDTH - MARGIN - 220, top - 20, 6.8, COLOR_MUTED, "right", 220);
    target.drawLine({
      start: { x: MARGIN, y: top - 27 },
      end: { x: MARGIN + CONTENT_WIDTH, y: top - 27 },
      thickness: 0.6,
      color: COLOR_LINE,
    });
  };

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

  // 明细表：整列无内容的列自动隐藏（所有明细都没有数量区间时只保留单价列），表头在换页时重复
  const showRangeColumn = data.items.some((item) => {
    const tiers = item.priceTiers.filter((tier) => tier.minQty || tier.unitPrice);
    if (tiers.length > 0) {
      return tiers.some((tier) => tier.minQty);
    }
    return Boolean(item.moqQty || item.qty);
  });
  const infoWidth = showRangeColumn ? 300 : 340;
  const priceWidth = showRangeColumn ? 80 : 140;
  const columns: TableColumn[] = [
    { label: "#", width: 24, align: "center" },
    { label: "PRODUCT INFORMATION", width: infoWidth, align: "left" },
    ...(showRangeColumn
      ? [{ label: "QUANTITY RANGE", width: 110, align: "right" as const }]
      : []),
    { label: "UNIT PRICE", width: priceWidth, align: "right" },
  ];
  const columnLeft = (index: number) => {
    let x = MARGIN;
    for (let i = 0; i < index; i += 1) {
      x += columns[i].width;
    }
    return x;
  };
  const priceColumnIndex = columns.length - 1;

  function drawTableHeader(): void {
    const headerSize = 7;
    const headerLineHeight = 8.2;
    const wrappedHeaders = columns.map((column) =>
      wrapText(column.label, headerSize, column.width - 6, font),
    );
    const maxLines = Math.max(...wrappedHeaders.map((lines) => lines.length), 1);
    const headerHeight = Math.max(17, maxLines * headerLineHeight + 6);
    page.drawRectangle({
      x: MARGIN,
      y: y - headerHeight,
      width: CONTENT_WIDTH,
      height: headerHeight,
      color: rgb(0.955, 0.955, 0.965),
    });
    wrappedHeaders.forEach((lines, index) => {
      const column = columns[index];
      const firstBaseline = y - 4 - headerSize;
      lines.forEach((line, lineIndex) => {
        drawText(
          page,
          line,
          columnLeft(index) + 3,
          firstBaseline - lineIndex * headerLineHeight,
          headerSize,
          COLOR_DARK,
          column.align,
          column.width - 6,
        );
      });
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
    const tiers = item.priceTiers.filter((tier) => tier.minQty || tier.unitPrice);
    const displayTiers =
      tiers.length > 0
        ? tiers
        : [{ minQty: item.moqQty || item.qty || "", maxQty: "", unitPrice: item.unitPrice }];
    const descLines: TextLine[] = [
      { text: item.nameEn || item.productCode || "—", size: 7.5, color: COLOR_DARK },
    ];
    const moqDisplay = formatInputNumber(item.moqQty || tiers[0]?.minQty || "");
    const metaParts = [
      specWithUnit(item.specCn, item.unit),
      item.customerSku ? `SKU ${item.customerSku}` : "",
      item.hsCode ? `HS Code ${item.hsCode}` : "",
      item.color ? `Colour ${item.color}` : "",
      moqDisplay ? `MOQ ${moqDisplay}${item.unit ? ` ${item.unit}` : ""}` : "",
      item.cartonSpec ? `Packing ${item.cartonSpec}` : "",
      item.leadTime ? `Lead time ${item.leadTime}` : "",
    ].filter(Boolean);
    if (metaParts.length > 0) {
      descLines.push({ text: metaParts.join(" / "), size: 6.5, color: COLOR_MUTED });
    }
    if (item.remark) {
      descLines.push({ text: item.remark, size: 6.5, color: COLOR_MUTED });
    }

    const descWidth = columns[1].width - 6;
    let descHeight = 0;
    const wrappedDesc = descLines.map((line) => {
      const parts = wrapText(line.text, line.size, descWidth, font);
      descHeight += parts.length * line.size * 1.3;
      return { parts, line };
    });
    const tierHeight = displayTiers.length * 10 + 4;
    const rowHeight = Math.max(18, descHeight + 8, tierHeight);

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

    drawText(
      page,
      String(item.lineNo),
      columnLeft(0) + 3,
      rowTop - 11,
      7,
      COLOR_MUTED,
      "center",
      columns[0].width - 6,
    );

    displayTiers.forEach((tier, tierIndex) => {
      const baseline = rowTop - 11 - tierIndex * 10;
      if (showRangeColumn) {
        const range = tier.minQty ? tierRangeLabel(tier, item.unit) : "Unit Price";
        drawText(
          page,
          range,
          columnLeft(2) + 3,
          baseline,
          7,
          COLOR_TEXT,
          "right",
          columns[2].width - 6,
        );
      }
      drawText(
        page,
        `${data.currency} ${formatMoneyValue(firstTierPrice([tier], tier.unitPrice))}`,
        columnLeft(priceColumnIndex) + 3,
        baseline,
        7,
        COLOR_DARK,
        "right",
        columns[priceColumnIndex].width - 6,
      );
    });

    y = rowTop - rowHeight;
    page.drawLine({
      start: { x: MARGIN, y },
      end: { x: MARGIN + CONTENT_WIDTH, y },
      thickness: 0.4,
      color: COLOR_LINE,
    });
  }

  y -= 8;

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
    { label: "Remarks", value: stripBankDetailsFromRemark(data.remark) },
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

  // 页脚：只保留页码，不再输出「系统生成」声明
  pages.forEach((target, index) => {
    const baseline = MARGIN - 14;
    target.drawLine({
      start: { x: MARGIN, y: baseline + 8 },
      end: { x: MARGIN + CONTENT_WIDTH, y: baseline + 8 },
      thickness: 0.4,
      color: COLOR_LINE,
    });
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

/** 生成与 PDF 预览同版式的 Excel 报价单（单 sheet，A4 纵向） */
export async function renderQuoteXlsx(data: QuoteDocumentData): Promise<Uint8Array> {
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

  const workbook = new ExcelJS.Workbook();
  workbook.creator = data.letterhead?.companyName || "JXF-AI";
  workbook.created = new Date();

  // 明细整列无内容时与 PDF 一致：隐藏 QUANTITY RANGE 列，产品信息列占用剩余宽度
  const showRangeColumn = data.items.some((item) => {
    const tiers = item.priceTiers.filter((tier) => tier.minQty || tier.unitPrice);
    if (tiers.length > 0) {
      return tiers.some((tier) => tier.minQty);
    }
    return Boolean(item.moqQty || item.qty);
  });
  const colCount = showRangeColumn ? 4 : 3;
  const priceCol = colCount;
  const lastCol = colCount;
  const colLetter = (index: number) => String.fromCharCode(64 + index);

  const sheet = workbook.addWorksheet("Quotation", {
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
    headerFooter: { oddFooter: "&RPage &P of &N" },
  });
  const descWidth = showRangeColumn ? 46 : 68;
  const totalWidth = 8 + descWidth + (showRangeColumn ? 22 : 0) + 24;
  // 合并单元格不会自动撑高行，按字符显示宽度估算换行数显式设置行高
  const displayWidth = (text: string) =>
    [...text].reduce((sum, ch) => sum + (ch.charCodeAt(0) > 255 ? 2 : 1), 0);
  const wrappedLines = (text: string, widthChars: number) =>
    text
      .split("\n")
      .reduce((sum, line) => sum + Math.max(1, Math.ceil(displayWidth(line) / Math.max(6, widthChars))), 0);
  const rowHeightFor = (text: string, widthChars: number, lineHeight = 12, minHeight = 15) =>
    Math.max(minHeight, wrappedLines(text, widthChars * 0.95) * lineHeight + 4);

  sheet.columns = [
    { width: 8 },
    { width: descWidth },
    ...(showRangeColumn ? [{ width: 22 }] : []),
    { width: 24 },
  ];

  const mergeCells = (rowNumber: number, from: number, to: number) => {
    if (to > from) {
      sheet.mergeCells(`${colLetter(from)}${rowNumber}:${colLetter(to)}${rowNumber}`);
    }
  };
  const mergeAll = (rowNumber: number) => mergeCells(rowNumber, 1, lastCol);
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

  // LOGO：PNG/JPG 嵌入；其它格式或读取失败时静默降级为文字抬头
  let logoId: number | null = null;
  if (data.letterhead?.logoKey) {
    try {
      const object = await getObject(data.letterhead.logoKey);
      const mime = (data.letterhead.logoMime || object.contentType || "").toLowerCase();
      const extension = mime.includes("png") ? "png" : mime.includes("jpeg") || mime.includes("jpg") ? "jpeg" : null;
      if (extension) {
        logoId = workbook.addImage({
          base64: Buffer.from(object.body).toString("base64"),
          extension,
        });
      }
    } catch {
      logoId = null;
    }
  }

  const letterhead = data.letterhead;
  let rowIndex = 1;

  // 页眉：左侧公司信息与联系方式，右侧 QUOTATION 与报价单号
  const headerRow = sheet.getRow(rowIndex);
  headerRow.height = logoId !== null ? 42 : 20;
  headerRow.getCell(2).value = letterhead?.companyName || "";
  headerRow.getCell(2).font = { name: FONT, size: 12, bold: true, color: { argb: DARK } };
  headerRow.getCell(priceCol).value = "QUOTATION";
  headerRow.getCell(priceCol).font = { name: FONT, size: 15, bold: true, color: { argb: DARK } };
  headerRow.getCell(priceCol).alignment = { horizontal: "right", vertical: "middle" };
  if (logoId !== null) {
    sheet.addImage(logoId, { tl: { col: 0, row: 0 }, ext: { width: 56, height: 34 } });
  }
  rowIndex += 1;

  const addressRow = sheet.getRow(rowIndex);
  addressRow.height = 24;
  addressRow.getCell(2).value = letterhead?.address || "";
  addressRow.getCell(2).font = { name: FONT, size: 8, color: { argb: TEXT } };
  addressRow.getCell(2).alignment = { wrapText: true, vertical: "top" };
  addressRow.getCell(priceCol).value = data.code;
  addressRow.getCell(priceCol).font = { name: FONT, size: 8.5, color: { argb: MUTED } };
  addressRow.getCell(priceCol).alignment = { horizontal: "right", vertical: "top" };
  rowIndex += 1;

  const contactParts = [
    letterhead?.contactName ? `Contact: ${letterhead.contactName}` : "",
    letterhead?.contactPhone ? `Tel: ${letterhead.contactPhone}` : "",
    letterhead?.contactEmail ? `Email: ${letterhead.contactEmail}` : "",
  ].filter(Boolean);
  const contactRow = sheet.getRow(rowIndex);
  contactRow.getCell(2).value = contactParts.join("   ");
  contactRow.getCell(2).font = { name: FONT, size: 8, color: { argb: TEXT } };
  rowIndex += 1;

  const websiteRow = sheet.getRow(rowIndex);
  websiteRow.getCell(2).value = letterhead ? websiteDisplay(letterhead.website) : "";
  websiteRow.getCell(2).font = { name: FONT, size: 8, color: { argb: TEXT } };
  rowIndex += 1;

  const headerLine = sheet.getRow(rowIndex);
  headerLine.height = 5;
  for (let col = 1; col <= lastCol; col += 1) {
    headerLine.getCell(col).border = { bottom: { style: "thin", color: { argb: DARK } } };
  }
  rowIndex += 1;

  // 信息区：左侧 BILL TO，右侧基础信息
  const billToLines: Array<{ text: string; bold?: boolean; muted?: boolean; size?: number }> = [
    { text: "BILL TO", bold: true, muted: true, size: 8 },
    { text: data.customer.companyName || "—", bold: true, size: 10.5 },
  ];
  if (data.customer.address) billToLines.push({ text: data.customer.address });
  if (data.customer.country) billToLines.push({ text: data.customer.country });
  if (data.customer.contactName) billToLines.push({ text: `Attn: ${data.customer.contactName}` });
  if (data.customer.email) billToLines.push({ text: `Email: ${data.customer.email}` });
  if (data.customer.phone) billToLines.push({ text: `Tel: ${data.customer.phone}` });

  const infoRows: Array<[string, string]> = [
    ["Quote No.", data.code],
    ["Date", data.quoteDate],
    ["Valid Until", data.validUntil || "—"],
    ["Currency", data.currency],
    ["Sales", data.salesName || "—"],
  ];
  const infoCount = Math.max(billToLines.length, infoRows.length);
  for (let i = 0; i < infoCount; i += 1) {
    const row = sheet.getRow(rowIndex + i);
    const billLine = billToLines[i];
    if (billLine) {
      const cell = row.getCell(2);
      cell.value = billLine.text;
      cell.font = {
        name: FONT,
        size: billLine.size ?? 8.5,
        bold: billLine.bold,
        color: { argb: billLine.muted ? MUTED : DARK },
      };
      cell.alignment = { wrapText: true, vertical: "top" };
      row.height = rowHeightFor(billLine.text, descWidth, 11.5);
    }
    const info = infoRows[i];
    if (info) {
      const cell = row.getCell(priceCol);
      cell.value = richText([
        { text: `${info[0]}: `, bold: true, muted: true, size: 8 },
        { text: info[1] },
      ]);
      cell.alignment = { horizontal: "right", vertical: "top", shrinkToFit: true };
    }
  }
  rowIndex += infoCount;

  const infoLine = sheet.getRow(rowIndex);
  infoLine.height = 5;
  for (let col = 1; col <= lastCol; col += 1) {
    infoLine.getCell(col).border = { bottom: { style: "thin", color: { argb: LINE } } };
  }
  rowIndex += 1;

  // 明细表头：浅灰底 + 发丝边框，与 PDF 表头一致
  const headerLabels = ["#", "PRODUCT INFORMATION", ...(showRangeColumn ? ["QUANTITY RANGE"] : []), "UNIT PRICE"];
  const tableHeader = sheet.getRow(rowIndex);
  tableHeader.height = 20;
  headerLabels.forEach((label, index) => {
    const cell = tableHeader.getCell(index + 1);
    cell.value = label;
    cell.font = { name: FONT, size: 9, bold: true, color: { argb: DARK } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: HEAD_FILL } };
    cell.alignment = {
      horizontal: index === 0 ? "center" : index === 1 ? "left" : "right",
      vertical: "middle",
      wrapText: true,
    };
    cell.border = cellBorder("thin", LINE);
  });
  rowIndex += 1;

  if (data.items.length === 0) {
    const row = sheet.getRow(rowIndex);
    mergeAll(rowIndex);
    row.getCell(1).value = "No items.";
    row.getCell(1).font = { name: FONT, size: 9, color: { argb: MUTED } };
    rowIndex += 1;
  }

  for (const item of data.items) {
    const tiers = item.priceTiers.filter((tier) => tier.minQty || tier.unitPrice);
    const displayTiers =
      tiers.length > 0
        ? tiers
        : [{ minQty: item.moqQty || item.qty || "", maxQty: "", unitPrice: item.unitPrice }];
    const moqDisplay = formatInputNumber(item.moqQty || tiers[0]?.minQty || "");
    const metaParts = [
      specWithUnit(item.specCn, item.unit),
      item.customerSku ? `SKU ${item.customerSku}` : "",
      item.hsCode ? `HS Code ${item.hsCode}` : "",
      item.color ? `Colour ${item.color}` : "",
      moqDisplay ? `MOQ ${moqDisplay}${item.unit ? ` ${item.unit}` : ""}` : "",
      item.cartonSpec ? `Packing ${item.cartonSpec}` : "",
      item.leadTime ? `Lead time ${item.leadTime}` : "",
    ].filter(Boolean);

    const descParts: Array<{ text: string; bold?: boolean; muted?: boolean; size?: number }> = [];
    const appendLine = (text: string, opts?: { bold?: boolean; muted?: boolean; size?: number }) => {
      if (!text) {
        return;
      }
      descParts.push({ text: `${descParts.length > 0 ? "\n" : ""}${text}`, ...opts });
    };
    appendLine(item.nameEn || item.productCode || "—", { bold: true, size: 9 });
    appendLine(metaParts.join(" / "), { muted: true, size: 8 });
    appendLine(item.remark, { muted: true, size: 8 });
    const descPlain = descParts.map((part) => part.text).join("");

    displayTiers.forEach((tier, tierIndex) => {
      const row = sheet.getRow(rowIndex);
      for (let col = 1; col <= lastCol; col += 1) {
        const cell = row.getCell(col);
        cell.font = { name: FONT, size: 8.5, color: { argb: col === 1 ? MUTED : TEXT } };
        cell.alignment = { vertical: "top" };
        cell.border = cellBorder("hair", HAIR);
      }
      if (tierIndex === 0) {
        row.getCell(1).value = item.lineNo;
        row.getCell(1).alignment = { horizontal: "center", vertical: "top" };
        const descCell = row.getCell(2);
        descCell.value = richText(descParts);
        descCell.alignment = { wrapText: true, vertical: "top" };
      }
      if (showRangeColumn) {
        const range = tier.minQty ? tierRangeLabel(tier, item.unit) : "Unit Price";
        const rangeCell = row.getCell(3);
        rangeCell.value = range;
        rangeCell.alignment = { horizontal: "right", vertical: "top", wrapText: true };
      }
      const priceCell = row.getCell(priceCol);
      priceCell.value = `${data.currency} ${formatMoneyValue(firstTierPrice([tier], tier.unitPrice))}`;
      priceCell.font = { name: FONT, size: 8.5, bold: tierIndex === 0, color: { argb: DARK } };
      priceCell.alignment = { horizontal: "right", vertical: "top", wrapText: true };
      row.height = tierIndex === 0 ? rowHeightFor(descPlain, descWidth, 11.5, 18) : 16;
      rowIndex += 1;
    });
  }

  rowIndex += 1;

  // 条款：与 PDF 一致输出「标签: 内容」，整行合并自动换行
  const terms: Array<{ label: string; value: string }> = [
    {
      label: "Trade Terms",
      value: [data.priceTerm, data.priceTermNote].filter(Boolean).join(" · "),
    },
    { label: "Payment Terms", value: data.paymentTerm },
    { label: "Port of Loading", value: data.portLoading },
    { label: "Port of Destination", value: data.portDestination },
    { label: "Validity", value: data.validUntil },
    { label: "Remarks", value: stripBankDetailsFromRemark(data.remark) },
  ].filter((term) => term.value);

  if (terms.length > 0) {
    const termsTitle = sheet.getRow(rowIndex);
    mergeAll(rowIndex);
    termsTitle.getCell(1).value = "TERMS & CONDITIONS";
    termsTitle.getCell(1).font = { name: FONT, size: 8.5, bold: true, color: { argb: MUTED } };
    rowIndex += 1;
    for (const term of terms) {
      const row = sheet.getRow(rowIndex);
      mergeAll(rowIndex);
      row.getCell(1).value = richText([
        { text: `${term.label}: `, bold: true, muted: true, size: 8.5 },
        { text: term.value, size: 8.5 },
      ]);
      row.getCell(1).alignment = { wrapText: true, vertical: "top" };
      row.height = rowHeightFor(`${term.label}: ${term.value}`, totalWidth, 12);
      rowIndex += 1;
    }
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer);
}
