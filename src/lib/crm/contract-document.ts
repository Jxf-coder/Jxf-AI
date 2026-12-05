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

import { getDefaultCompanyLetterhead, type CompanyLetterhead } from "@/lib/crm/letterheads";
import { websiteDisplay } from "@/lib/crm/website";
import { withUserContext, type UserContext } from "@/lib/db/user-context";
import { requireContextPermission } from "@/lib/permissions/server";
import { getObject } from "@/lib/storage/local";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ContractDocumentLetterhead {
  companyName: string;
  address: string;
  website: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  logoKey: string | null;
  logoMime: string | null;
}

export interface ContractDocumentCustomer {
  companyName: string;
  address: string;
  contactName: string;
  email: string;
  phone: string;
}

export interface ContractDocumentItem {
  lineNo: number;
  productCode: string;
  customerSku: string;
  nameCn: string;
  nameEn: string;
  specCn: string;
  model: string;
  material: string;
  unit: string;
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
    website: text("website"),
    contactName: text("contactName"),
    contactEmail: text("contactEmail"),
    contactPhone: text("contactPhone"),
    logoKey: typeof source.logoKey === "string" && source.logoKey ? source.logoKey : null,
    logoMime: typeof source.logoMime === "string" && source.logoMime ? source.logoMime : null,
  };
}

function toLetterheadFallback(record: CompanyLetterhead): ContractDocumentLetterhead {
  return {
    companyName: record.companyName,
    address: record.address,
    website: record.website,
    // 对外联系方式不随抬头固定；历史合同无联系方式时留空
    contactName: "",
    contactEmail: "",
    contactPhone: "",
    logoKey: record.logoKey,
    logoMime: record.logoMime,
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
      account_address: string | null;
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
              a.name as account_name, c.account_address,
              ct.name as contact_name, ct.email as contact_email, ct.phone as contact_phone,
              c.exporter, c.exporter_address, c.exporter_phone, c.transport_mode,
              c.port_loading, c.port_destination, c.price_term, c.price_term_note,
              c.payment_term, c.bank_name, c.bank_account, c.shipping_deadline,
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
      name_cn: string | null;
      name_en: string | null;
      spec_cn: string | null;
      model: string | null;
      material: string | null;
      unit: string | null;
      qty: string;
      unit_price: string;
      amount: string;
      remark: string | null;
    }>(
      `select line_no, product_code, customer_sku, name_cn, name_en, spec_cn, model,
              material, unit, qty::text as qty, unit_price::text as unit_price,
              amount::text as amount, remark
         from contract_items
        where contract_id = $1 and tenant_id = $2
        order by line_no`,
      [contractId, context.tenantId],
    );

    const snapshot = mapLetterheadSnapshot(row.letterhead_snapshot);
    const fallback = snapshot ? null : await getDefaultCompanyLetterhead(client, context.tenantId);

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
      transportMode: row.transport_mode ?? "",
      portLoading: row.port_loading ?? "",
      portDestination: row.port_destination ?? "",
      priceTerm: row.price_term ?? "",
      priceTermNote: row.price_term_note ?? "",
      paymentTerm: row.payment_term ?? "",
      bankName: row.bank_name ?? "",
      bankAccount: row.bank_account ?? "",
      shippingDeadline: row.shipping_deadline ?? "",
      documentsNote: row.documents_note ?? "",
      inspectionNote: row.inspection_note ?? "",
      specialNote: row.special_note ?? "",
      remark: row.remark ?? "",
      letterhead: snapshot ?? (fallback ? toLetterheadFallback(fallback) : null),
      customer: {
        companyName: row.account_name ?? "",
        address: row.account_address ?? "",
        contactName: row.contact_name ?? "",
        email: row.contact_email ?? "",
        phone: row.contact_phone ?? "",
      },
      items: items.rows.map((item) => ({
        lineNo: item.line_no,
        productCode: item.product_code ?? "",
        customerSku: item.customer_sku ?? "",
        nameCn: item.name_cn ?? "",
        nameEn: item.name_en ?? "",
        specCn: item.spec_cn ?? "",
        model: item.model ?? "",
        material: item.material ?? "",
        unit: item.unit ?? "",
        qty: item.qty,
        unitPrice: item.unit_price,
        amount: item.amount,
        remark: item.remark ?? "",
      })),
    } satisfies ContractDocumentData;
  });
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
    const fontPath = path.join(process.cwd(), "assets", "fonts", "NotoSansSC-Regular.otf");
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
    const description = [item.nameCn || item.nameEn, item.specCn, item.model, item.material]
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
    const description = [item.nameCn || item.nameEn, item.specCn, item.model, item.material]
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

export async function renderContractXlsx(data: ContractDocumentData): Promise<Uint8Array> {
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
    const description = [item.nameCn || item.nameEn, item.specCn, item.model, item.material]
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
