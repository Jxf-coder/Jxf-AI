/**
 * 签名邮件正文的 HTML 版本：纯文本 + 一张内嵌图片。
 *
 * 交互式发信与自动回复共用同一套渲染，保证两处字体、间距与 cid 一致。
 *
 * 内嵌图片要真正“贴在正文里”，必须同时满足：
 * - Content-ID 是带域名的合法 msg-id，否则 Foxmail / 网易 / Outlook 等客户端解析不到引用，会退回附件；
 * - 该 MIME 部分不带 filename，否则多数客户端会把签名图同时列进附件栏。
 * 因此 cid 每封信独立生成，附件部分用 `filename: false` 发送。
 */

import { randomUUID } from "node:crypto";

/**
 * 生成一封邮件专用的签名图片 Content-ID。
 * 形如 `signature-<uuid>@example.com`，`cid:` 引用与 Content-ID 必须完全一致。
 */
export function signatureImageCid(domain: string): string {
  const host = domain.trim().toLowerCase() || "local.mail";
  return `signature-${randomUUID()}@${host}`;
}

/** 正文纯文本 + 签名图片的 HTML 版本；保留原有换行 */
export function buildSignatureHtml(text: string, cid: string): string {
  const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return [
    '<div style="white-space:pre-wrap;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',\'PingFang SC\',Arial,sans-serif;font-size:14px;line-height:1.6;color:#1f2937">',
    escaped,
    "</div>",
    '<div style="margin-top:12px">',
    `<img src="cid:${cid}" alt="" style="max-width:480px;height:auto;border:0" />`,
    "</div>",
  ].join("");
}
