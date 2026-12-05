/**
 * 对外单据（报价/合同）的统一英文展示口径。
 *
 * 纯函数，客户端预览与服务端 PDF/XLSX 共用，避免多处各拼一套。
 */

const CJK_PATTERN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;

export function containsCjk(value: string): boolean {
  return CJK_PATTERN.test(value);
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
