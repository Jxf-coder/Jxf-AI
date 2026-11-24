/** 统计分析页共用的小工具：只做格式化与参数解析，不访问数据库 */

/** 查询参数可能是数组，统一取第一个并去掉首尾空白 */
export function single(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

/** 只接受 YYYY-MM-DD，其余一律当空值 */
export function dateOnly(value: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
}

/** 筛选值里的用户 ID 必须是合法 UUID，避免脏参数直接进入 uuid 比较导致查询报错 */
export function uuidOnly(value: string): string {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value
    : "";
}

/** 金额保留两位小数并加千分位，空值显示 0.00 */
export function money(value: string | number | null | undefined): string {
  const parsed = typeof value === "number" ? value : Number(value ?? 0);
  if (!Number.isFinite(parsed)) {
    return "0.00";
  }
  return parsed.toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** 百分比，分母为 0 时显示 — */
export function pct(part: number, total: number): string {
  if (!total) {
    return "—";
  }
  return `${((part / total) * 100).toFixed(2)}%`;
}

/** 已成交合同状态：审批通过及之后都算业务量，草稿与作废不计 */
export const DONE_CONTRACT_STATUSES = "('approved', 'shipping', 'completed')";
