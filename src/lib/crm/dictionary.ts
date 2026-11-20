/**
 * CRM 自定义选项：类型标识与客户字段的固定映射。
 *
 * 设置页用它把英文类型显示成中文，客户表单用同一份映射渲染下拉；
 * 页面与客户端组件都可直接引用（纯数据，无副作用）。
 *
 * 编码规则：`短别名_拼音首字母`，例如经销商 → ct_jxs。
 * 别名只用于生成默认编码，编码本身在同类型内唯一即可。
 */

export interface CrmDictionaryOption {
  code: string;
  label: string;
}

export interface CrmDictionaryFieldOptions {
  grade: CrmDictionaryOption[];
  customerType: CrmDictionaryOption[];
  source: CrmDictionaryOption[];
  region: CrmDictionaryOption[];
  country: CrmDictionaryOption[];
  product: CrmDictionaryOption[];
  releaseReason: CrmDictionaryOption[];
}

export interface CrmDictionaryTypeMeta {
  /** trade_dictionaries.dict_type */
  key: string;
  /** 表单字段名 */
  field: keyof CrmDictionaryFieldOptions;
  /** 客户档案里实际存编码的列，只允许出现在服务端 */
  column: string;
  /** 编码前缀别名 */
  short: string;
  label: string;
}

export const CRM_DICTIONARY_TYPES: CrmDictionaryTypeMeta[] = [
  { key: "customer_grade", field: "grade", column: "grade", short: "gr", label: "客户等级" },
  { key: "customer_type", field: "customerType", column: "customer_type", short: "ct", label: "客户类型" },
  { key: "customer_source", field: "source", column: "source", short: "cs", label: "客户来源" },
  { key: "customer_region", field: "region", column: "region", short: "rg", label: "区域" },
  { key: "customer_country", field: "country", column: "country", short: "cn", label: "国家 / 地区" },
  { key: "customer_product", field: "product", column: "interested_products", short: "pd", label: "产品" },
  { key: "pool_release_reason", field: "releaseReason", column: "released_reason", short: "pr", label: "置公原因" },
];

/**
 * 置公原因的内置默认项。
 * 迁移 0057 会为存量租户写入同样的编码；选项被清空时前端回落到这份列表，
 * 保证公共池仍然可以置公。编码一旦写进客户档案就不再变，改名称只改 label。
 */
export const DEFAULT_RELEASE_REASONS: CrmDictionaryOption[] = [
  { code: "pr_spam", label: "垃圾询盘" },
  { code: "pr_not_needed", label: "客户不需要" },
  { code: "pr_overdue", label: "超期未联系" },
  { code: "pr_no_reply", label: "无二次回复" },
  { code: "pr_price", label: "价格不合适" },
  { code: "pr_other_supplier", label: "已找到其他供应商" },
  { code: "pr_local_buy", label: "已在当地购买" },
];

/** 置公弹窗的默认原因 */
export const DEFAULT_RELEASE_REASON_CODE = "pr_not_needed";

/** 字典编码长度上限：短、稳定、可读 */
export const CRM_DICTIONARY_CODE_MAX = 20;

export function findCrmDictionaryType(key: string): CrmDictionaryTypeMeta | undefined {
  return CRM_DICTIONARY_TYPES.find((type) => type.key === key);
}

/** 生成默认编码前缀；未登记的类型回落为类型名的下划线片段 */
export function crmDictionaryCodePrefix(key: string): string {
  const meta = findCrmDictionaryType(key);
  if (meta) {
    return `${meta.short}_`;
  }
  return `${key.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")}_`;
}

export function emptyCrmDictionaryOptions(): CrmDictionaryFieldOptions {
  return {
    grade: [],
    customerType: [],
    source: [],
    region: [],
    country: [],
    product: [],
    releaseReason: [],
  };
}

/** 把 trade_dictionaries 的行按字段归组；未知类型直接忽略 */
export function buildCrmDictionaryOptions(
  rows: { dict_type: string; code: string; label: string }[],
): CrmDictionaryFieldOptions {
  const options = emptyCrmDictionaryOptions();
  const byType = new Map(CRM_DICTIONARY_TYPES.map((type) => [type.key, type.field]));
  for (const row of rows) {
    const field = byType.get(row.dict_type);
    if (!field) {
      continue;
    }
    options[field].push({ code: row.code, label: row.label });
  }
  return options;
}
