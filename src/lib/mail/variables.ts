/**
 * 邮件占位符（关键词）统一数据源与解析器。
 *
 * - 写邮件与邮件群发共用同一份关键词列表，避免两端选项不一致；
 * - 统一使用 `{{token}}` 语法；英文 token 与中文别名归一到同一套替换逻辑；
 * - 纯函数、无服务端依赖，前端编辑器插入与后端逐封展开共用同一实现。
 */

export interface MailKeywordOption {
  token: string;
  label: string;
}

/**
 * 单发 / 群发统一的关键词：中文与英文两套 token 指向同一字段，
 * 英文写作时可直接选英文关键词，替换规则完全一致。
 */
export const MAIL_KEYWORD_OPTIONS: MailKeywordOption[] = [
  { token: "{{收件人名字}}", label: "收件人名字" },
  { token: "{{客户名字}}", label: "客户名字" },
  { token: "{{收件人邮箱}}", label: "收件人邮箱" },
  { token: "{{邮件主题}}", label: "邮件主题" },
  { token: "{{当前日期}}", label: "当前日期" },
  { token: "{{recipient_name}}", label: "Recipient name（英文）" },
  { token: "{{customer_name}}", label: "Customer name（英文）" },
  { token: "{{email}}", label: "Recipient email（英文）" },
  { token: "{{subject}}", label: "Subject（英文）" },
  { token: "{{date}}", label: "Date（英文）" },
];

export interface MailVariableContext {
  /** 收件人邮箱 */
  email: string;
  /** 邮件主题 */
  subject: string;
  /** 当前日期（YYYY-MM-DD） */
  dateText: string;
  /** 收件人名字 */
  recipientName: string;
  /** 客户名字 */
  customerName: string;
}

type VariableKey = keyof MailVariableContext;

/** 统一别名：中文变量与历史英文变量都指向同一字段 */
const TOKEN_ALIASES: Record<string, VariableKey> = {
  email: "email",
  收件人邮箱: "email",
  subject: "subject",
  邮件主题: "subject",
  date: "dateText",
  当前日期: "dateText",
  recipient_name: "recipientName",
  收件人名字: "recipientName",
  收件人姓名: "recipientName",
  customer_name: "customerName",
  客户名字: "customerName",
  客户名称: "customerName",
};

const TOKEN_PATTERN = /\{\{\s*([a-zA-Z_]+|[\u4e00-\u9fa5]+)\s*\}\}/g;

function escapeHtmlValue(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 关键词逐处替换；HTML 版本对替换值转义，纯文本版本保持原样 */
export function replaceMailVariables(
  value: string,
  context: MailVariableContext,
  options?: { html?: boolean },
): string {
  if (!value) {
    return "";
  }
  const html = options?.html ?? false;
  return value.replace(TOKEN_PATTERN, (match, rawKey: string) => {
    const key = TOKEN_ALIASES[rawKey] ?? TOKEN_ALIASES[rawKey.toLowerCase()];
    if (!key) {
      return match;
    }
    const replacement = context[key] ?? "";
    return html ? escapeHtmlValue(replacement) : replacement;
  });
}

/** 统一的「当前日期」文本，单发与群发保持一致 */
export function mailDateText(date = new Date()): string {
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}
