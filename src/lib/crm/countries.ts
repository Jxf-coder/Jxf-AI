/**
 * 国家选项：CRM 全局「国家 / 地区」字段的统一口径。
 *
 * 数据源是 trade_dictionaries 的 customer_region（编码 rg_<ISO2>，迁移 0058，
 * 客户档案的 region 列存的就是它，档案树与统计也按它分组）。
 * 英文名用 Intl.DisplayNames 现算，避免在仓库里再维护一份 200+ 条的静态对照表；
 * 检索时中文名、英文名、ISO 代码（含 rg_ 前缀编码）都能命中。
 */

import type { CrmDictionaryOption } from "./dictionary";

/** customer_region 字典编码前缀，与迁移 0058 / 档案树的大洲归类保持一致 */
export const COUNTRY_CODE_PREFIX = "rg_";

const englishNames = new Map<string, string>();
let englishDisplay: Intl.DisplayNames | null | undefined;

/** ISO alpha-2 → 英文国名；运行环境不支持 Intl.DisplayNames 时返回空串（仍可按中文/代码检索） */
function englishName(iso2: string): string {
  if (!/^[A-Z]{2}$/.test(iso2)) {
    return "";
  }
  const cached = englishNames.get(iso2);
  if (cached !== undefined) {
    return cached;
  }
  if (englishDisplay === undefined) {
    try {
      englishDisplay = new Intl.DisplayNames(["en"], { type: "region" });
    } catch {
      englishDisplay = null;
    }
  }
  let resolved = "";
  try {
    const name = englishDisplay?.of(iso2) ?? "";
    resolved = name && name !== iso2 ? name : "";
  } catch {
    resolved = "";
  }
  englishNames.set(iso2, resolved);
  return resolved;
}

/** 从字典编码里取 ISO alpha-2；非 rg_ 前缀的值原样大写返回，兼容历史中文值 */
export function countryIso2(code: string): string {
  const value = code.trim();
  if (!value) {
    return "";
  }
  return value.toLowerCase().startsWith(COUNTRY_CODE_PREFIX)
    ? value.slice(COUNTRY_CODE_PREFIX.length).toUpperCase()
    : value.toUpperCase();
}

export interface CountryOption {
  /** 提交值：字典编码（rg_<ISO2>） */
  value: string;
  /** 展示值：中文国名 */
  label: string;
  /** 追加检索词：英文名 + ISO 代码 */
  keywords: string[];
}

/** 把 customer_region 字典行转成可搜索选项 */
export function buildCountryOptions(
  options: readonly CrmDictionaryOption[],
): CountryOption[] {
  return options.map((option) => {
    const iso2 = countryIso2(option.code);
    const english = englishName(iso2);
    const keywords = [option.code, iso2, english].filter((item) => item.length > 0);
    return { value: option.code, label: option.label, keywords };
  });
}
