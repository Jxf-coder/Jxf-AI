/**
 * 客户去重：服务端探针封装与统一文案。
 *
 * 查重规则与索引在 db/policies/081_crm_dedup.sql：
 *   邮箱（企业域）跨档案 / 同档案联系人邮箱重复 / 电话跨档案 = 硬拦截；
 *   纯短号、名称 + 国家相同 = 强提醒。
 * 模糊相似提醒在 db/policies/083_crm_dedup_fuzzy.sql：
 *   名称高度相似、邮箱本地部分高度相似（均要求同国家 / 地区）= 强提醒。
 * 隐私：跨档案命中只拿得到负责人掩码，不返回客户名、编码与联系方式。
 */

import type { PoolClient } from "pg";

export type DedupField = "email" | "phone" | "mobile" | "whatsapp" | "name" | "region";

export type DedupReason =
  | "email"
  | "phone"
  | "same_account_email"
  | "short_phone"
  | "name_country"
  | "name_similar"
  | "email_similar";

export interface DedupHit {
  reason: DedupReason;
  /** 负责人掩码（首字 + *），同档案内命中为 null */
  owner: string | null;
  /** 命中的具体输入项：电话组命中时用于定位到正确的输入框 */
  key?: DedupField | null;
}

export interface DedupProbeResult {
  block: DedupHit[];
  warn: DedupHit[];
}

/** 强提醒条目：前端据此弹确认框，确认后带 confirmWarnings 重新提交 */
export interface DedupWarning {
  field: DedupField;
  reason: DedupReason;
  owner: string | null;
  message: string;
}

export interface DedupProbeInput {
  scope: "account" | "contact";
  email?: string | null;
  phone?: string | null;
  mobile?: string | null;
  whatsapp?: string | null;
  name?: string | null;
  region?: string | null;
  excludeAccountId?: string | null;
  excludeContactId?: string | null;
}

/** 模糊相似探针入参：只比较名称与邮箱本地部分，且要求同国家 / 地区 */
export interface DedupFuzzyInput {
  name?: string | null;
  region?: string | null;
  email?: string | null;
  excludeAccountId?: string | null;
}

