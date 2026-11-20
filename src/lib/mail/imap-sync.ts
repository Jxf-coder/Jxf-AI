/**
 * IMAP 收信（只读）与 MIME 解析。
 *
 * - 只在数据库事务之外调用，网络与解析都不占用连接池；
 * - 只读打开 INBOX，不改动服务器上的已读/删除标记（FETCH BODY.PEEK[]）；
 * - 首次按 initial_window_days 回拉最近 N 封，之后按 UID 游标增量拉取；
 * - 单次最多取 limit 封；增量按 UID 从小到大推进，避免跳过未处理邮件；
 * - 超大邮件或超限附件整封跳过，不写入库。
 */

import { createHash } from "node:crypto";

import { ImapFlow } from "imapflow";
import { simpleParser, type AddressObject } from "mailparser";

import {
  parseDeliveryReceipt,
  parseReadReceipt,
  type DeliveryReceipt,
  type ReadReceipt,
} from "@/lib/mail/receipts";

const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 40 * 1024 * 1024;
const MAX_BODY_CHARS = 1_000_000;
const MAX_SUBJECT_CHARS = 500;
const MAX_HEADER_CHARS = 8_000;
const MAX_ADDRESSES = 50;

const HEADER_WHITELIST = new Set([
  "from",
  "to",
  "cc",
  "bcc",
  "subject",
  "date",
  "message-id",
  "in-reply-to",
  "references",
  "reply-to",
  "return-path",
  "list-unsubscribe",
  // 自动回复的防循环判断依赖这三个头（RFC 3834 / 邮件列表公告）
  "auto-submitted",
  "precedence",
  "list-id",
]);

export interface InboundAttachment {
  filename: string;
  mime: string;
  bytes: Uint8Array;
  contentId: string | null;
  sha256: string;
}

export interface InboundMessage {
  uid: number;
  messageId: string;
  threadKey: string | null;
  fromAddr: string;
  toAddrs: string[];
  ccAddrs: string[];
  subject: string;
  bodyText: string;
  bodyHtml: string;
  sentAt: Date | null;
  receivedAt: Date | null;
  isRead: boolean;
  /** 白名单内的原始头行，落库时存为 jsonb 数组 */
  rawHeaders: string[];
  attachments: InboundAttachment[];
  /** 送达回执解析结果；非空时不入库，只回写对应已发送邮件的投递状态 */
  deliveryReceipt: DeliveryReceipt | null;
  /** 已读回执（MDN）解析结果；非空时不入库，只回写对应已发送邮件的已读状态 */
  readReceipt: ReadReceipt | null;
}

export interface InboundFetchInput {
  host: string;
  port: number;
  username: string;
  secret: string;
  /** 首次同步的回拉起点（无游标时生效） */
  since: Date;
  /** 已同步的最大 UID；0 表示首次同步 */
  cursorUid: number;
  limit: number;
  /** 要同步的文件夹：收件箱或已发送（自动发现 Sent 路径） */
  mailbox?: "inbox" | "sent";
  /**
   * 历史补拉模式：按域名 + [since, before) 从旧到新分页；
   * 与常规增量同步共用连接与解析，但不受「首次只取最近 N 封」影响。
   */
  mode?: "incremental" | "backfill";
  /** 补拉截止时间（不含），仅补拉模式生效 */
  before?: Date;
  /** 补拉域名，例如 customer.com */
  addressDomain?: string;
  /** 域名匹配字段：收件箱按 from，已发送按 to */
  addressField?: "from" | "to";
}

export interface InboundFetchResult {
  messages: InboundMessage[];
  nextCursorUid: number;
  initial: boolean;
  /** 因超出单封大小上限被跳过的数量 */
  skippedTooLarge: number;
  /** 增量同步时是否还有未取完的新邮件 */
  hasMore: boolean;
  /** 服务器上找不到「已发送」文件夹时为 true */
  mailboxMissing?: boolean;
}

/** `uid:123` → 123；任何非法游标一律按首次同步处理 */
export function parseSyncCursor(cursor: string | null | undefined): number {
  const match = /^uid:(\d{1,12})$/.exec((cursor ?? "").trim());
  if (!match) {
    return 0;
  }
  const value = Number(match[1]);
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export function formatSyncCursor(uid: number): string {
  return `uid:${Math.max(0, Math.floor(uid))}`;
}

function errorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/[\r\n]+/g, " ").trim().slice(0, 180) || "未知错误";
}

/** 统一收敛 IMAP 错误：不泄露凭据，只给可读原因 */
function toSyncError(error: unknown): Error {
  const code = typeof error === "object" && error !== null ? String((error as { code?: unknown }).code ?? "") : "";
  const message = errorText(error);
  if (
    code === "AuthenticationFailed" ||
    /AUTHENTICATIONFAILED|authenticate|credential|invalid login|login failed|LOGIN failed/i.test(message)
  ) {
    return new Error("IMAP 认证失败：请到邮件设置检查登录账号与密码/客户端授权码");
  }
  if (code === "CONNECT_TIMEOUT" || /timeout|timed out|ETIMEDOUT/i.test(message)) {
    return new Error("IMAP 连接超时，请稍后重试");
  }
  if (/certificate|self signed|altname|UNABLE_TO_VERIFY/i.test(message)) {
    return new Error("IMAP 服务器证书校验失败，已拒绝连接");
  }
  return new Error(`IMAP 同步失败：${message}`);
}

