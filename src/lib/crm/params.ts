/**
 * CRM 查询参数清洗：非法日期直接丢弃，避免进入 SQL 的 ::date 转换后整页 500。
 */
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function dateParam(value: string): string {
  return DATE_PATTERN.test(value) ? value : "";
}