export function normalizeDedupEmail(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

export function normalizeDedupPhone(value: string | null | undefined): string {
  return (value ?? "").replace(/[^0-9]/g, "");
}

export const DEDUP_DOMAIN_MAX_LENGTH = 120;

/** 免尾缀域名归一：小写、去协议、去 @ 前缀、去首尾斜杠与空格 */
export function normalizeDedupDomain(value: string | null | undefined): string {
  return (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^@+/, "")
    .replace(/^[/\s]+|[/\s]+$/g, "");
}

/** 域名校验：通过返回 null，否则返回可直接展示的中文原因 */
export function validateDedupDomain(value: string | null | undefined): string | null {
  const domain = normalizeDedupDomain(value);
  if (!domain) {
    return "域名必填";
  }
  if (domain.length > DEDUP_DOMAIN_MAX_LENGTH) {
    return `域名不超过 ${DEDUP_DOMAIN_MAX_LENGTH} 个字符`;
  }
  if (!domain.includes(".") || /\s/.test(domain)) {
    return "域名格式不正确（需包含点且不含空白）";
  }
  return null;
}

/** 同一租户下按邮箱/电话键串行，避免预览通过后并发写入重复档案 */
export async function crmDedupLock(
  client: PoolClient,
  tenantId: string,
  keys: (string | null | undefined)[],
): Promise<void> {
  const normalized = keys.filter((key): key is string => Boolean(key && key.trim()));
  if (normalized.length === 0) {
    return;
  }
  await client.query("select app.crm_dedup_lock($1, $2::text[])", [tenantId, normalized]);
}

export async function probeDedup(
  client: PoolClient,
  input: DedupProbeInput,
): Promise<DedupProbeResult> {
  const result = await client.query<{ result: DedupProbeResult | null }>(
    `select app.crm_dedup_probe(
       $1, $2, $3, $4, $5, $6, $7, $8, $9
     ) as result`,
    [
      input.scope,
      input.email ?? null,
      input.phone ?? null,
      input.mobile ?? null,
      input.whatsapp ?? null,
      input.name ?? null,
      input.region ?? null,
      input.excludeAccountId ?? null,
      input.excludeContactId ?? null,
    ],
  );
  const payload = result.rows[0]?.result;
  return {
    block: Array.isArray(payload?.block) ? payload.block : [],
    warn: Array.isArray(payload?.warn) ? payload.warn : [],
  };
}

/** 模糊相似探针：只产生强提醒（block 恒为空），同名 / 同邮箱由精确规则负责 */
export async function probeDedupFuzzy(
  client: PoolClient,
  input: DedupFuzzyInput,
): Promise<DedupProbeResult> {
  const result = await client.query<{ result: { warn?: DedupHit[] } | null }>(
    `select app.crm_dedup_fuzzy_warnings($1, $2, $3, $4) as result`,
    [
      input.name ?? null,
      input.region ?? null,
      input.email ?? null,
      input.excludeAccountId ?? null,
    ],
  );
  const payload = result.rows[0]?.result;
  return {
    block: [],
    warn: Array.isArray(payload?.warn) ? payload.warn : [],
  };
}

export function dedupFieldOf(hit: DedupHit): DedupField {
  if (hit.key) {
    return hit.key;
  }
  switch (hit.reason) {
    case "email":
    case "same_account_email":
    case "email_similar":
      return "email";
    case "phone":
    case "short_phone":
      return "phone";
    case "name_country":
    case "name_similar":
      return "name";
  }
}

export function dedupHitMessage(hit: DedupHit): string {
  // 无负责人时数据库掩码兜底为 *，文案按无负责人处理，避免出现「负责人：*」
  const owner = hit.owner && hit.owner !== "*" ? `（负责人：${hit.owner}）` : "";
  switch (hit.reason) {
    case "email":
      return `该邮箱已属于其他客户档案${owner}，本次保存已中止；如确为同一客户，请使用客户合并。`;
    case "phone":
      return `该电话已属于其他客户档案${owner}，本次保存已中止；如确为同一客户，请使用客户合并。`;
    case "same_account_email":
      return "该邮箱已被本档案的其他联系人使用，请修改后再保存。";
    case "short_phone":
      return "电话是 7–10 位纯短号且没有国码/区号，判重可能不准确，请确认后继续。";
    case "name_country":
      return `客户名称与国家/地区和已有客户一致${owner}，请确认是否重复建档。`;
    case "name_similar":
      return `客户名称与已有客户高度相似${owner}，请确认是否重复建档。`;
    case "email_similar":
      return `邮箱与已有客户的邮箱高度相似${owner}，请确认是否重复建档。`;
  }
}

export function toDedupWarnings(result: DedupProbeResult): DedupWarning[] {
  return result.warn.map((hit) => ({
    field: dedupFieldOf(hit),
    reason: hit.reason,
    owner: hit.owner,
    message: dedupHitMessage(hit),
  }));
}

/** 合并精确与模糊提醒：同一字段同一负责人只保留一条，精确规则优先 */
export function mergeDedupWarnings(
  primary: DedupWarning[],
  extra: DedupWarning[],
): DedupWarning[] {
  const seen = new Set<string>();
  const merged: DedupWarning[] = [];
  for (const item of [...primary, ...extra]) {
    const key = `${item.field}|${item.owner ?? ""}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    merged.push(item);
  }
  return merged;
}

/** 硬拦截：取第一条命中，连同应定位的字段 */
export function dedupBlockOf(
  result: DedupProbeResult,
): { field: DedupField; message: string } | null {
  const hit = result.block[0];
  if (!hit) {
    return null;
  }
  return { field: dedupFieldOf(hit), message: dedupHitMessage(hit) };
}

/** 强提醒汇总文案：一次提交只弹一个确认框 */
export function dedupWarningSummary(warnings: DedupWarning[]): string {
  if (warnings.length === 0) {
    return "";
  }
  return warnings.map((item) => item.message).join("\n");
}
