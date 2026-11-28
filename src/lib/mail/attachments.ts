/**
 * 邮件附件存取：复用 public/uploads 与 storage/local.ts。
 *
 * - 库里只存 storage_key、MIME、大小与 sha256；
 * - key 的穿越/绝对路径校验统一走 storage/keys.ts，目录归属统一走 storage/layout.ts；
 * - 读取前由调用方先做权限校验（RLS / 资源能力），本模块只负责物理安全。
 */

import { safeSegment, getObject, putObject, uploadKey } from "@/lib/storage/local";
import { assertSafeStorageKey } from "@/lib/storage/keys";
import { isMailStorageKey } from "@/lib/storage/layout";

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
  const normalized = assertSafeStorageKey(key);
  if (!isMailStorageKey(normalized)) {
    throw new Error("附件路径不在允许的存储目录内");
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
