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
  { key: "pool_release_reason", field: "releaseReason", column: "released_reason", short: "pr", label: "置公原因" },
];

/**
 * 非客户字段字典（产品、报价与合同）：只作为自定义选项维护，不映射客户字段。
 * 客户表单的 buildCrmDictionaryOptions 不会读取这些类型。
 */
export interface CrmTradeDictionaryTypeMeta {
  key: string;
  short: string;
  label: string;
}

export const CRM_PRODUCT_DICTIONARY_TYPES: CrmTradeDictionaryTypeMeta[] = [
  { key: "product", short: "pd", label: "产品型号" },
  { key: "product_name", short: "pn", label: "产品名称" },
  { key: "product_spec", short: "sp", label: "规格" },
  { key: "price_unit", short: "pu", label: "计价单位" },
  { key: "packaging", short: "pk", label: "包装方式" },
  { key: "pack_unit", short: "ku", label: "包装单位" },
  { key: "currency", short: "cu", label: "币种" },
  { key: "hs_code", short: "hs", label: "海关代码" },
];

/** 报价单与合同共用的贸易条款字典 */
export const CRM_DOCUMENT_DICTIONARY_TYPES: CrmTradeDictionaryTypeMeta[] = [
  { key: "price_term", short: "pt", label: "价格条款" },
  { key: "payment_term", short: "pay", label: "付款方式" },
  { key: "port_of_loading", short: "pol", label: "起运港" },
  { key: "port_of_discharge", short: "pod", label: "目的港" },
  { key: "shipping_method", short: "sm", label: "运输方式" },
  { key: "quality_clause", short: "qc", label: "质量条款" },
  { key: "packaging_clause", short: "pc", label: "包装条款" },
  { key: "insurance_clause", short: "ic", label: "保险条款" },
  { key: "inspection_clause", short: "insp", label: "检验条款" },
  { key: "force_majeure", short: "fm", label: "不可抗力" },
  { key: "arbitration_clause", short: "ac", label: "仲裁与争议" },
];

/** 设置页展示用：客户、产品与报价合同字典的显示名统一从这里取 */
export function crmDictionaryLabel(key: string): string {
  return (
    CRM_DICTIONARY_TYPES.find((type) => type.key === key)?.label ??
    CRM_PRODUCT_DICTIONARY_TYPES.find((type) => type.key === key)?.label ??
    CRM_DOCUMENT_DICTIONARY_TYPES.find((type) => type.key === key)?.label ??
    key
  );
}

/**
 * 币种字典的落库值：显示名可能是「USD 美元」，单据里只写 3 位币种代码；
 * 从未以 3 位代码开头时保留原显示名，便于租户自定义其他写法。
 */
export function crmCurrencyValue(label: string): string {
  const trimmed = label.trim();
  const match = /^([A-Za-z]{3})\b/.exec(trimmed);
  return match ? match[1].toUpperCase() : trimmed;
}

/**
 * 去掉类型别名前缀后的业务编号（如 pd_bd118 → bd118）。
 * 产品与产品名称靠这段编号一一对应，设置页新增时保持后缀一致即可自动关联。
 */
export function crmDictionaryPairKey(typeKey: string, code: string): string {
  const prefix = crmDictionaryCodePrefix(typeKey);
  return code.startsWith(prefix) ? code.slice(prefix.length) : code;
}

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
  const meta =
    findCrmDictionaryType(key) ??
    CRM_PRODUCT_DICTIONARY_TYPES.find((type) => type.key === key) ??
    CRM_DOCUMENT_DICTIONARY_TYPES.find((type) => type.key === key);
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
