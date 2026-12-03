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
  // 写邮件编辑器能力：字体 / 颜色 / 表格 / 图片
  "font",
  "center",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
  "img",
]);
const RICH_VOID_TAGS = new Set(["br", "hr", "img"]);
/** 允许保留内联 style 的标签：按标签限制可用属性，避免 style 成为注入通道 */
const RICH_STYLE_KIND: Record<string, "align" | "table" | "cell" | "image"> = {
  p: "align",
  div: "align",
  span: "align",
  h1: "align",
  h2: "align",
  h3: "align",
  h4: "align",
  table: "table",
  td: "cell",
  th: "cell",
  img: "image",
};
const RICH_TAG_PATTERN = /<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^"'>])*)\/?>/g;
const RICH_ATTRIBUTE_PATTERN = /([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
const RICH_FONT_FACES = new Set([
  "arial",
  "helvetica",
  "verdana",
  "tahoma",
  "georgia",
  "times new roman",
  "courier new",
  "宋体",
  "黑体",
  "微软雅黑",
  "simsun",
  "simhei",
  "microsoft yahei",
]);

function safeHref(raw: string): string {
  const value = raw.trim();
  return /^(https?:\/\/|mailto:)/i.test(value) ? value : "";
}

function safeImageSrc(raw: string): string {
  const value = raw.trim();
  // 正文内嵌图片：公网地址、站内上传目录（发信时转成 cid）、已转换的 cid 引用
  if (/^https?:\/\//i.test(value)) {
    return value;
  }
  if (/^\/uploads\/mail\/[\w./%\-\u4e00-\u9fa5]+$/i.test(value)) {
    return value;
  }
  if (/^\/api\/mail\/signature\/image\/[0-9a-f-]{36}(?:\?v=\d+)?$/i.test(value)) {
    return value;
  }
  if (/^cid:[\w.@%-]+$/i.test(value)) {
    return value;
  }
  return "";
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function safeInt(raw: string, min: number, max: number): string {
  const value = Number(raw.trim());
  if (!Number.isInteger(value) || value < min || value > max) {
    return "";
  }
  return String(value);
}

/** 内联样式白名单：只保留排版相关属性，并拒绝 url()/expression 等可执行值 */
function safeStyle(kind: "align" | "table" | "cell" | "image", raw: string): string {
  const allowed: Record<string, string[]> = {
    // align 同时承担正文字号：工具栏把字号写成 span/p 的 font-size
    align: ["text-align", "font-size", "font-weight", "color"],
    table: [
      "border-collapse",
      "table-layout",
      "border-spacing",
      "width",
      "text-align",
      "word-break",
      "overflow-wrap",
      "border",
      "border-width",
      "border-style",
      "border-color",
    ],
    cell: [
      "text-align",
      "vertical-align",
      "width",
      "height",
      "background-color",
      "color",
      "font-weight",
      "word-break",
      "overflow-wrap",
      "border",
      "border-width",
      "border-style",
      "border-color",
      "padding",
    ],
    image: ["width", "height", "max-width"],
  };
  const props = allowed[kind] ?? [];
  const kept: string[] = [];
  for (const declaration of raw.split(";")) {
    const index = declaration.indexOf(":");
    if (index < 0) {
      continue;
    }
    const prop = declaration.slice(0, index).trim().toLowerCase();
    const value = declaration.slice(index + 1).trim();
    if (!props.includes(prop) || !value || value.length > 60) {
      continue;
    }
    if (/url\s*\(|expression|javascript|@import|\/\*/i.test(value)) {
      continue;
    }
    if (!/^[#a-zA-Z0-9\s.,%()\-\u4e00-\u9fa5]+$/.test(value)) {
      continue;
    }
    if (prop === "text-align" && !/^(left|center|right|justify)$/i.test(value)) {
      continue;
    }
    if (prop === "vertical-align" && !/^(top|middle|bottom)$/i.test(value)) {
      continue;
    }
    if ((prop === "width" || prop === "height" || prop === "max-width") && !/^\d{1,4}(px|%)?$/i.test(value)) {
      continue;
    }
    if (prop === "table-layout" && !/^(fixed|auto)$/i.test(value)) {
      continue;
    }
    if (prop === "border-spacing" && !/^0(?:px)?$/i.test(value)) {
      continue;
    }
    if (prop === "word-break" && !/^(normal|break-all|keep-all)$/i.test(value)) {
      continue;
    }
    if (prop === "overflow-wrap" && !/^(normal|break-word|anywhere)$/i.test(value)) {
      continue;
    }
    if (prop === "padding" && !/^\d{1,2}px(\s+\d{1,2}px){0,3}$/i.test(value)) {
      continue;
    }
    if (prop === "font-size" && !/^\d{1,2}(?:\.\d)?(pt|px|em|rem|%)$/i.test(value)) {
      continue;
    }
    if (prop === "font-weight" && !/^(normal|bold|[1-9]00)$/i.test(value)) {
      continue;
    }
    if (
      prop === "border-color" &&
      !/^#[0-9a-f]{3,6}$/i.test(value) &&
      !/^rgb\([\d,\s]{5,20}\)$/i.test(value) &&
      !/^(black|gray|grey|silver|#000|#000000)$/i.test(value)
    ) {
      continue;
    }
    if (prop === "border-style" && !/^(solid|dashed|dotted|double)$/i.test(value)) {
      continue;
    }
    if (prop === "border-width" && !/^\d{1,2}px$/i.test(value)) {
      continue;
    }
    if (
      prop === "border" &&
      !/^\d{1,2}px\s+(solid|dashed|dotted|double)\s+(#[0-9a-f]{3,6}|rgb\([\d,\s]{5,20}\)|[a-z]{3,20})$/i.test(
        value,
      )
    ) {
      continue;
    }
    if (
      (prop === "color" || prop === "background-color") &&
      !/^#[0-9a-f]{3,6}$|^rgb\([\d,\s]{5,20}\)$|^[a-z]{3,20}$/i.test(value)
    ) {
      continue;
    }
    kept.push(`${prop}:${value}`);
  }
  return kept.join(";");
}

/** 按标签生成安全属性串（含前导空格） */
function renderRichAttributes(tag: string, raw: string): string {
  const attrs = raw ?? "";
  const read = (name: string): string => {
    for (const attr of attrs.matchAll(RICH_ATTRIBUTE_PATTERN)) {
      if (attr[1]?.toLowerCase() === name) {
        return attr[2] ?? attr[3] ?? attr[4] ?? "";
      }
    }
    return "";
  };
  const parts: string[] = [];

  if (tag === "a") {
    const href = safeHref(read("href"));
    if (href) {
      parts.push(`href="${escapeAttribute(href)}"`, 'target="_blank"', 'rel="noopener noreferrer"');
    }
  } else if (tag === "img") {
    const src = safeImageSrc(read("src"));
    if (!src) {
      return "";
    }
    parts.push(`src="${escapeAttribute(src)}"`);
    const alt = read("alt");
    if (alt) {
      parts.push(`alt="${escapeAttribute(alt.slice(0, 200))}"`);
    }
    const width = safeInt(read("width"), 1, 2000);
    const height = safeInt(read("height"), 1, 2000);
    if (width) parts.push(`width="${width}"`);
    if (height) parts.push(`height="${height}"`);
    const style = safeStyle("image", read("style"));
    if (style) parts.push(`style="${escapeAttribute(style)}"`);
  } else if (tag === "font") {
    const face = read("face").trim().toLowerCase();
    if (RICH_FONT_FACES.has(face)) {
      parts.push(`face="${escapeAttribute(face)}"`);
    }
    const size = safeInt(read("size"), 1, 7);
    if (size) parts.push(`size="${size}"`);
    const color = read("color").trim();
    if (/^#[0-9a-f]{3,6}$/i.test(color) || /^[a-z]{3,20}$/i.test(color)) {
      parts.push(`color="${escapeAttribute(color)}"`);
    }
  } else if (tag === "table") {
    const border = safeInt(read("border"), 0, 10);
    if (border) parts.push(`border="${border}"`);
    const cellpadding = safeInt(read("cellpadding"), 0, 40);
    if (cellpadding) parts.push(`cellpadding="${cellpadding}"`);
    const style = safeStyle("table", read("style"));
    if (style) parts.push(`style="${escapeAttribute(style)}"`);
  } else if (tag === "td" || tag === "th") {
    const colspan = safeInt(read("colspan"), 1, 20);
    const rowspan = safeInt(read("rowspan"), 1, 20);
    if (colspan) parts.push(`colspan="${colspan}"`);
    if (rowspan) parts.push(`rowspan="${rowspan}"`);
    const style = safeStyle("cell", read("style"));
    if (style) parts.push(`style="${escapeAttribute(style)}"`);
  } else if (RICH_STYLE_KIND[tag]) {
    const style = safeStyle(RICH_STYLE_KIND[tag], read("style"));
    if (style) parts.push(`style="${escapeAttribute(style)}"`);
  }

  return parts.length > 0 ? ` ${parts.join(" ")}` : "";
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

    // 图片必须带合法 http(s) 地址，否则整段丢弃（避免出现空 img 占位）
    const attributes = renderRichAttributes(tag, match[2] ?? "");
    if (tag === "img" && !attributes.includes("src=")) {
      continue;
    }
    output += `<${tag}${attributes}>`;
  }
  output += source.slice(cursor);
  return output;
}
