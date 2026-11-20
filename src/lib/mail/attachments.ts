/**
 * 邮件附件存取：复用 public/uploads 与 storage/local.ts。
 *
 * - 库里只存 storage_key、MIME、大小与 sha256；
 * - key 必须位于 uploads/ 之下，拒绝 `..`、反斜杠、绝对路径与 URL 编码穿越；
 * - 读取前由调用方先做权限校验（RLS / 资源能力），本模块只负责物理安全。
 */

import { safeSegment, getObject, putObject, uploadKey } from "@/lib/storage/local";

const KEY_PREFIX = "uploads/";

export function mailAttachmentKey(input: {
  accountId: string;
  messageId: string;
  filename: string;
  sha256?: string | null;
}): string {
  const prefix = input.sha256?.trim().slice(0, 12) || "file";
  const filename = safeSegment(`${prefix}-${input.filename}`, "attachment");
  return uploadKey({
    department: "mail",
    role: input.accountId,
    folder: input.messageId,
    filename,
  });
}

/** 读取/下载前的最后一道路径校验，防止 `../` 与编码穿越 */
export function assertSafeMailStorageKey(key: string): string {
  const normalized = key.normalize("NFKC").replace(/\\/g, "/").trim();
  if (!normalized.startsWith(KEY_PREFIX)) {
    throw new Error("附件路径不在允许的存储目录内");
  }
  if (normalized.includes("..") || normalized.includes("//") || normalized.startsWith("/")) {
    throw new Error("附件路径包含非法字符");
  }
  const segments = normalized.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new Error("附件路径包含非法段");
  }
  return normalized;
}

export async function putMailAttachment(key: string, body: Uint8Array): Promise<void> {
  await putObject(assertSafeMailStorageKey(key), body);
}

export async function readMailAttachment(
  key: string,
): Promise<{ body: Uint8Array; contentType: string }> {
  return getObject(assertSafeMailStorageKey(key));
}
