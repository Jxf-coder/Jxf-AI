/**
 * 送达回执（DSN）解析。
 *
 * 只识别 RFC 3464 的 multipart/report + report-type=delivery-status 邮件：
 * - 投递状态来自 message/delivery-status 部分的 Action 字段；
 * - 原始邮件 Message-ID 来自 message/rfc822 / text/rfc822-headers 部分的头；
 * - 解析失败或不是回执时返回 null，调用方按普通邮件处理将被跳过还是入库自行决定。
 */

export type DeliveryReceiptStatus = "delivered" | "failed" | "delayed";

export interface DeliveryReceipt {
  /** 原始已发送邮件的 Message-ID，用于回写 dsn_status */
  originalMessageId: string;
  status: DeliveryReceiptStatus;
  /** 状态码与对方诊断信息，截断后仅用于展示 */
  detail: string;
}

export interface ReadReceipt {
  /** 原始已发送邮件的 Message-ID，用于回写 mdn_status */
  originalMessageId: string;
  /** Disposition 字段，例如 displayed / deleted */
  detail: string;
}

const MAX_SOURCE_BYTES = 2 * 1024 * 1024;

/** 展开折行头并取出指定头字段（大小写不敏感） */
function readHeader(headerText: string, name: string): string {
  const unfolded = headerText.replace(/\r?\n[ \t]+/g, " ");
  const match = new RegExp(`^${name}:\\s*(.+)$`, "im").exec(unfolded);
  return match?.[1]?.trim() ?? "";
}

/** 按 boundary 拆分 MIME 分段；结尾的 --boundary-- 自动丢弃 */
function splitParts(body: string, boundary: string): string[] {
  return body
    .split(`--${boundary}`)
    .slice(1)
    .filter((part) => part.trim() && part.trim() !== "--")
    .map((part) => part.replace(/^\r?\n/, ""));
}

function splitPart(part: string): { header: string; body: string } {
  const index = part.search(/\r?\n\r?\n/);
  if (index < 0) {
    return { header: part, body: "" };
  }
  return { header: part.slice(0, index), body: part.slice(index).trim() };
}

/** 从原始邮件源码解析送达回执；不是 DSN 或信息不全时返回 null */
export function parseDeliveryReceipt(source: Buffer): DeliveryReceipt | null {
  if (source.length === 0 || source.length > MAX_SOURCE_BYTES) {
    return null;
  }
  const raw = source.toString("utf8");
  const headerEnd = raw.search(/\r?\n\r?\n/);
  if (headerEnd < 0) {
    return null;
  }
  const rootHeader = raw.slice(0, headerEnd);
  const contentType = readHeader(rootHeader, "content-type");
  if (
    !/multipart\/report/i.test(contentType) ||
    !/report-type\s*=\s*"?delivery-status/i.test(contentType)
  ) {
    return null;
  }
  const boundary = /boundary\s*=\s*"?([^";\r\n]+)"?/i.exec(contentType)?.[1]?.trim();
  if (!boundary) {
    return null;
  }

  let status: DeliveryReceiptStatus | null = null;
  let detail = "";
  let originalMessageId = "";

  for (const part of splitParts(raw.slice(headerEnd).trimStart(), boundary)) {
    const { header, body } = splitPart(part);
    const partType = readHeader(header, "content-type");

    if (/^message\/delivery-status/i.test(partType)) {
      const action = /^action:\s*([a-z]+)/im.exec(body)?.[1]?.toLowerCase();
      if (action === "delivered" || action === "failed" || action === "delayed") {
        status = action;
      }
      const statusCode = /^status:\s*([0-9.]+)/im.exec(body)?.[1]?.trim() ?? "";
      const diagnostic = /^diagnostic-code:\s*(.+)$/im.exec(body)?.[1]?.trim() ?? "";
      detail = [statusCode, diagnostic].filter(Boolean).join(" ").slice(0, 300);
      continue;
    }

    if (/^(message\/rfc822|text\/rfc822-headers)/i.test(partType)) {
      const messageId = readHeader(body, "message-id");
      if (messageId) {
        originalMessageId = messageId.slice(0, 900);
      }
    }
  }

  if (!status || !originalMessageId) {
    return null;
  }
  return { originalMessageId, status, detail };
}

/** 从原始邮件源码解析已读回执（MDN）；不是回执或缺少原始 Message-ID 时返回 null */
export function parseReadReceipt(source: Buffer): ReadReceipt | null {
  if (source.length === 0 || source.length > MAX_SOURCE_BYTES) {
    return null;
  }
  const raw = source.toString("utf8");
  const headerEnd = raw.search(/\r?\n\r?\n/);
  if (headerEnd < 0) {
    return null;
  }
  const rootHeader = raw.slice(0, headerEnd);
  const contentType = readHeader(rootHeader, "content-type");
  if (
    !/multipart\/report/i.test(contentType) ||
    !/report-type\s*=\s*"?disposition-notification/i.test(contentType)
  ) {
    return null;
  }
  const boundary = /boundary\s*=\s*"?([^";\r\n]+)"?/i.exec(contentType)?.[1]?.trim();
  if (!boundary) {
    return null;
  }

  for (const part of splitParts(raw.slice(headerEnd).trimStart(), boundary)) {
    const { header, body } = splitPart(part);
    const partType = readHeader(header, "content-type");
    if (!/^message\/disposition-notification/i.test(partType)) {
      continue;
    }
    const originalMessageId = readHeader(body, "original-message-id").slice(0, 900);
    if (!originalMessageId) {
      continue;
    }
    const disposition = readHeader(body, "disposition").slice(0, 300);
    return { originalMessageId, detail: disposition };
  }
  return null;
}