function addressList(value: AddressObject | AddressObject[] | undefined): string[] {
  if (!value) {
    return [];
  }
  const groups = Array.isArray(value) ? value : [value];
  const addresses: string[] = [];
  for (const group of groups) {
    for (const entry of group.value) {
      const address = entry.address?.trim().toLowerCase();
      if (address) {
        addresses.push(address);
      }
    }
  }
  return [...new Set(addresses)].slice(0, MAX_ADDRESSES);
}

function clamp(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

function buildRawHeaders(lines: readonly { key: string; line: string }[]): string[] {
  const kept: string[] = [];
  let total = 0;
  for (const item of lines) {
    if (!HEADER_WHITELIST.has(item.key.toLowerCase().trim())) {
      continue;
    }
    const line = item.line.slice(0, 2_000);
    if (total + line.length > MAX_HEADER_CHARS) {
      break;
    }
    kept.push(line);
    total += line.length;
  }
  return kept;
}

function collectAttachments(
  parsed: Awaited<ReturnType<typeof simpleParser>>,
): InboundAttachment[] {
  const attachments: InboundAttachment[] = [];
  let total = 0;
  for (const item of parsed.attachments) {
    if (attachments.length >= MAX_ATTACHMENTS) {
      break;
    }
    const filename = (item.filename ?? "").replace(/[\\/]/g, "_").trim();
    if (!filename) {
      continue;
    }
    const bytes = item.content;
    if (!bytes || bytes.length <= 0 || bytes.length > MAX_ATTACHMENT_BYTES) {
      continue;
    }
    total += bytes.length;
    if (total > MAX_TOTAL_ATTACHMENT_BYTES) {
      break;
    }
    attachments.push({
      filename: filename.slice(0, 200),
      mime: item.contentType || "application/octet-stream",
      bytes: new Uint8Array(bytes),
      contentId: item.cid?.trim() || null,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  return attachments;
}

const SENT_NAME_HINTS = /^(sent|sent items|sent messages|已发送|已发送邮件|已发送文件夹)$/i;

/** 发现「已发送」文件夹：优先标准 special-use 标记，再按常见名称与路径兜底 */
async function resolveSentMailbox(client: ImapFlow): Promise<string | null> {
  const boxes = await client.list();
  const bySpecialUse = boxes.find((box) => box.specialUse === "\\Sent");
  if (bySpecialUse) {
    return bySpecialUse.path;
  }
  const byName = boxes.find((box) => {
    const leaf = box.path.split(box.delimiter || "/").pop() ?? "";
    return SENT_NAME_HINTS.test(leaf.trim());
  });
  if (byName) {
    return byName.path;
  }
  const byPath = boxes.find((box) => /(^|[./])sent([./]|$)/i.test(box.path));
  return byPath?.path ?? null;
}

/**
 * 拉取并解析 INBOX 中的新邮件。
 * 返回结果不含任何凭据；失败时抛出已收敛为可读文案的错误。
 */
export async function fetchInbound(input: InboundFetchInput): Promise<InboundFetchResult> {
  const client = new ImapFlow({
    host: input.host,
    port: input.port,
    secure: true,
    auth: { user: input.username, pass: input.secret },
    tls: {
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
      servername: input.host,
    },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 90_000,
  });

  const limit = Math.max(1, Math.min(50, Math.floor(input.limit)));
  const cursorUid = Math.max(0, Math.floor(input.cursorUid));
  const backfill = input.mode === "backfill";
  const initial = cursorUid <= 0;
  const reportedInitial = backfill ? false : initial;

  let lock: { release: () => void } | null = null;
  try {
    await client.connect();

    let mailboxPath = "INBOX";
    if (input.mailbox === "sent") {
      const resolved = await resolveSentMailbox(client);
      if (!resolved) {
        return {
          messages: [],
          nextCursorUid: cursorUid,
          initial: reportedInitial,
          skippedTooLarge: 0,
          hasMore: false,
          mailboxMissing: true,
        };
      }
      mailboxPath = resolved;
    }

    lock = await client.getMailboxLock(mailboxPath, { readOnly: true });

    const searchCriteria: Record<string, unknown> = {};
    if (backfill) {
      searchCriteria.since = input.since;
      if (input.before) {
        searchCriteria.before = input.before;
      }
      if (input.addressDomain) {
        searchCriteria[input.addressField ?? "from"] = input.addressDomain;
      }
      if (cursorUid > 0) {
        searchCriteria.uid = `${cursorUid + 1}:*`;
      }
    } else if (initial) {
      searchCriteria.since = input.since;
    } else {
      searchCriteria.uid = `${cursorUid + 1}:*`;
    }

    const found = await client.search(searchCriteria, { uid: true });
    const uids = (Array.isArray(found) ? found : [])
      .filter((uid): uid is number => Number.isInteger(uid) && uid > cursorUid)
      .sort((a, b) => a - b);

    if (uids.length === 0) {
      return {
        messages: [],
        nextCursorUid: cursorUid,
        initial: reportedInitial,
        skippedTooLarge: 0,
        hasMore: false,
      };
    }

    // 常规首次同步优先最近邮件；增量与历史补拉按 UID 从小到大连续推进
    const useLatest = !backfill && initial;
    const selected = useLatest ? uids.slice(-limit) : uids.slice(0, limit);
    const nextCursorUid = useLatest
      ? uids[uids.length - 1]
      : selected[selected.length - 1] ?? cursorUid;
    const hasMore = backfill
      ? uids.length > selected.length
      : !initial && uids.length > selected.length;

    const metas: { uid: number; size: number; isRead: boolean; internalDate: Date | null }[] = [];
    for await (const item of client.fetch(
      selected,
      { uid: true, size: true, flags: true, internalDate: true },
      { uid: true },
    )) {
      metas.push({
        uid: item.uid,
        size: typeof item.size === "number" ? item.size : 0,
        isRead: Boolean(item.flags?.has("\\Seen")),
        internalDate: item.internalDate instanceof Date ? item.internalDate : null,
      });
    }
    metas.sort((a, b) => a.uid - b.uid);

    const messages: InboundMessage[] = [];
    let skippedTooLarge = 0;

    for (const meta of metas) {
      if (meta.size > MAX_SOURCE_BYTES) {
        skippedTooLarge += 1;
        continue;
      }
      let source: Buffer | undefined;
      for await (const item of client.fetch(String(meta.uid), { uid: true, source: true }, { uid: true })) {
        source = item.source;
      }
      if (!source) {
        continue;
      }

      // 送达回执（DSN）：不再作为普通来信入库，只保留解析结果供状态回写
      const deliveryReceipt = parseDeliveryReceipt(source);
      if (deliveryReceipt) {
        messages.push({
          uid: meta.uid,
          messageId: `dsn-${meta.uid}@local`,
          threadKey: null,
          fromAddr: "",
          toAddrs: [],
          ccAddrs: [],
          subject: "送达回执",
          bodyText: "",
          bodyHtml: "",
          sentAt: null,
          receivedAt: meta.internalDate ?? null,
          isRead: true,
          rawHeaders: [],
          attachments: [],
          deliveryReceipt,
          readReceipt: null,
        });
        continue;
      }

      // 已读回执（MDN）：同样不入库，只回写原邮件的已读状态
      const readReceipt = parseReadReceipt(source);
      if (readReceipt) {
        messages.push({
          uid: meta.uid,
          messageId: `mdn-${meta.uid}@local`,
          threadKey: null,
          fromAddr: "",
          toAddrs: [],
          ccAddrs: [],
          subject: "已读回执",
          bodyText: "",
          bodyHtml: "",
          sentAt: null,
          receivedAt: meta.internalDate ?? null,
          isRead: true,
          rawHeaders: [],
          attachments: [],
          deliveryReceipt: null,
          readReceipt,
        });
        continue;
      }

      let parsed: Awaited<ReturnType<typeof simpleParser>>;
      try {
        parsed = await simpleParser(source, { skipHtmlToText: false });
      } catch {
        skippedTooLarge += 1;
        continue;
      }

      const html = typeof parsed.html === "string" ? parsed.html : "";
      const text = typeof parsed.text === "string" ? parsed.text : "";
      const messageId = clamp(parsed.messageId?.trim() || `imap-uid-${meta.uid}@local`, 900);
      const references = Array.isArray(parsed.references)
        ? parsed.references[0]
        : parsed.references;
      const threadKey = clamp(
        references?.trim() || parsed.inReplyTo?.trim() || messageId,
        400,
      );
      const fromAddr = addressList(parsed.from)[0] ?? "";
      const receivedAt = meta.internalDate ?? (parsed.date instanceof Date ? parsed.date : null);

      messages.push({
        uid: meta.uid,
        messageId,
        threadKey,
        fromAddr,
        toAddrs: addressList(parsed.to),
        ccAddrs: addressList(parsed.cc),
        subject: clamp(parsed.subject?.trim() || "(无主题)", MAX_SUBJECT_CHARS),
        bodyText: clamp(text, MAX_BODY_CHARS),
        bodyHtml: clamp(html, MAX_BODY_CHARS),
        sentAt: parsed.date instanceof Date ? parsed.date : receivedAt,
        receivedAt,
        isRead: meta.isRead,
        rawHeaders: buildRawHeaders(parsed.headerLines ?? []),
        attachments: collectAttachments(parsed),
        deliveryReceipt: null,
        readReceipt: null,
      });
    }

    return { messages, nextCursorUid, initial: reportedInitial, skippedTooLarge, hasMore };
  } catch (error) {
    throw toSyncError(error);
  } finally {
    try {
      lock?.release();
    } catch {
      // 锁已释放，忽略
    }
    try {
      await client.logout();
    } catch {
      try {
        client.close();
      } catch {
        // 连接已关闭
      }
    }
  }
}
