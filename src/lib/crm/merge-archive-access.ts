/**
 * 「已合并档案核对」页面的单用户白名单。
 *
 * 为什么不用权限键：
 * - `authorize` 对 L1 直接放行（L1 是根用户），新增权限键无法只限某一个人；
 * - 个人授权接口明确拒绝 L1 目标，无法给 L1 做“单用户授权”。
 *
 * 因此用环境变量显式列出允许访问的用户 UUID，默认空集合 = 所有人都不能用（fail-closed）。
 * 该变量只影响本页面，不参与其它权限判定。
 */

export const MERGE_ARCHIVE_ENV_KEY = "JXF_MERGE_ARCHIVE_USER_IDS";

function parseUserIds(raw: string | undefined): Set<string> {
  const ids = new Set<string>();
  for (const item of (raw ?? "").split(",")) {
    const value = item.trim();
    if (value) {
      ids.add(value);
    }
  }
  return ids;
}

/** 当前部署允许访问该页面的用户集合；空集合表示功能关闭 */
export function mergeArchiveUserIds(): Set<string> {
  return parseUserIds(process.env[MERGE_ARCHIVE_ENV_KEY]);
}

/** 页面、Server Action 与菜单共用同一判定 */
export function canAccessMergeArchive(userId: string | null | undefined): boolean {
  if (!userId) {
    return false;
  }
  return mergeArchiveUserIds().has(userId);
}
