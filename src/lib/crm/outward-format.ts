/**
 * 对外单据（报价/合同）的统一英文展示口径。
 *
 * 纯函数，客户端预览与服务端 PDF/XLSX 共用，避免多处各拼一套。
 */

const CJK_PATTERN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;

export function containsCjk(value: string): boolean {
  return CJK_PATTERN.test(value);
}

/** 备注中银行信息行的识别：行首可带序号，覆盖 Beneficiary/Bank Name/Account/SWIFT 等 */
const BANK_DETAIL_LINE =
  /^(?:\d+\s*[.、)]\s*)?(bank information|beneficiary|bank name|bank address|account(?:\s*(?:no\.?|number))?\s*[:：]|s\.?w\.?i\.?f\.?t\.?(?:\s*code)?\s*[:：])/i;

/** 对外单据展示前过滤备注里的银行信息，避免账号随自由文本外发 */
export function stripBankDetailsFromRemark(value: string): string {
  const kept = String(value ?? "")
    .split(/\r?\n/)
    .filter((line) => !BANK_DETAIL_LINE.test(line.trim()))
    .join("\n");
  return kept.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * 从客户名称里提取英文部分作为「客户名字」：去掉中文与全角字符，
 * 只保留英文字母、数字与公司名常见符号（& . , ' -），并压缩多余空格。
 * 用于新建 / 编辑客户档案时自动带出，用户仍可手动修改。
 */
export function extractEnglishName(value: string): string {
  return String(value ?? "")
    // 非 ASCII（中文、全角标点等）先统一替换为空格
    .replace(/[^\x20-\x7e]+/g, " ")
    .replace(/[^A-Za-z0-9&.,'\-\s]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s.,'\-]+|[\s,'\-]+$/g, "")
    .trim();
}

export function joinParts(parts: Array<string | null | undefined>, separator = " / "): string {
  return parts
    .map((part) => String(part ?? "").trim())
    .filter(Boolean)
    .join(separator);
}

/** 规格 + 单位；规格本身已包含单位时不重复追加 */
export function specWithUnit(spec: string, unit: string): string {
  const specText = String(spec ?? "").trim();
  const unitText = String(unit ?? "").trim();
  if (!unitText) {
    return specText;
  }
  if (!specText) {
    return unitText;
  }
  const normalized = specText.toLowerCase().replace(/\s+/g, "");
  const unitLower = unitText.toLowerCase().replace(/\s+/g, "");
  if (normalized.endsWith(unitLower)) {
    return specText;
  }
  return `${specText} ${unitText}`;
}

/** 去掉无意义的小数位：1000.000 -> 1,000；1.2500 -> 1.25 */
export function formatDecimal(
  value: string | number,
  options: { minFractionDigits?: number; maxFractionDigits?: number } = {},
): string {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    return "0";
  }
  return parsed.toLocaleString("en-US", {
    minimumFractionDigits: options.minFractionDigits ?? 0,
    maximumFractionDigits: options.maxFractionDigits ?? 3,
  });
}

export function formatMoneyValue(value: string | number): string {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    return "0.00";
  }
  return parsed.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/**
 * 非金额数值展示（MOQ、数量、包装数量、箱数、毛净重、体积等）：
 * 按录入值原样展示，只去掉尾部无意义的 0（600.000 -> 600，12.2500 -> 12.25），
 * 不额外补 .00 / .0000。非数字文本原样返回。
 */
export function formatInputNumber(value: string | number | null | undefined): string {
  const raw = String(value ?? "").trim();
  if (!raw) {
    return "";
  }
  if (!/^[-+]?\d+(?:\.\d+)?$/.test(raw)) {
    return raw;
  }
  let normalized = raw.replace(/^([-+]?)0+(?=\d)/, "$1");
  if (normalized.includes(".")) {
    normalized = normalized.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  }
  return normalized === "" || normalized === "-0" || normalized === "+0" ? "0" : normalized;
}

/** 金额类输入框回显：统一保留 2 位小数（180.0000 -> 180.00），空值保持空串 */
export function formatMoneyInput(value: string | number | null | undefined): string {
  const raw = String(value ?? "").trim();
  if (!raw) {
    return "";
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    return raw;
  }
  return parsed.toFixed(2);
}

export function moneyText(value: string | number, currency: string): string {
  const code = String(currency ?? "").trim().toUpperCase();
  return code ? `${code} ${formatMoneyValue(value)}` : formatMoneyValue(value);
}

export function quantityText(value: string | number, unit: string): string {
  const unitText = String(unit ?? "").trim();
  return `${formatDecimal(value)}${unitText ? ` ${unitText}` : ""}`;
}

export function unitPriceText(value: string | number, currency: string, unit: string): string {
  const unitText = String(unit ?? "").trim();
  return `${moneyText(value, currency)}${unitText ? ` / ${unitText}` : ""}`;
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** ISO / yyyy-mm-dd -> 04 December 2026 */
export function formatContractDate(value: string): string {
  const raw = String(value ?? "").trim();
  if (!raw) {
    return "";
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (!match) {
    return raw;
  }
  const month = MONTHS[Number(match[2]) - 1];
  if (!month) {
    return raw;
  }
  return `${match[3]} ${month} ${match[1]}`;
}

/** rg_AU -> AU；其它值原样返回 */
export function countryIso2(value: string): string {
  const raw = String(value ?? "").trim();
  if (!raw) {
    return "";
  }
  return raw.toLowerCase().startsWith("rg_") ? raw.slice(3).toUpperCase() : raw.toUpperCase();
}

let englishRegions: Intl.DisplayNames | null | undefined;

/** 尽量把国家编码/中文名转成英文名；无法识别时回退原值 */
export function englishCountryName(value: string): string {
  const raw = String(value ?? "").trim();
  if (!raw) {
    return "";
  }
  const iso2 = countryIso2(raw);
  if (!/^[A-Z]{2}$/.test(iso2)) {
    return raw;
  }
  if (englishRegions === undefined) {
    try {
      englishRegions = new Intl.DisplayNames(["en"], { type: "region" });
    } catch {
      englishRegions = null;
    }
  }
  try {
    const name = englishRegions?.of(iso2) ?? "";
    return name && name !== iso2 ? name : raw;
  } catch {
    return raw;
  }
}

/** 运输方式：历史合同存的是中文标签，对外单据统一转英文 */
const SHIPPING_MODE_EN: Record<string, string> = {
  海运: "Sea",
  空运: "Air",
  陆运: "Land",
  快递: "Express",
  多式联运: "Multimodal",
  sm_sea: "Sea",
  sm_air: "Air",
  sm_land: "Land",
  sm_express: "Express",
  sm_multimodal: "Multimodal",
};

export function englishShippingMode(value: string): string {
  const raw = String(value ?? "").trim();
  if (!raw) {
    return "";
  }
  return SHIPPING_MODE_EN[raw] ?? raw;
}

export interface PaymentDetailLine {
  label: string;
  value: string;
}

/**
 * 固定收款账户的对外展示行：只展示当前付款方式对应的字段，
 * 空字段自动省略，避免合同 PDF 出现空白行。
 */
export function paymentDetailLines(
  snapshot: Record<string, string> | null | undefined,
): PaymentDetailLine[] {
  if (!snapshot) {
    return [];
  }
  const value = (key: string) => String(snapshot[key] ?? "").trim();
  const lines: PaymentDetailLine[] = [
    { label: "Beneficiary", value: value("beneficiary") },
    { label: "Bank Name", value: value("bankName") },
    { label: "Bank Address", value: value("bankAddress") },
    { label: "Account No.", value: value("accountNumber") },
    { label: "SWIFT Code", value: value("swiftCode") },
    { label: "PayPal Account", value: value("paypalEmail") },
    { label: "Receiver Name", value: value("wuReceiverName") },
    { label: "Receiver Country", value: value("wuReceiverCountry") },
    { label: "Receiver Phone", value: value("wuReceiverPhone") },
  ];
  return lines.filter((line) => line.value);
}

export interface OutwardIssue {
  key: string;
  label: string;
}

/** 检查对外字段里的中文，返回问题清单 */
export function collectCjkIssues(
  fields: Array<{ key: string; label: string; value: string | null | undefined }>,
): OutwardIssue[] {
  return fields
    .filter((field) => containsCjk(String(field.value ?? "")))
    .map((field) => ({ key: field.key, label: field.label }));
}
