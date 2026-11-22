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

/**
 * 富文本发信正文的白名单清洗（群发页面使用）。
 *
 * 只保留编辑器工具条能产生的排版标签；属性只允许 a[href] 与段落对齐，
 * 其余标签与属性（事件、style 注入、脚本、iframe、表单等）一律丢弃，
 * 标签被丢弃时保留其中的文字，避免吞掉用户正文。
 */
const RICH_ALLOWED_TAGS = new Set([
  "p",
  "br",
  "div",
  "span",
  "b",
  "strong",
  "i",
  "em",
  "u",
  "s",
  "blockquote",
  "ul",
  "ol",
  "li",
  "a",
  "h1",
  "h2",
  "h3",
  "h4",
  "pre",
  "code",
  "hr",
]);
const RICH_VOID_TAGS = new Set(["br", "hr"]);
const RICH_ALIGN_TAGS = new Set(["p", "div", "span", "h1", "h2", "h3", "h4"]);
const RICH_TAG_PATTERN = /<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^"'>])*)\/?>/g;
const RICH_ATTRIBUTE_PATTERN = /([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

function safeHref(raw: string): string {
  const value = raw.trim();
  return /^(https?:\/\/|mailto:)/i.test(value) ? value : "";
}

function safeAlign(raw: string): string {
  const matched = /(?:^|;)\s*text-align\s*:\s*(left|center|right|justify)\s*(?:;|$)/i.exec(raw);
  return matched ? matched[1].toLowerCase() : "";
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function sanitizeRichMailHtml(html: string): string {
  if (!html) {
    return "";
  }
  const source = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(
      /<\s*(script|style|iframe|object|embed|link|meta|form|input|button|textarea|select|option|svg|math)\b[\s\S]*?<\s*\/\s*\1\s*>/gi,
      "",
    )
    .replace(/<\s*(script|style|iframe|object|embed|link|meta|input|svg|math)\b[^>]*\/?>/gi, "");

  let output = "";
  let cursor = 0;
  for (const match of source.matchAll(RICH_TAG_PATTERN)) {
    const index = match.index ?? 0;
    output += source.slice(cursor, index);
    cursor = index + match[0].length;

    const closing = match[0].startsWith("</");
    const tag = (match[1] ?? "").toLowerCase();
    if (!RICH_ALLOWED_TAGS.has(tag)) {
      continue;
    }
    if (closing) {
      if (!RICH_VOID_TAGS.has(tag)) {
        output += `</${tag}>`;
      }
      continue;
    }

    const attrs = match[2] ?? "";
    if (tag === "a") {
      let href = "";
      for (const attr of attrs.matchAll(RICH_ATTRIBUTE_PATTERN)) {
        if (attr[1]?.toLowerCase() === "href") {
          href = safeHref(attr[2] ?? attr[3] ?? attr[4] ?? "");
        }
      }
      output += href
        ? `<a href="${escapeAttribute(href)}" target="_blank" rel="noopener noreferrer">`
        : "<a>";
      continue;
    }
    if (RICH_ALIGN_TAGS.has(tag)) {
      let align = "";
      for (const attr of attrs.matchAll(RICH_ATTRIBUTE_PATTERN)) {
        if (attr[1]?.toLowerCase() === "style") {
          align = safeAlign(attr[2] ?? attr[3] ?? "");
        }
      }
      output += align ? `<${tag} style="text-align:${align}">` : `<${tag}>`;
      continue;
    }
    output += `<${tag}>`;
  }
  output += source.slice(cursor);
  return output;
}
