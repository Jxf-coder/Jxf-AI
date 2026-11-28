/**
 * 客户社媒链接：数据结构、默认平台与归一化。
 *
 * 数据库里存 jsonb 数组（迁移 0096），元素固定为 { platform, url, note }。
 * 前端（SocialLinksEditor）与服务端（createAccount / updateAccount）共用这一份归一化，
 * 保证「新增 / 编辑 / 详情展示」三处的取值口径一致。
 */

export interface SocialLink {
  /** 平台类型，如 LinkedIn / WhatsApp；自由填写时回落为「其他」 */
  platform: string;
  /** 主页或沟通链接；未写协议时自动补 https:// */
  url: string;
  /** 备注（选填），如「老板本人」「售前对接」 */
  note: string;
}

/** 常用平台：下拉候选，允许「其他」自定义 */
export const SOCIAL_PLATFORMS = [
  "LinkedIn",
  "WhatsApp",
  "Facebook",
  "Instagram",
  "TikTok",
  "X / Twitter",
  "YouTube",
  "WeChat",
  "其他",
] as const;

/** 单客户最多保存的链接条数，避免表单被无限拉长 */
export const SOCIAL_LINK_MAX = 20;

function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 只认 http(s)；用户粘贴 linkedin.com/in/xx 这类裸域名时补全协议 */
function withScheme(url: string): string {
  if (/^https?:\/\//i.test(url)) {
    return url;
  }
  return `https://${url.replace(/^\/+/, "")}`;
}

function safeParseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * 归一化社媒链接：支持数组或 JSON 文本入参，丢弃空链接、截断超长字段、限制条数。
 * 表单提交的是 JSON 文本，服务端再次调用本函数，避免前端被绕过后写入脏结构。
 */
export function normalizeSocialLinks(raw: unknown): SocialLink[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? safeParseJson(raw)
      : null;
  if (!Array.isArray(list)) {
    return [];
  }

  const links: SocialLink[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const record = item as Record<string, unknown>;
    const url = asText(record.url).slice(0, 500);
    if (!url) {
      continue;
    }
    links.push({
      platform: asText(record.platform).slice(0, 40) || "其他",
      url: withScheme(url),
      note: asText(record.note).slice(0, 120),
    });
    if (links.length >= SOCIAL_LINK_MAX) {
      break;
    }
  }
  return links;
}

/** 审计与只读展示用的一行摘要 */
export function socialLinksSummary(links: readonly SocialLink[]): string {
  return links
    .map((link) => `${link.platform || "其他"}：${link.url}`)
    .join("；")
    .slice(0, 500);
}
