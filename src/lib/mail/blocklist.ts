/** 收件黑名单命中判断：整封邮箱相等，或发件域名与域名规则相等 */

export function matchesMailBlocklist(address: string, patterns: string[]): boolean {
  const value = address.trim().toLowerCase();
  if (!value.includes("@") || patterns.length === 0) {
    return false;
  }
  const domain = value.split("@").pop() ?? "";
  return patterns.some((pattern) => pattern === value || pattern === domain);
}
