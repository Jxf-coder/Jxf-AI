/**
 * 本地分级存储（当前阶段）。
 *
 * 物理路径：public/uploads/{业务分段}/{业务分段}/{标准目录}/{文件名}
 * 数据库只存相对 key（`uploads/...`），与磁盘目录一一对应。
 * 业务目录规范见 `src/lib/storage/layout.ts`，key 安全校验见 `src/lib/storage/keys.ts`。
 *
 * 红线：
 * - 只允许写 `public/uploads/` 之下，`..`、`.`、绝对路径与控制字符一律拒绝；
 * - 目录段做规范化（去空白 / 保留中英文数字），空值落兜底段，保证每级目录都存在。
 */

import { copyFile, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  UPLOAD_KEY_PREFIX,
  assertSafeStorageKey,
  safeSegment,
} from "@/lib/storage/keys";

export { safeSegment } from "@/lib/storage/keys";

const UPLOAD_ROOT = path.join(process.cwd(), "public", "uploads");
const KEY_PREFIX = UPLOAD_KEY_PREFIX;

const CONTENT_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  doc: "application/msword",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  json: "application/json",
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  xml: "application/xml",
  log: "text/plain; charset=utf-8",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
};

/** 按分段拼 key；非法段回落到兜底值，保证磁盘目录始终存在 */
export function uploadKey(parts: {
  department: string;
  /** 二级分段（业务含义由调用方决定，如岗位、产品类别、documents 等） */
  role: string;
  folder: string;
  filename: string;
}): string {
  return [
    KEY_PREFIX.replace(/\/$/, ""),
    safeSegment(parts.department, "dept"),
    safeSegment(parts.role, "unassigned"),
    safeSegment(parts.folder, "folder"),
    safeSegment(parts.filename, "file"),
  ].join("/");
}

/** 存储根目录（仅用于暂存清理等需要遍历目录的场景，业务读写请使用 key 接口） */
export function storageRootPath(): string {
  return UPLOAD_ROOT;
}

/**
 * 把相对 key 解析为绝对路径：
 * 先做 key 校验（拒绝穿越/绝对路径），再确认绝对路径仍在 uploads 根目录之下。
 */
export function resolveStoragePath(key: string): string {
  const normalized = assertSafeStorageKey(key);
  const absolute = path.join(process.cwd(), "public", ...normalized.split("/"));
  if (absolute !== UPLOAD_ROOT && !absolute.startsWith(`${UPLOAD_ROOT}${path.sep}`)) {
    throw new Error(`非法存储路径：${key}`);
  }
  return absolute;
}

export async function putObject(key: string, body: Uint8Array): Promise<void> {
  const target = resolveStoragePath(key);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, body);
}

export async function getObject(key: string): Promise<{ body: Uint8Array; contentType: string }> {
  const target = resolveStoragePath(key);
  const body = new Uint8Array(await readFile(target));
  const extension = path.extname(target).replace(/^\./, "").toLowerCase();
  return { body, contentType: CONTENT_TYPES[extension] ?? "application/octet-stream" };
}

/**
 * 移动对象（同卷 rename，跨设备降级为复制 + 删除）。
 * 用于产品图片从个人暂存目录搬到产品正式目录，避免暂存清理误删已绑定图片。
 */
export async function moveObject(fromKey: string, toKey: string): Promise<void> {
  const source = resolveStoragePath(fromKey);
  const target = resolveStoragePath(toKey);
  if (source === target) {
    return;
  }
  await mkdir(path.dirname(target), { recursive: true });
  try {
    await rename(source, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") {
      throw error;
    }
    await copyFile(source, target);
    await unlink(source).catch(() => undefined);
  }
}

/** 删除对象：文件本就不存在时视为成功；非本地存储的旧 key（如对象存储路径）直接跳过 */
export async function deleteObject(key: string): Promise<void> {
  if (!key.startsWith(KEY_PREFIX)) {
    return;
  }
  let target: string;
  try {
    target = resolveStoragePath(key);
  } catch {
    // 畸形/越界 key 一律不落地删除，避免把历史脏数据变成崩溃
    return;
  }
  await unlink(target).catch(() => undefined);
}
