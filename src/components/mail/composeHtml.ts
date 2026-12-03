/**
 * 写邮件 / 邮件群发共用的正文与签名 HTML 拼装（客户端安全，无服务端依赖）。
 *
 * - 签名内容由富文本编辑器写入（历史纯文本自动转段落），站内图片用站内读取地址预览，
 *   发信时由发信服务按 signatureId 或正文图片地址转成 cid 内嵌；
 * - 正文与签名最终都交给服务端 sanitizeRichMailHtml 清洗。
 */

import type { MailSignatureItem } from "@/lib/mail/types";

export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttribute(value: string): string {
  return escapeHtml(value).replace(/"/g, "&quot;");
}

/** 纯文本按行转段落，空行保留为 <br>，供模板/签名/常用语插入 */
export function plainTextToParagraphs(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => `<p>${line ? escapeHtml(line) : "<br>"}</p>`)
    .join("");
}

const HTML_TAG_HINT = /<\/?[a-zA-Z][^>]*>/;

/**
 * 签名正文统一成 HTML：新数据由富文本编辑器写入，已是 HTML；
 * 历史数据是纯文本，按行转成段落，避免在编辑器里丢失换行。
 */
export function signatureContentHtml(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) {
    return "";
  }
  return HTML_TAG_HINT.test(trimmed) ? trimmed : plainTextToParagraphs(trimmed);
}

/**
 * 由签名配置生成编辑器内展示的签名区块。
 *
 * - `html`：发信正文用，站内图片不写地址（由发信服务按 embedId 追加 cid 图片）；
 * - `previewHtml`：编辑器预览用，站内图片使用 `/api/mail/signature/image/<id>`；
 * - `embedId`：需要发信服务内嵌站内图片时返回签名 ID。
 */
export function buildSignatureBlock(item: MailSignatureItem): {
  html: string;
  previewHtml: string;
  embedId: string;
} {
  // 新签名内容由富文本编辑器写入，可能已经包含图片；此时不再追加旧版独立签名图
  const content = signatureContentHtml(item.text);
  const hasInlineImage = /<img\b/i.test(content);
  const publicImage =
    !hasInlineImage && item.hostedImageUrl
      ? `<p><img src="${escapeAttribute(item.hostedImageUrl)}" alt="${escapeAttribute(item.name)}" style="max-width:480px" /></p>`
      : "";
  const internalImage =
    !hasInlineImage && !item.hostedImageUrl && item.imageUrl
      ? `<p><img src="${escapeAttribute(item.imageUrl)}" alt="${escapeAttribute(item.name)}" style="max-width:480px" /></p>`
      : "";
  const above = item.imagePosition === "above";
  const previewImage = publicImage || internalImage;
  return {
    html: above ? `${publicImage}${content}` : `${content}${publicImage}`,
    previewHtml: above ? `${previewImage}${content}` : `${content}${previewImage}`,
    embedId: internalImage ? item.id : "",
  };
}

/** 正文与签名拼成待提交的完整 HTML；没有签名时只返回正文 */
export function joinBodyAndSignature(bodyHtml: string, signatureHtml: string): string {
  const body = bodyHtml.trim();
  const signature = signatureHtml.trim();
  if (!signature) {
    return body;
  }
  return `${body}<hr />${signature}`;
}
