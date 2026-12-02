/**
 * M3：MCP 工具结果预算（纯函数）。
 *
 * 边界：
 * - 只做文本截断，不改变 isError、不解析业务语义；
 * - 截断保留头部（与 EvoFlow result_budget 的 head 语义一致），并在尾部写明省略量；
 * - 阈值来自 JXF_MCP_TEXT_BUDGET_CHARS，缺省 50000，允许 1000 ~ 1000000 的合法区间。
 */

const DEFAULT_TEXT_BUDGET_CHARS = 50_000;
const MIN_TEXT_BUDGET_CHARS = 1_000;
const MAX_TEXT_BUDGET_CHARS = 1_000_000;

export interface TextBudgetResult {
  /** 截断后的文本；未截断时与原文本完全一致 */
  text: string;
  truncated: boolean;
  originalChars: number;
  /** 被省略的字符数；未截断时为 0 */
  omittedChars: number;
}

/** 读取结果预算阈值；非法或越界值收敛到合法区间 */
export function textBudgetChars(
  raw: string | undefined = process.env.JXF_MCP_TEXT_BUDGET_CHARS,
): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_TEXT_BUDGET_CHARS;
  }
  return Math.min(MAX_TEXT_BUDGET_CHARS, Math.max(MIN_TEXT_BUDGET_CHARS, parsed));
}

/** 按 UTF-16 长度安全截断，避免把代理对（emoji）切成半个字符 */
function safeHead(text: string, size: number): string {
  if (size <= 0) {
    return "";
  }
  if (size >= text.length) {
    return text;
  }
  let end = size;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
}

function truncationNotice(originalChars: number, keptChars: number): string {
  return `\n\n[结果已截断：原始 ${originalChars} 字符，仅保留前 ${keptChars} 字符，省略 ${originalChars - keptChars} 字符]`;
}

/** 说明文字的最大长度：三个数字都按原始长度的位数上界估算，保证正文不会把总长顶出预算 */
function maxNoticeChars(originalChars: number): number {
  const digits = String(originalChars).length;
  return truncationNotice(originalChars, originalChars).length + Math.max(0, digits - 1);
}

/**
 * 按预算截断工具返回文本。
 * 保证返回值长度不超过 limit（limit 远大于说明文字时），并给出省略字符数。
 */
export function truncateToolText(text: string, limit: number = textBudgetChars()): TextBudgetResult {
  const originalChars = text.length;
  if (originalChars <= limit) {
    return { text, truncated: false, originalChars, omittedChars: 0 };
  }

  const head = safeHead(text, Math.max(0, limit - maxNoticeChars(originalChars)));
  return {
    text: `${head}${truncationNotice(originalChars, head.length)}`,
    truncated: true,
    originalChars,
    omittedChars: originalChars - head.length,
  };
}
