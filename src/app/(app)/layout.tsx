import { cookies, headers } from "next/headers";
import { Suspense } from "react";

import { PermissionProvider } from "@/components/permissions/PermissionProvider";
import { BellSlot } from "@/components/shell/BellSlot";
import { Shell } from "@/components/shell/Shell";
import { ToastViewport } from "@/components/ui/toast";
import { requireSession } from "@/lib/auth/session";
import { canAccessMergeArchive } from "@/lib/crm/merge-archive-access";
import {
  resolveUserContext,
  withUserContext,
  type ActiveMembership,
  type UserContext,
} from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";
import { resolveContextPermissions } from "@/lib/permissions/server";
import { toPermissionSnapshot } from "@/lib/permissions/snapshot";
import { getPublicBranding } from "@/lib/settings/store";
import { SIDEBAR_COLLAPSED_COOKIE } from "@/lib/shell/sidebar-state";
import type { PermissionSnapshot } from "@/types/permission";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const branding = await getPublicBranding();
  // 「已合并档案核对」白名单：CRM 顶部导航在 Shell 内渲染，需由这里透传
  const canMergeArchive = canAccessMergeArchive(user.userId);
  // 侧栏折叠偏好由 Cookie 携带：首屏服务端就按收起态输出，避免挂载后再切换造成闪动
  const sidebarCollapsed = (await cookies()).get(SIDEBAR_COLLAPSED_COOKIE)?.value === "1";

  let context: UserContext | null = null;
  let accessLevel: string | null = null;
  let activeDepartmentId: string | null = null;
  let memberships: ActiveMembership[] = [];
  let snapshot: PermissionSnapshot | null = null;
  let pendingWorkReviews = 0;
  let canManage = false;
  let canReminder = false;

  try {
    const current = await resolveUserContext(user.userId, requestId);
    context = current;
    accessLevel = current.accessLevel;
    activeDepartmentId = current.activeDepartmentId;
    memberships = current.activeMemberships;

    if (current.accessLevel) {
      try {
        // 授权解析在同一事务内完成；页面后续调用会命中请求级缓存，不再重复查授权表。
        // 铃铛里的 3 个计数已下沉到 BellSlot，由 Suspense 流式补齐，不占用首屏关键路径。
        const resolved = await withUserContext(current, async (client) => {
          const actor = await resolveContextPermissions(client, current);
          // AI 员工「待验收」数字：工作项表未建时降级为 0
          const workCount = await client.query<{ count: number }>(
            `select case when to_regclass('public.work_items') is null then 0
                         else (select count(*)::int from work_items where status = 'waiting_review')
                    end as count`,
          );
          return { actor, workReviews: workCount.rows[0]?.count ?? 0 };
        });
        snapshot = toPermissionSnapshot(resolved.actor);
        pendingWorkReviews = resolved.workReviews;
        canManage = resolved.actor.grants.has("member:manage");
        canReminder = resolved.actor.grants.has("crm:reminder_read");
      } catch (error) {
        log("error", "layout_permissions_failed", {
          error: errorMessage(error),
          request_id: requestId ?? null,
        });
      }
    }
  } catch (error) {
    log("error", "layout_context_failed", { error: errorMessage(error), request_id: requestId ?? null });
  }

  return (
    <PermissionProvider snapshot={snapshot}>
      <Shell
        email={user.email}
        name={user.name}
        siteName={branding.siteName}
        accessLevel={accessLevel}
        activeDepartmentId={activeDepartmentId}
        memberships={memberships.map((membership) => ({
          departmentId: membership.departmentId,
          departmentName: membership.departmentName,
          level: membership.level,
        }))}
        pendingWorkReviews={pendingWorkReviews}
        initialSidebarCollapsed={sidebarCollapsed}
        canMergeArchive={canMergeArchive}
        bellSlot={
          context && accessLevel ? (
            <Suspense fallback={<span className="topbar-bell" aria-hidden />}>
              <BellSlot context={context} canManage={canManage} canReminder={canReminder} />
            </Suspense>
          ) : null
        }
      >
        {children}
      </Shell>
      <ToastViewport />
    </PermissionProvider>
  );
}
