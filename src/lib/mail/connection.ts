/**
 * 邮箱连通性测试（只在数据库事务之外调用）。
 *
 * - SMTP 走 nodemailer：465 隐式 SSL，587 强制 STARTTLS，证书必须有效；
 * - IMAP 走 node:tls：只允许 993，连接后做 LOGIN 校验账号与应用专用密码；
 * - 错误信息只返回可读原因，绝不包含密码明文。
 */

import { connect as tlsConnect, type TLSSocket } from "node:tls";

import nodemailer from "nodemailer";

export interface MailboxConnectionInput {
  host: string;
  port: number;
  username: string;
  secret: string;
}

export interface MailboxTestResult {
  channel: "imap" | "smtp";
  ok: boolean;
  message: string;
}

const CONNECT_TIMEOUT_MS = 10_000;

function errorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/[\r\n]+/g, " ").slice(0, 200) || "未知错误";
}

function assertNoInjection(value: string, field: string): void {
  if (/[\r\n]/.test(value)) {
    throw new Error(`${field}包含非法换行字符`);
  }
}

/** 统一的 SMTP 传输配置：465 隐式 SSL，587 强制 STARTTLS，证书必须有效 */
export function createSmtpTransport(input: MailboxConnectionInput) {
  assertNoInjection(input.username, "SMTP 用户名");
  assertNoInjection(input.secret, "SMTP 密码");
  const secure = input.port === 465;
  return nodemailer.createTransport({
    host: input.host,
    port: input.port,
    secure,
    requireTLS: !secure,
    auth: { user: input.username, pass: input.secret },
    tls: {
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
      servername: input.host,
    },
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: CONNECT_TIMEOUT_MS,
    socketTimeout: CONNECT_TIMEOUT_MS * 2,
  });
}

export async function testSmtpConnection(input: MailboxConnectionInput): Promise<MailboxTestResult> {
  const secure = input.port === 465;
  const transporter = createSmtpTransport(input);

  try {
    await transporter.verify();
    return {
      channel: "smtp",
      ok: true,
      message: `SMTP 连接成功（${input.host}:${input.port}，${secure ? "SSL" : "STARTTLS"}）`,
    };
  } catch (error) {
    return {
      channel: "smtp",
      ok: false,
      message: `SMTP 失败：${errorText(error)}`,
    };
  } finally {
    transporter.close();
  }
}

function quoteImap(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** 等待 IMAP 响应中出现指定标记（tag 或 greeting 片段） */
function waitForImapResponse(
  socket: TLSSocket,
  matcher: (buffer: string) => boolean,
): Promise<{ buffer: string; error: Error | null }> {
  return new Promise((resolve) => {
    let buffer = "";
    let settled = false;
    const finish = (error: Error | null) => {
      if (settled) {
        return;
      }
      settled = true;
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("timeout", onTimeout);
      socket.off("close", onClose);
      resolve({ buffer, error });
    };
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      if (matcher(buffer)) {
        finish(null);
      }
    };
    const onError = (error: Error) => finish(error);
    const onTimeout = () => finish(new Error("IMAP 连接超时"));
    const onClose = () => finish(new Error("IMAP 连接被服务器关闭"));
    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("timeout", onTimeout);
    socket.on("close", onClose);
  });
}

/**
 * 最小 IMAP 探测：TLS 握手 → 等待 greeting → LOGIN → LOGOUT。
 * 只读取标记响应，不解析邮件内容。
 */
