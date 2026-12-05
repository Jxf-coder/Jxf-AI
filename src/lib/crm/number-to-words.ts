/**
 * 英文金额大写：纯函数，供合同 PDF 使用。
 * 示例：USD 20800.5 -> "US Dollars Twenty Thousand Eight Hundred and Fifty Cents Only"
 */

const ONES = [
  "",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
  "Thirteen",
  "Fourteen",
  "Fifteen",
  "Sixteen",
  "Seventeen",
  "Eighteen",
  "Nineteen",
];

const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function underThousand(value: number): string {
  const parts: string[] = [];
  const hundreds = Math.floor(value / 100);
  const remainder = value % 100;
  if (hundreds > 0) {
    parts.push(`${ONES[hundreds]} Hundred`);
  }
  if (remainder > 0) {
    if (remainder < 20) {
      parts.push(ONES[remainder]);
    } else {
      const ten = Math.floor(remainder / 10);
      const one = remainder % 10;
      parts.push(one > 0 ? `${TENS[ten]}-${ONES[one]}` : TENS[ten]);
    }
  }
  return parts.join(" ");
}

/** 0 <= value < 1,000,000,000,000 */
export function integerToEnglish(value: number): string {
  const n = Math.floor(Math.abs(value));
  if (n === 0) {
    return "Zero";
  }
  const units = [
    { size: 1_000_000_000, label: "Billion" },
    { size: 1_000_000, label: "Million" },
    { size: 1_000, label: "Thousand" },
    { size: 1, label: "" },
  ];
  const parts: string[] = [];
  let remainder = n;
  for (const unit of units) {
    const chunk = Math.floor(remainder / unit.size);
    remainder %= unit.size;
    if (chunk > 0) {
      parts.push(`${underThousand(chunk)}${unit.label ? ` ${unit.label}` : ""}`);
    }
  }
  return parts.join(" ");
}

const CURRENCY_WORDS: Record<string, { main: string; cent: string }> = {
  USD: { main: "US Dollars", cent: "Cents" },
  EUR: { main: "Euros", cent: "Cents" },
  GBP: { main: "Pounds Sterling", cent: "Pence" },
  CNY: { main: "Chinese Yuan", cent: "Fen" },
  AUD: { main: "Australian Dollars", cent: "Cents" },
  CAD: { main: "Canadian Dollars", cent: "Cents" },
  HKD: { main: "Hong Kong Dollars", cent: "Cents" },
  JPY: { main: "Japanese Yen", cent: "Sen" },
};

export function amountInWords(value: string | number, currency: string): string {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    return "";
  }
  const code = String(currency ?? "").trim().toUpperCase();
  const words = CURRENCY_WORDS[code] ?? { main: code || "Currency", cent: "Cents" };
  const absolute = Math.abs(parsed);
  const whole = Math.floor(absolute + 1e-8);
  const cents = Math.round((absolute - whole) * 100);
  const wholeText = integerToEnglish(whole);
  const centText = cents > 0 ? ` and ${integerToEnglish(cents)} ${words.cent}` : "";
  return `${words.main} ${wholeText}${centText} Only`;
}
