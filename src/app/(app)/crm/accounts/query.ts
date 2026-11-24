/**
 * 客户查询页专属的查询参数定义。
 *
 * 仅被 /crm/accounts 使用；公共客户领用页不引用这里的字段与解析逻辑，
 * 保证两个页面的筛选状态互不影响。
 */

export interface AccountFilters {
  /** 通用关键字（保留旧链接兼容） */
  q: string;
  code: string;
  name: string;
  region: string;
  customerType: string;
  grade: string;
  source: string;
  product: string;
  /** 业务员（跟进人）用户 id */
  owner: string;
  /** 建档时间起止，YYYY-MM-DD */
  createdFrom: string;
  createdTo: string;
  /** 公共池专属筛选，客户查询页不使用 */
  lastOwner: string;
  releaseReason: string;
  /** 高级组合查询，JSON 字符串 */
  adv: string;
}

export type AdvancedFieldKey =
  | "name"
  | "code"
  | "email"
  | "country"
  | "region"
  | "source"
  | "customerType"
  | "grade"
  | "status"
  | "product"
  | "owner"
  | "createdAt";

export type AdvancedOperator =
  | "contains"
  | "equals"
  | "notEquals"
  | "startsWith"
  | "empty"
  | "notEmpty"
  | "onOrAfter"
  | "onOrBefore";

export interface AdvancedCondition {
  id: string;
  logic: "and" | "or";
  field: AdvancedFieldKey;
  operator: AdvancedOperator;
  value: string;
}

export type AdvancedFieldKind = "text" | "date";

export const ADVANCED_FIELDS: { key: AdvancedFieldKey; label: string; kind: AdvancedFieldKind }[] = [
  { key: "name", label: "客户名称", kind: "text" },
  { key: "code", label: "客户编号", kind: "text" },
  { key: "email", label: "邮箱", kind: "text" },
  { key: "country", label: "国家/地区", kind: "text" },
  { key: "region", label: "所属区域", kind: "text" },
  { key: "source", label: "客户来源", kind: "text" },
  { key: "customerType", label: "客户类型", kind: "text" },
  { key: "grade", label: "客户等级", kind: "text" },
  { key: "status", label: "跟进状态", kind: "text" },
  { key: "product", label: "核心产品", kind: "text" },
  { key: "owner", label: "业务员", kind: "text" },
  { key: "createdAt", label: "建档时间", kind: "date" },
];

const TEXT_OPERATORS: { key: AdvancedOperator; label: string }[] = [
  { key: "contains", label: "包含" },
  { key: "equals", label: "等于" },
  { key: "notEquals", label: "不等于" },
  { key: "startsWith", label: "开头是" },
  { key: "empty", label: "为空" },
  { key: "notEmpty", label: "不为空" },
];

const DATE_OPERATORS: { key: AdvancedOperator; label: string }[] = [
  { key: "equals", label: "等于" },
  { key: "onOrAfter", label: "不早于" },
  { key: "onOrBefore", label: "不晚于" },
  { key: "empty", label: "为空" },
  { key: "notEmpty", label: "不为空" },
];

const FIELD_BY_KEY = new Map(ADVANCED_FIELDS.map((item) => [item.key, item]));

export function advancedField(kindOrKey: AdvancedFieldKey): (typeof ADVANCED_FIELDS)[number] {
  return FIELD_BY_KEY.get(kindOrKey) ?? ADVANCED_FIELDS[0];
}

export function operatorsFor(kind: AdvancedFieldKind): { key: AdvancedOperator; label: string }[] {
  return kind === "date" ? DATE_OPERATORS : TEXT_OPERATORS;
}

export function operatorLabel(field: AdvancedFieldKey, operator: AdvancedOperator): string {
  const info = advancedField(field);
  return operatorsFor(info.kind).find((item) => item.key === operator)?.label ?? operator;
}

export function operatorNeedsValue(operator: AdvancedOperator): boolean {
  return operator !== "empty" && operator !== "notEmpty";
}

const OPERATOR_SET = new Set<AdvancedOperator>([
  "contains",
  "equals",
  "notEquals",
  "startsWith",
  "empty",
  "notEmpty",
  "onOrAfter",
  "onOrBefore",
]);

const MAX_CONDITIONS = 12;

/** 从 URL 的 adv 参数还原条件；非法内容整体丢弃，避免把脏数据拼进 SQL */
export function parseAdvancedParam(raw: string | undefined | null): AdvancedCondition[] {
  if (!raw) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const conditions: AdvancedCondition[] = [];
    for (const [index, item] of parsed.slice(0, MAX_CONDITIONS).entries()) {
      if (!item || typeof item !== "object") {
        continue;
      }
      const record = item as Record<string, unknown>;
      const field = record.field;
      const operator = record.operator;
      if (typeof field !== "string" || !FIELD_BY_KEY.has(field as AdvancedFieldKey)) {
        continue;
      }
      if (typeof operator !== "string" || !OPERATOR_SET.has(operator as AdvancedOperator)) {
        continue;
      }
      const fieldKey = field as AdvancedFieldKey;
      const operatorKey = operator as AdvancedOperator;
      const kind = advancedField(fieldKey).kind;
      const allowed = operatorsFor(kind).some((entry) => entry.key === operatorKey);
      if (!allowed) {
        continue;
      }
      const value = String(record.value ?? "").trim().slice(0, 120);
      if (operatorNeedsValue(operatorKey) && !value) {
        continue;
      }
      conditions.push({
        id: `adv-${index}`,
        logic: record.logic === "or" ? "or" : "and",
        field: fieldKey,
        operator: operatorKey,
        value,
      });
    }
    return conditions;
  } catch {
    return [];
  }
}

/** 序列化成 URL 参数，只保留服务端需要的字段 */
export function serializeAdvancedParam(conditions: AdvancedCondition[]): string {
  return JSON.stringify(
    conditions.slice(0, MAX_CONDITIONS).map((condition) => ({
      logic: condition.logic,
      field: condition.field,
      operator: condition.operator,
      value: condition.value,
    })),
  );
}

/** 客户查询页「保存为视图」在 user_ui_prefs 里的页面键 */
export const ACCOUNT_VIEW_PAGE_KEY = "crm.accounts.query";
/** 每人最多保存的视图数量，防止偏好行无限膨胀 */
export const ACCOUNT_VIEW_MAX = 20;

export interface AccountSavedView {
  id: string;
  name: string;
  /** 完整页面地址，如 /crm/accounts?grade=A&adv=... */
  query: string;
  createdAt: string;
}

/** 从 user_ui_prefs.prefs 里还原视图列表；脏数据整体跳过，不做猜测 */
export function parseAccountViews(raw: unknown): AccountSavedView[] {
  const views = (raw as { views?: unknown } | null | undefined)?.views;
  if (!Array.isArray(views)) {
    return [];
  }
  const result: AccountSavedView[] = [];
  for (const item of views.slice(0, ACCOUNT_VIEW_MAX)) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const record = item as Record<string, unknown>;
    const { id, name, query, createdAt } = record;
    if (typeof id !== "string" || !id.trim()) {
      continue;
    }
    if (typeof name !== "string" || !name.trim()) {
      continue;
    }
    if (typeof query !== "string" || !query.startsWith("/crm/accounts")) {
      continue;
    }
    result.push({
      id,
      name: name.trim().slice(0, 40),
      query,
      createdAt: typeof createdAt === "string" ? createdAt : "",
    });
  }
  return result;
}
