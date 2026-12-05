/**
 * 报价阶梯价：纯函数模块，客户端与服务端共用。
 *
 * - tiers 以字符串保存，避免金额在 JSON/浮点转换中产生精度漂移；
 * - minQty / unitPrice 必填，maxQty 为空表示“以上”；
 * - 第一档最低数量必须等于 MOQ，保证 MOQ 有明确对应价格。
 */

export interface QuotePriceTier {
  minQty: string;
  maxQty: string;
  unitPrice: string;
}

export const EMPTY_QUOTE_TIER: QuotePriceTier = {
  minQty: "",
  maxQty: "",
  unitPrice: "",
};

function toNumber(value: string | null | undefined): number | null {
  const raw = String(value ?? "").trim();
  if (!raw) {
    return null;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 统一清洗 jsonb/表单里的档位数组，忽略完全空白的行 */
export function normalizeQuoteTiers(raw: unknown): QuotePriceTier[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .map((item) => {
      const source = (item ?? {}) as Record<string, unknown>;
      const text = (key: string) =>
        typeof source[key] === "string" || typeof source[key] === "number"
          ? String(source[key]).trim()
          : "";
      return {
        minQty: text("minQty"),
        maxQty: text("maxQty"),
        unitPrice: text("unitPrice"),
      };
    })
    .filter((tier) => tier.minQty || tier.maxQty || tier.unitPrice);
}

/** 按最低数量排序，便于展示与校验 */
export function sortQuoteTiers(tiers: QuotePriceTier[]): QuotePriceTier[] {
  return [...tiers].sort((a, b) => {
    const left = toNumber(a.minQty) ?? Number.MAX_SAFE_INTEGER;
    const right = toNumber(b.minQty) ?? Number.MAX_SAFE_INTEGER;
    return left - right;
  });
}

/** 校验阶梯价；返回中文错误信息，通过时返回 null */
export function validateQuoteTiers(
  tiers: QuotePriceTier[],
  options: { moqQty?: string } = {},
): string | null {
  if (tiers.length === 0) {
    return "请至少添加一档阶梯报价";
  }

  const moq = toNumber(options.moqQty);
  if (options.moqQty !== undefined && moq === null) {
    return "MOQ 必须是数字";
  }

  let previousMax: number | null = null;
  for (let index = 0; index < tiers.length; index += 1) {
    const tier = tiers[index];
    const min = toNumber(tier.minQty);
    const max = tier.maxQty.trim() ? toNumber(tier.maxQty) : null;
    const price = toNumber(tier.unitPrice);

    if (min === null || min <= 0) {
      return `第 ${index + 1} 档最低数量必须大于 0`;
    }
    if (tier.maxQty.trim() && max === null) {
      return `第 ${index + 1} 档最高数量必须是数字`;
    }
    if (max !== null && max < min) {
      return `第 ${index + 1} 档最高数量不能小于最低数量`;
    }
    if (price === null || price < 0) {
      return `第 ${index + 1} 档单价必须是不小于 0 的数字`;
    }
    if (index < tiers.length - 1 && max === null) {
      return "只有最后一档可以不填最高数量";
    }
    if (previousMax !== null && min <= previousMax) {
      return `第 ${index + 1} 档与上一档数量区间重叠`;
    }
    previousMax = max;
  }

  if (moq !== null) {
    const firstMin = toNumber(tiers[0].minQty);
    if (firstMin !== null && firstMin < moq) {
      return "第一档最低数量不能低于 MOQ";
    }
    if (firstMin !== null && firstMin > moq) {
      return "第一档最低数量必须等于 MOQ，才能展示 MOQ 对应价格";
    }
  }

  return null;
}

/** 首档单价；没有档位时回退单价格 */
export function firstTierPrice(tiers: QuotePriceTier[], fallback = ""): string {
  const first = sortQuoteTiers(tiers)[0];
  return first?.unitPrice?.trim() || fallback;
}

/** MOQ 对应价格：取覆盖 MOQ 的档位，找不到时回退首档价 */
export function moqTierPrice(tiers: QuotePriceTier[], moqQty: string, fallback = ""): string {
  const moq = toNumber(moqQty);
  if (moq === null || tiers.length === 0) {
    return firstTierPrice(tiers, fallback);
  }
  const hit = sortQuoteTiers(tiers).find((tier) => {
    const min = toNumber(tier.minQty);
    const max = tier.maxQty.trim() ? toNumber(tier.maxQty) : null;
    return min !== null && min <= moq && (max === null || max >= moq);
  });
  return hit?.unitPrice?.trim() || firstTierPrice(tiers, fallback);
}

/** 数量区间文案，如 200-499 pcs、1,000+ pcs */
export function tierRangeLabel(tier: QuotePriceTier, unit: string): string {
  const min = Number(tier.minQty);
  const max = tier.maxQty.trim() ? Number(tier.maxQty) : null;
  const format = (value: number) => value.toLocaleString("en-US");
  const minText = Number.isFinite(min) ? format(min) : tier.minQty;
  const unitText = unit.trim();
  if (max !== null && Number.isFinite(max)) {
    return `${minText}-${format(max)}${unitText ? ` ${unitText}` : ""}`;
  }
  return `${minText}+${unitText ? ` ${unitText}` : ""}`;
}

/** 阶梯价摘要，用于列表/预览的一行提示 */
export function tierSummary(tiers: QuotePriceTier[], unit: string): string {
  if (tiers.length === 0) {
    return "";
  }
  const sorted = sortQuoteTiers(tiers);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const min = Number(first.minQty);
  const max = last.maxQty.trim() ? Number(last.maxQty) : null;
  if (!Number.isFinite(min)) {
    return `${sorted.length} tiers`;
  }
  const maxText =
    max !== null && Number.isFinite(max) ? max.toLocaleString("en-US") : "∞";
  return `${min.toLocaleString("en-US")}-${maxText}${unit ? ` ${unit}` : ""} · ${sorted.length} tiers`;
}
