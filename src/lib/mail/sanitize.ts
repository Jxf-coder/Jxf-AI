/**
 * 邮件正文 XSS 预处理（展示前必须调用）。
 *
 * 当前阶段邮件中心尚未联调，先把清洗入口固定下来：
 * - 去掉脚本/样式/框架/表单等可执行或可覆盖页面的标签；
 * - 去掉 on* 事件属性与 javascript:/vbscript:/data:text/html 链接；
 * - 保留常规排版标签与内联样式，便于后续正文渲染。
 *
 * 说明：正则清洗是防御纵深的第一层，后续接入邮件正文渲染时应再叠加
 * 严格的 DOM 白名单（如服务端 DOMPurify 等价实现），两者不互相替代。
 */

const DANGEROUS_TAGS = [
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "link",
  "meta",
  "base",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "option",
];

const DANGEROUS_TAG_PATTERN = new RegExp(
  `<\\s*(?:${DANGEROUS_TAGS.join("|")})\\b[^>]*>[\\s\\S]*?<\\s*/\\s*(?:${DANGEROUS_TAGS.join("|")})\\s*>`,
  "gi",
);

const SELF_CLOSING_PATTERN = new RegExp(
  `<\\s*(?:${DANGEROUS_TAGS.join("|")})\\b[^>]*/?>`,
  "gi",
);

const EVENT_ATTRIBUTE_PATTERN = /\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const DANGEROUS_URL_PATTERN = /\s(?:href|src|action|formaction|xlink:href)\s*=\s*(?:"|')?\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"'\s>]*(?:"|')?/gi;

export function sanitizeMailHtml(html: string): string {
  if (!html) {
    return "";
  }
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(DANGEROUS_TAG_PATTERN, "")
    .replace(SELF_CLOSING_PATTERN, "")
    .replace(EVENT_ATTRIBUTE_PATTERN, "")
    .replace(DANGEROUS_URL_PATTERN, "");
}

/** 纯文本正文无需 HTML 清洗，但去掉控制字符，避免终端/日志注入 */
export function normalizeMailText(text: string): string {
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}
