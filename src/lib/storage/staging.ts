/**
 * 暂存目录过期清理。
 *
 * 暂存目录（如 `product-image-staging/`）只用于「已选文件、尚未保存」的短暂停留：
 * - 产品图片绑定成功后会移动到产品正式目录，暂存目录里剩下的都是未绑定文件；
 * - 关页、断网、直接换文件等场景会在暂存目录留下孤儿文件，需要按 TTL 兜底清理；
 * - 清理范围严格限定为「当前租户 + 当前用户」的暂存目录，不跨用户、不跨租户；
 * - 数据库仍引用的 key 一律跳过，避免误删仍在使用的文件。
 */

import { readdir, rmdir, stat, unlink } from "node:fs/promises";
import type { Dirent } from "node:fs";
import path from "node:path";

import { errorMessage, log } from "@/lib/logger";
import { storageRootPath } from "@/lib/storage/local";
import { PRODUCT_IMAGE_STAGING_FOLDER } from "@/lib/storage/layout";
import { safeSegment } from "@/lib/storage/keys";

/** 暂存文件有效期：超过 24 小时未绑定即视为垃圾 */
export const STAGING_TTL_MS = 24 * 60 * 60 * 1000;

/** 清理任务的最小触发间隔：同一进程内每小时最多扫一次 */
const PURGE_INTERVAL_MS = 60 * 60 * 1000;

let lastPurgeAt = 0;
let purging = false;

/** 当前用户暂存目录的绝对路径；越界直接返回 null（fail-closed） */
function stagingDirectory(tenantId: string, userId: string): string | null {
  const root = storageRootPath();
  const directory = path.join(
    root,
    safeSegment(tenantId, "tenant"),
    safeSegment(userId, "user"),
    PRODUCT_IMAGE_STAGING_FOLDER,
  );
  const within = directory.startsWith(`${root}${path.sep}`);
  return within ? directory : null;
}

/** 绝对路径转回相对 key（如 `uploads/<租户>/<用户>/product-image-staging/x.png`） */
function keyOf(root: string, absolute: string): string {
  return ["uploads", ...path.relative(root, absolute).split(path.sep)].join("/");
}

/**
 * 清理指定用户暂存目录中超过 TTL 的文件。
 * 只遍历该用户的 product-image-staging 目录，`protectedKeys` 中的文件一律保留。
 */
export async function purgeExpiredStagingFiles(options: {
  tenantId: string;
  userId: string;
  protectedKeys?: ReadonlySet<string>;
  ttlMs?: number;
  now?: number;
}): Promise<{ directories: number; removed: number }> {
  const directory = stagingDirectory(options.tenantId, options.userId);
  if (!directory) {
    return { directories: 0, removed: 0 };
  }
  const root = storageRootPath();
  const cutoff = (options.now ?? Date.now()) - (options.ttlMs ?? STAGING_TTL_MS);

  let entries: Dirent[];
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    // 目录不存在（从未上传过）/ 无权访问：视为没有需要清理的文件
    return { directories: 0, removed: 0 };
  }

  let removed = 0;
  for (const entry of entries) {
    // 只处理普通文件，跳过符号链接与子目录，避免清理越界
    if (entry.isSymbolicLink() || !entry.isFile()) {
      continue;
    }
    const absolute = path.join(directory, entry.name);
    if (options.protectedKeys?.has(keyOf(root, absolute))) {
      continue;
    }
    const info = await stat(absolute).catch(() => null);
    if (!info || info.mtimeMs > cutoff) {
      continue;
    }
    const deleted = await unlink(absolute)
      .then(() => true)
      .catch(() => false);
    if (deleted) {
      removed += 1;
    }
  }

  // 清空后顺手移除空目录（非空时 rmdir 会失败，安全忽略）
  await rmdir(directory).catch(() => undefined);
  return { directories: 1, removed };
}

/**
 * 上传链路上的顺带清理：进程内每小时最多一次，失败只记日志、不影响请求。
 * `loadProtectedKeys` 只在真正执行清理时调用，避免每次上传都多查一次库。
 */
export function scheduleStagingPurge(options: {
  tenantId: string;
  userId: string;
  loadProtectedKeys: () => Promise<string[]>;
}): void {
  const now = Date.now();
  if (purging || now - lastPurgeAt < PURGE_INTERVAL_MS) {
    return;
  }
  purging = true;
  lastPurgeAt = now;

  void (async () => {
    const protectedKeys = new Set(await options.loadProtectedKeys());
    const { directories, removed } = await purgeExpiredStagingFiles({
      tenantId: options.tenantId,
      userId: options.userId,
      protectedKeys,
    });
    if (removed > 0) {
      log("info", "staging_purge_done", { directories, removed });
    }
  })()
    .catch((error) => {
      log("warn", "staging_purge_failed", { error: errorMessage(error) });
    })
    .finally(() => {
      purging = false;
    });
}
