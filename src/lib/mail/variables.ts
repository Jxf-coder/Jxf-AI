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

/** 单发 / 群发统一的 5 个关键词 */
export const MAIL_KEYWORD_OPTIONS: MailKeywordOption[] = [
  { token: "{{收件人名字}}", label: "收件人名字" },
  { token: "{{客户名字}}", label: "客户名字" },
  { token: "{{email}}", label: "收件人邮箱" },
  { token: "{{subject}}", label: "邮件主题" },
  { token: "{{date}}", label: "当前日期" },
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
  subject: "subject",
  date: "dateText",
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
