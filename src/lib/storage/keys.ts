/**
 * 存储 key 的统一安全层。
 *
 * 库里只存相对 key（`uploads/...`），物理文件落在 `public/uploads` 之下。
 * 所有业务目录（产品图片、企业抬头 LOGO、报价单附件/导出、邮件附件等）
 * 都必须经过本模块生成与校验 key，避免各处自定义前缀导致口径漂移：
 * - 只允许 `uploads/` 前缀；
 * - 拒绝 `..`、`.`、空段、反斜杠、绝对路径、控制字符与超长 key；
 * - 目录段与文件名统一清洗，文件名带时间戳 + 随机串防重名。
 */

import { randomUUID } from "node:crypto";

export const UPLOAD_KEY_PREFIX = "uploads/";
export const MAX_STORAGE_KEY_LENGTH = 512;
export const MAX_SEGMENT_LENGTH = 64;
export const MAX_FILENAME_LENGTH = 160;

export class StorageKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageKeyError";
  }
}

/** 目录段：只保留中英文、数字与 ._-，其余折成 - */
export function safeSegment(value: string, fallback: string): string {
  const cleaned = value
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, MAX_SEGMENT_LENGTH);
  return cleaned || fallback;
}

/** 统一归一化：全角转半角、反斜杠转正斜杠、去首尾空白 */
export function normalizeStorageKey(key: string): string {
  return key.normalize("NFKC").replace(/\\/g, "/").trim();
}

/**
 * 读取/写入/删除前的最后一道 key 校验，返回归一化后的 key。
 * 任何越界、穿越或畸形 key 一律抛错（fail-closed）。
 */
export function assertSafeStorageKey(key: string): string {
  if (typeof key !== "string" || !key.trim()) {
    throw new StorageKeyError("存储路径不能为空");
  }
  const normalized = normalizeStorageKey(key);
  if (normalized.length > MAX_STORAGE_KEY_LENGTH) {
    throw new StorageKeyError("存储路径过长");
  }
  if (!normalized.startsWith(UPLOAD_KEY_PREFIX)) {
    throw new StorageKeyError("存储路径不在允许的目录内");
  }
  if (normalized.startsWith("/") || normalized.includes("..") || normalized.includes("//")) {
    throw new StorageKeyError("存储路径包含非法字符");
  }
  // 控制字符（含 NUL）会破坏文件系统调用，直接拒绝
  if (/[\u0000-\u001f\u007f]/.test(normalized)) {
    throw new StorageKeyError("存储路径包含非法字符");
  }
  const segments = normalized.split("/");
  // 至少 `uploads/<文件名>`
  if (segments.length < 2) {
    throw new StorageKeyError("存储路径缺少文件名");
  }
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new StorageKeyError("存储路径包含非法段");
  }
  if (segments[0] !== "uploads") {
    throw new StorageKeyError("存储路径不在允许的目录内");
  }
  return normalized;
}

/** 拆出归一化后的目录段（首段固定为 uploads，末段为文件名） */
export function storageKeySegments(key: string): string[] {
  return assertSafeStorageKey(key).split("/");
}

/** key 是否位于指定目录前缀（前缀需以 `/` 结尾）之下 */
export function isUnderStoragePrefix(key: string, prefix: string): boolean {
  const normalizedKey = normalizeStorageKey(key);
  const normalizedPrefix = normalizeStorageKey(prefix);
  if (!normalizedKey || !normalizedPrefix) {
    return false;
  }
  if (!normalizedKey.startsWith(normalizedPrefix)) {
    return false;
  }
  try {
    assertSafeStorageKey(normalizedKey);
  } catch {
    return false;
  }
  return true;
}

/** 判断 key 是否落在某个业务目录内；越界的畸形 key 直接视为不归属 */
export function assertStorageKeyWithin(key: string, prefix: string, label: string): string {
  const normalized = assertSafeStorageKey(key);
  if (!isUnderStoragePrefix(normalized, prefix)) {
    throw new StorageKeyError(`${label}不在允许的存储目录内`);
  }
  return normalized;
}

export function storageKeyExtension(key: string): string {
  const base = assertSafeStorageKey(key).split("/").pop() ?? "";
  const index = base.lastIndexOf(".");
  return index > 0 ? base.slice(index + 1).toLowerCase() : "";
}

/** 文件名清洗：去掉目录成分与控制字符，保留扩展名 */
export function sanitizeFilename(name: string, fallback = "file"): string {
  const base = normalizeStorageKey(name).split("/").pop() ?? "";
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-.]+/, "")
    .slice(0, MAX_FILENAME_LENGTH)
    .replace(/[-.]+$/, "");
  if (!cleaned) {
    return fallback;
  }
  // 纯扩展名（如 `.png`）也按非法名处理
  return cleaned.replace(/^\.+/, "") || fallback;
}

/**
 * 生成防重名文件名：`<时间戳>-<随机串>-<清洗后的原名>`。
 * 时间戳 + 随机串同时保留，既保证可读性也避免同一毫秒内的碰撞。
 */
export function uniqueFilename(
  name: string,
  options: { now?: number; random?: string } = {},
): string {
  const now = options.now ?? Date.now();
  const token = (options.random ?? randomUUID().replace(/-/g, "")).slice(0, 8) || "00000000";
  const safe = sanitizeFilename(name, "file");
  // 保留扩展名在末尾，便于按后缀推断 MIME
  const dot = safe.lastIndexOf(".");
  const stem = dot > 0 ? safe.slice(0, dot) : safe;
  const extension = dot > 0 ? safe.slice(dot) : "";
  return `${now}-${token}-${stem.slice(0, 100)}${extension}`;
}
