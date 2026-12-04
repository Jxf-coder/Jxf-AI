/**
 * 客户 ICP 评分（重点池准入规则）。
 *
 * 纯函数、可解释、可测试：只用客户档案里已存在的字段加权，
 * 不调用模型，也不读数据库。满分 100，按部门策略里的
 * key_grade_threshold（默认 80）判定是否进入重点池候选。
 */

export interface IcpInput {
  grade?: string | null;
  customerType?: string | null;
  source?: string | null;
  annualRevenue?: string | null;
  employeeCount?: string | null;
}

/** 键为归一后的等级字母；字典编码 gr_a~gr_d 会在 scoreIcp 中去掉 gr_ 前缀 */
const GRADE_POINTS: Record<string, number> = { A: 45, B: 32, C: 20, D: 10 };

interface KeywordRule {
  points: number;
  keywords: string[];
}

/** 客户类型：终端/工厂/品牌 > 经销/批发/代理 > 贸易/进出口 */
const TYPE_RULES: KeywordRule[] = [
  { points: 25, keywords: ["终端", "工厂", "品牌"] },
  { points: 15, keywords: ["经销", "批发", "代理"] },
  { points: 8, keywords: ["贸易", "外贸", "进出口"] },
];

/** 来源：主动找上来的质量更高 */
const SOURCE_RULES: KeywordRule[] = [
  { points: 15, keywords: ["展会", "推荐", "官网", "老客户"] },
  { points: 10, keywords: ["询盘", "平台", "阿里", "独立站"] },
  { points: 6, keywords: ["开发", "邮件", "领英"] },
];

const TYPE_BASE = 4;
const SOURCE_BASE = 4;

function matchRule(value: string | null | undefined, rules: KeywordRule[], base: number): number {
  const text = (value ?? "").trim();
  if (!text) {
    return base;
  }
  for (const rule of rules) {
    if (rule.keywords.some((keyword) => text.includes(keyword))) {
      return rule.points;
    }
  }
  return base;
}

/** 从自由文本里取最大的数字：兼容「1,000,000」「500 万美元」「约 80 人」 */
function largestNumber(value: string | null | undefined): number | null {
  const text = (value ?? "").replace(/[,，\s]/g, "");
  const matches = text.match(/\d+(?:\.\d+)?/g);
  if (!matches || matches.length === 0) {
    return null;
  }
  return Math.max(...matches.map(Number));
}

function revenuePoints(value: string | null | undefined): number {
  const amount = largestNumber(value);
  if (amount === null) {
    return 2;
  }
  if (amount >= 10_000_000) {
    return 10;
  }
  if (amount >= 1_000_000) {
    return 7;
  }
  if (amount >= 100_000) {
    return 4;
  }
  return 2;
}

function employeePoints(value: string | null | undefined): number {
  const count = largestNumber(value);
  if (count === null) {
    return 2;
  }
  if (count >= 200) {
    return 10;
  }
  if (count >= 50) {
    return 7;
  }
  if (count >= 10) {
    return 4;
  }
  return 2;
}

/**
 * 计算 0-100 的 ICP 评分。
 * 缺字段按最低档计分而不是按 0 分，避免刚建档就因信息不全被判死。
 */
export function scoreIcp(input: IcpInput): number {
  // 兼容自定义选项编码（gr_a~gr_d）与旧写法（A~D）
  const grade = (input.grade ?? "").trim().toUpperCase().replace(/^GR_/, "");
  const total =
    (GRADE_POINTS[grade] ?? 0) +
    matchRule(input.customerType, TYPE_RULES, TYPE_BASE) +
    matchRule(input.source, SOURCE_RULES, SOURCE_BASE) +
    revenuePoints(input.annualRevenue) +
    employeePoints(input.employeeCount);
  return Math.max(0, Math.min(100, total));
}
