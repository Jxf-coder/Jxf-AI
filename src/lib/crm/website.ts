/**
 * 公司网址（Website）规范化。
 *
 * 统一口径：
 * - 允许留空；
 * - 允许不带协议头的域名（`example.com`、`www.example.com`）与带 `http(s)://` 的完整地址；
 * - 只接受 http / https，拒绝 `javascript:`、`data:`、`mailto:` 等非网页协议；
 * - 入库统一为 `https://` 开头的规范化 URL，并折叠重复协议头（避免 `https://https://`）；
 * - 展示时去掉协议头，保持清爽易读；跳转链接统一走 `websiteHref`。
 */

const INVALID_MESSAGE = "公司网址格式不正确，例如 example.com 或 https://example.com";

/** 主机名：至少两段、允许端口，拒绝空格与非法字符 */
const HOST_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::\d{1,5})?$/i;

/**
 * 规范化公司网址：空值返回 null，非法值抛错。
 * 返回值形如 `https://example.com/path`。
 */
export function normalizeWebsite(raw: string | null | undefined): string | null {
  const input = (raw ?? "").normalize("NFKC").trim();
  if (!input) {
    return null;
  }
  // 空格、控制字符一律视为非法（避免把标题/说明粘进网址）
  if (/[\s\u0000-\u001f\u007f]/.test(input)) {
    throw new Error(INVALID_MESSAGE);
  }

  // 带 `://` 的协议只放行 http / https；`javascript:` 这类无斜杠协议单独拦截
  const scheme = input.match(/^([a-z][a-z0-9+.-]*):\/\//i)?.[1]?.toLowerCase() ?? "";
  if (scheme && scheme !== "http" && scheme !== "https") {
    throw new Error(INVALID_MESSAGE);
  }
  if (/^(?:javascript|data|vbscript|file|mailto|tel|ftp|ws|wss|blob):/i.test(input)) {
    throw new Error(INVALID_MESSAGE);
  }

  // 折叠重复协议头：https://https://example.com → example.com
  let value = input.replace(/^(?:https?:\/\/)+/i, "").replace(/^\/+/, "");
  if (!value) {
    throw new Error(INVALID_MESSAGE);
  }

  // 分隔主机与路径/查询/锚点，仅对主机做小写与格式校验
  const boundary = value.search(/[/?#]/);
  const host = (boundary >= 0 ? value.slice(0, boundary) : value).toLowerCase();
  const rest = boundary >= 0 ? value.slice(boundary) : "";
  if (!HOST_PATTERN.test(host)) {
    throw new Error(INVALID_MESSAGE);
  }

  return `https://${host}${rest}`;
}

/** 生成可跳转链接：非法或空值返回 null（前端据此决定是否渲染链接） */
export function websiteHref(raw: string | null | undefined): string | null {
  try {
    return normalizeWebsite(raw);
  } catch {
    return null;
  }
}

/** 展示用文案：去掉协议头与末尾斜杠，如 `example.com/about` */
export function websiteDisplay(raw: string | null | undefined): string {
  const href = websiteHref(raw);
  if (!href) {
    return "";
  }
  return href.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}
