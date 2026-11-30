import type { ReactNode } from "react";

import { headers } from "next/headers";

import { requireSession } from "@/lib/auth/session";
import { canAccessMergeArchive } from "@/lib/crm/merge-archive-access";
import { resolveUserContext } from "@/lib/db/user-context";

import { CrmTabs } from "./CrmTabs";

/**
 * 外贸CRM 板块外壳：侧栏只有「外贸CRM」一个入口，
 * 客户 / 产品 / 报价 / 合同 / 邮件 在这排页签里切换，具体页面在其下方渲染。
 *
 * 「已合并档案核对」是单用户白名单功能：菜单项按白名单隐藏，
 * 页面与 Server Action 另有独立守卫，不依赖这里的隐藏。
 */
export default async function CrmLayout({ children }: { children: ReactNode }) {
  let canMergeArchive = false;
  try {
    const user = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(user.userId, requestId);
    canMergeArchive = canAccessMergeArchive(context.userId);
  } catch {
    // 上下文解析失败时按“无权限”降级，不影响 CRM 其它页面
    canMergeArchive = false;
  }

  return (
    <div className="w-full">
      <div className="mb-5">
        <CrmTabs canMergeArchive={canMergeArchive} />
      </div>
      {children}
    </div>
  );
}
