/**
 * 写邮件 / 邮件群发共用的正文与签名 HTML 拼装（客户端安全，无服务端依赖）。
 *
 * - 签名按「文本 + 可选公网图片」渲染为独立区块，与正文之间用 <hr /> 明确分隔；
 * - 站内签名图（需 cid 内嵌）不进入区块，由发信服务按 signatureId 追加，避免重复；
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

/** 由签名配置生成编辑器内展示的签名区块，并给出需要服务端内嵌时的签名 ID */
export function buildSignatureBlock(item: MailSignatureItem): { html: string; embedId: string } {
  const parts: string[] = [];
  const text = item.text.trim();
  if (text) {
    parts.push(plainTextToParagraphs(text));
  }
  // 公网图片可直接展示；站内地址收件人无法访问，交给发信服务内嵌
  if (item.hostedImageUrl) {
    parts.push(`<p><img src="${escapeAttribute(item.hostedImageUrl)}" alt="${escapeAttribute(item.name)}" /></p>`);
  }
  const needsEmbed = Boolean(item.imageUrl) && !item.hostedImageUrl;
  return { html: parts.join(""), embedId: needsEmbed ? item.id : "" };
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
