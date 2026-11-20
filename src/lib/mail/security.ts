/**
 * 邮箱服务器目标校验（SSRF 防线）。
 *
 * 规则：
 * - IMAP 强制 993 端口（隐式 SSL）；SMTP 只允许 465（SSL）或 587（STARTTLS）；
 * - 主机名只允许 DNS 标签字符，拒绝空值、IP 字面量与内网/回环/链路本地/保留地址；
 * - 域名必须解析出至少一个公网地址，所有解析结果都必须是公网地址；
 * - 校验在数据库事务之外进行，DNS 失败直接拒绝，不做回退。
 */

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import type { MailProvider } from "./types";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
]);

const HOSTNAME_PATTERN = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

export const GMAIL_IMAP_HOST = "imap.gmail.com";
export const GMAIL_SMTP_HOST = "smtp.gmail.com";
export const GMAIL_IMAP_PORT = 993;
export const GMAIL_SMTP_PORT = 465;

/** 规范化主机名：去空白、转小写、去末尾根点 */
export function normalizeMailHost(raw: string): string {
  return raw.trim().toLowerCase().replace(/\.$/, "");
}

/**
 * 只拦截真正的内网/回环/链路本地/保留地址。
 * 注意：198.18.0.0/15 是部分代理/加速器的 fake-IP 段（本地 DNS 常把公网域名
 * 解析到这里），不能据此判定为内网目标，否则会误伤正常的外部邮件服务器。
 */
export function isPrivateIpv4(address: string): boolean {
  const parts = address.split(".").map((item) => Number(item));
  if (parts.length !== 4 || parts.some((item) => !Number.isInteger(item) || item < 0 || item > 255)) {
    return true;
  }
  const [a, b, c] = parts as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 168) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

export function isPrivateIpv6(address: string): boolean {
  const value = address.toLowerCase().split("%")[0] ?? "";
  if (value === "::" || value === "::1") {
    return true;
  }
  const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped?.[1]) {
    return isPrivateIpv4(mapped[1]);
  }
  return (
    value.startsWith("fc") ||
    value.startsWith("fd") ||
    value.startsWith("fe8") ||
    value.startsWith("fe9") ||
    value.startsWith("fea") ||
    value.startsWith("feb") ||
    value.startsWith("ff") ||
    value.startsWith("2001:db8")
  );
}

export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    return isPrivateIpv4(address);
  }
  if (family === 6) {
    return isPrivateIpv6(address);
  }
  return true;
}

/** 仅做语法层校验；DNS 解析由 assertPublicMailHost 负责 */
export function assertMailHostSyntax(host: string): string {
  const normalized = normalizeMailHost(host);
  if (!normalized) {
    throw new Error("服务器地址不能为空");
  }
  if (BLOCKED_HOSTNAMES.has(normalized) || normalized.endsWith(".localhost")) {
    throw new Error("不允许连接本机或保留域名");
  }
  if (isIP(normalized) !== 0) {
    if (isPrivateAddress(normalized)) {
      throw new Error("不允许连接内网、回环或保留地址");
    }
    return normalized;
  }
  if (!HOSTNAME_PATTERN.test(normalized)) {
    throw new Error("服务器地址格式不正确，请填写域名");
  }
  return normalized;
}

/** 解析并校验目标域名，任何一条解析结果命中内网/保留地址即拒绝 */
export async function assertPublicMailHost(host: string): Promise<string> {
  const normalized = assertMailHostSyntax(host);
  if (isIP(normalized) !== 0) {
    return normalized;
  }

  let addresses: { address: string }[];
  try {
    addresses = await lookup(normalized, { all: true, verbatim: true });
  } catch {
    throw new Error(`无法解析服务器地址：${normalized}`);
  }
  if (addresses.length === 0) {
    throw new Error(`无法解析服务器地址：${normalized}`);
  }
  for (const item of addresses) {
    if (isPrivateAddress(item.address)) {
      throw new Error("服务器地址解析到内网或保留地址，已拒绝连接");
    }
  }
  return normalized;
}

export function assertSecureMailPorts(input: {
  provider: MailProvider;
  imapPort: number;
  smtpPort: number;
}): void {
  if (input.provider === "gmail") {
    if (input.imapPort !== GMAIL_IMAP_PORT) {
      throw new Error("Gmail 的 IMAP 必须使用 993 端口（SSL/TLS）");
    }
    if (input.smtpPort !== 465 && input.smtpPort !== 587) {
      throw new Error("Gmail 的 SMTP 必须使用 465（SSL）或 587（STARTTLS）端口");
    }
    return;
  }
  if (input.imapPort !== 993) {
    throw new Error("IMAP 必须使用 993 端口（SSL/TLS）");
  }
  if (input.smtpPort !== 465 && input.smtpPort !== 587) {
    throw new Error("SMTP 必须使用 465（SSL）或 587（STARTTLS）端口");
  }
}

/** 保存前一次性校验主机与端口；网络解析失败会抛出可读错误 */
export async function assertSecureMailEndpoint(input: {
  provider: MailProvider;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
}): Promise<{ imapHost: string; smtpHost: string }> {
  assertSecureMailPorts(input);
  const imapHost = await assertPublicMailHost(input.imapHost);
  const smtpHost = await assertPublicMailHost(input.smtpHost);
  return { imapHost, smtpHost };
}