export async function testImapConnection(input: MailboxConnectionInput): Promise<MailboxTestResult> {
  assertNoInjection(input.username, "IMAP 用户名");
  assertNoInjection(input.secret, "IMAP 密码");

  return new Promise((resolve) => {
    let settled = false;
    const socket = tlsConnect({
      host: input.host,
      port: input.port,
      servername: input.host,
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
    });

    const done = (result: MailboxTestResult) => {
      if (settled) {
        return;
      }
      settled = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(CONNECT_TIMEOUT_MS);
    socket.once("timeout", () => done({ channel: "imap", ok: false, message: "IMAP 连接超时" }));
    socket.once("error", (error) =>
      done({ channel: "imap", ok: false, message: `IMAP 连接失败：${errorText(error)}` }),
    );

    socket.once("secureConnect", async () => {
      try {
        const greeting = await waitForImapResponse(socket, (buffer) =>
          /^\* (OK|PREAUTH)/im.test(buffer) || /^\* BYE/im.test(buffer),
        );
        if (greeting.error) {
          done({ channel: "imap", ok: false, message: `IMAP 失败：${errorText(greeting.error)}` });
          return;
        }
        if (/^\* BYE/im.test(greeting.buffer)) {
          done({ channel: "imap", ok: false, message: "IMAP 服务器拒绝连接" });
          return;
        }

        if (/^\* PREAUTH/im.test(greeting.buffer)) {
          socket.write("A2 LOGOUT\r\n");
          done({
            channel: "imap",
            ok: true,
            message: `IMAP 连接成功（${input.host}:${input.port}，SSL/TLS）`,
          });
          return;
        }

        socket.write(`A1 LOGIN ${quoteImap(input.username)} ${quoteImap(input.secret)}\r\n`);
        const login = await waitForImapResponse(socket, (buffer) => /^A1 (OK|NO|BAD)/im.test(buffer));
        if (login.error) {
          done({ channel: "imap", ok: false, message: `IMAP 失败：${errorText(login.error)}` });
          return;
        }
        if (/^A1 OK/im.test(login.buffer)) {
          socket.write("A2 LOGOUT\r\n");
          done({
            channel: "imap",
            ok: true,
            message: `IMAP 连接成功（${input.host}:${input.port}，SSL/TLS）`,
          });
          return;
        }
        done({ channel: "imap", ok: false, message: "IMAP 认证失败：请检查登录账号与密码/客户端授权码" });
      } catch (error) {
        done({ channel: "imap", ok: false, message: `IMAP 失败：${errorText(error)}` });
      }
    });
  });
}

export async function testMailboxConnections(input: {
  imap: MailboxConnectionInput;
  smtp: MailboxConnectionInput;
}): Promise<MailboxTestResult[]> {
  return Promise.all([testImapConnection(input.imap), testSmtpConnection(input.smtp)]);
}

export interface OutgoingMail {
  fromName?: string;
  from: string;
  /** 回复地址：与发件人不同时单独指定，留空则默认发件人 */
  replyTo?: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  /** 有内嵌图片时提供 HTML 版本，邮件客户端会优先渲染富文本 */
  html?: string;
  /**
   * 附件列表。内嵌图片（签名）必须同时给 `cid`、`filename` 和 `inline`：
   * 只给 cid 时 nodemailer 会把 related 放进 alternative，客户端还会把
   * 内嵌图额外列成一个 `noname` 附件。
   */
  attachments?: {
    filename?: string | false;
    content: Buffer;
    contentType?: string;
    cid?: string;
    contentDisposition?: "inline" | "attachment";
  }[];
  /** 请求送达回执（DSN）：仅在服务器支持 DSN 扩展时生效 */
  dsnRequested?: boolean;
  /** 请求已读回执（MDN）：需收件人客户端同意，不保证返回 */
  readReceiptRequested?: boolean;
  /** 自动回复：按 RFC 3834 标记为自动应答，避免双方机器人互相回信 */
  autoReply?: boolean;
}

/** 真正发信：只在数据库事务之外调用；不记录任何凭据 */
export async function sendSmtpMail(
  input: MailboxConnectionInput,
  message: OutgoingMail,
): Promise<{ messageId: string }> {
  const transporter = createSmtpTransport(input);
  const headers: Record<string, string> = {};
  if (message.readReceiptRequested) {
    headers["Disposition-Notification-To"] = message.from;
    headers["X-Confirm-Reading-To"] = message.from;
    headers["Return-Receipt-To"] = message.from;
  }
  // 自动回复必须自报身份：对方（及其自动回复程序）据此停止再次回信
  if (message.autoReply) {
    headers["Auto-Submitted"] = "auto-replied";
    headers["X-Auto-Response-Suppress"] = "All";
  }
  try {
    const info = await transporter.sendMail({
      from: message.fromName
        ? { name: message.fromName, address: message.from }
        : message.from,
      replyTo: message.replyTo || undefined,
      to: message.to,
      cc: message.cc?.length ? message.cc : undefined,
      bcc: message.bcc?.length ? message.bcc : undefined,
      subject: message.subject,
      text: message.text,
      html: message.html,
      attachments: message.attachments?.map((item) => ({
        filename: item.filename,
        content: item.content,
        contentType: item.contentType,
        cid: item.cid,
        contentDisposition: item.contentDisposition,
      })),
      // 送达回执：服务器未声明 DSN 扩展时 nodemailer 会自动忽略
      dsn: message.dsnRequested
        ? { ret: "HDRS", notify: ["SUCCESS", "FAILURE", "DELAY"] }
        : undefined,
      headers: Object.keys(headers).length > 0 ? headers : undefined,
    });
    return { messageId: typeof info.messageId === "string" ? info.messageId.trim() : "" };
  } finally {
    transporter.close();
  }
}
