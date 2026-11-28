/**
 * 目录预填上传目标：把左侧目录的一次点击解析成「产品类别 / 目录」。
 *
 * 权限红线：
 * - 不再由用户选择部门：写入部门固定为当前任用部门，跨部门不可预填；
 * - 产品类别必须真实存在（来自 CRM「产品类别设置」），避免把资料挂到不存在的类别；
 * - 所有上传统一按公司共享建档：L1 直接生效，其他人提交 L1 审批后才跨部门可见。
 */

import type { UserContext } from "@/lib/db/user-context";
import { withUserContext } from "@/lib/db/user-context";
import { loadCategoryIndex, type CategoryEntry } from "@/lib/knowledge/categories";
import {
  DEFAULT_DOCUMENT_FOLDER,
  folderLabel,
  isUploadableFolder,
  type FolderKey,
} from "@/lib/knowledge/folders";

export interface UploadTargetParams {
  folder?: string | null;
  /** 产品类别 id；缺省表示「公司资料（共享）」通用资料 */
  category?: string | null;
}

export interface UploadTarget {
  ok: true;
  departmentId: string;
  departmentName: string;
  /** 产品类别 id；空串表示未分类 */
  categoryId: string;
  /** 产品类别完整路径；空串表示未分类 */
  categoryName: string;
  folderKey: FolderKey;
  folderLabel: string;
  /** 是否上传到「公司资料（共享）」 */
  isShared: boolean;
  /** 非 L1 选择共享：需要 L1 审批后才真正共享 */
  needsApproval: boolean;
}

export interface UploadTargetError {
  ok: false;
  message: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 解析上传目标：归属部门（固定为当前任用部门）+ 产品类别 + 标准目录。
 *
 * 权限红线：
 * - 不再由用户选择部门：写入部门固定为当前任用部门，跨部门不可预填；
 * - 产品类别必须真实存在（来自 CRM「产品类别设置」）；
 * - 所有上传默认按公司共享建档：L1 直接生效，其他人提交审批后才跨部门可见。
 */
export async function resolveUploadTarget(
  context: UserContext,
  params: UploadTargetParams,
): Promise<UploadTarget | UploadTargetError> {
  const departmentId = context.activeDepartmentId;
  if (!departmentId) {
    return { ok: false, message: "当前账号没有有效部门上下文，无法确定上传目标" };
  }

  const categoryId = (params.category ?? "").trim().slice(0, 64);
  if (params.folder === "99-trash") {
    return { ok: false, message: "99-回收站只能由删除产生，不能作为上传目录" };
  }
  const folderKey: FolderKey = isUploadableFolder(params.folder) ? params.folder : DEFAULT_DOCUMENT_FOLDER;
  if (categoryId && !UUID_RE.test(categoryId)) {
    return { ok: false, message: "产品类别参数不合法" };
  }

  return withUserContext(context, async (client) => {
    const department = await client.query<{ id: string; name: string }>(
      `select id, name from departments where id = $1`,
      [departmentId],
    );
    const row = department.rows[0];
    if (!row) {
      return { ok: false as const, message: "该部门不存在或当前账号无权访问" };
    }

    let categoryPath = "";
    if (categoryId) {
      // 类别只做存在性校验：RLS 已把 product_categories 限定在本租户
      const categories = await loadCategoryIndex(client);
      const category: CategoryEntry | undefined = categories.byId.get(categoryId);
      if (!category) {
        return { ok: false as const, message: "产品类别不存在或已删除，请重新选择" };
      }
      categoryPath = category.path;
    }

    return {
      ok: true as const,
      departmentId: row.id,
      departmentName: row.name,
      categoryId,
      categoryName: categoryPath,
      folderKey,
      folderLabel: folderLabel(folderKey),
      isShared: true,
      needsApproval: context.accessLevel !== "L1",
    };
  });
}
