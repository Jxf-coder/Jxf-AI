/**
 * 签名邮件正文的 HTML 版本：纯文本 + 可选图片。
 *
 * 交互式发信与自动回复共用同一套渲染，保证两处字体、间距一致。
 *
 * 图片有两种引用方式，优先用公网 URL：
 * - `buildSignatureUrlHtml`：`<img src="https://...">`，邮件里没有图片部件，
 *   Gmail / Apple Mail / Outlook 都不会在附件栏列出签名图（推荐）；
 * - `buildSignatureHtml`：cid 内嵌图片，离线也能看，但多数客户端会把它
 *   额外列进附件栏（名称为图片文件名，某些客户端显示 noname）。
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

/** 只接受 http(s) 公网地址；不合法或过长时返回空串，由调用方回退到内嵌图片 */
export function normalizeSignatureImageUrl(raw: string | null | undefined): string {
  const value = (raw ?? "").trim();
  if (!value || value.length > 2048) {
    return "";
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return "";
    }
    return parsed.toString();
  } catch {
    return "";
  }
}

function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function signatureImageBlock(imageSrc: string): string {
  return [
    '<div style="margin-top:12px">',
    `<img src="${escapeAttribute(imageSrc)}" alt="" style="max-width:480px;height:auto;border:0" />`,
    "</div>",
  ].join("");
}

function wrapSignature(text: string, imageSrc: string): string {
  return [
    '<div style="white-space:pre-wrap;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',\'PingFang SC\',Arial,sans-serif;font-size:14px;line-height:1.6;color:#1f2937">',
    escapeText(text),
    "</div>",
    signatureImageBlock(imageSrc),
  ].join("");
}

/** 正文纯文本 + 签名图片的 HTML 版本；保留原有换行 */
export function buildSignatureHtml(text: string, cid: string): string {
  return wrapSignature(text, `cid:${cid}`);
}

/** 正文纯文本 + 公网图片地址的 HTML 版本；邮件里不带图片部件 */
export function buildSignatureUrlHtml(text: string, url: string): string {
  return wrapSignature(text, url);
}

/** 在已渲染的富文本正文末尾追加签名图片；body 为空时只返回图片块 */
export function appendSignatureImageHtml(html: string, imageSrc: string): string {
  const body = html.trim();
  const block = signatureImageBlock(imageSrc);
  return body ? `${body}${block}` : block;
}
