import type { UserContext } from "@/lib/db/user-context";
import { loadShellBellCounts } from "@/lib/bell-counts";

import { BellMenu } from "./BellMenu";

/**
 * 顶栏铃铛数据：在独立事务里串行读取 9 个计数（保持单连接串行约定），
 * 由 layout 的 Suspense 边界流式补齐，不阻塞外壳与页面首屏。
 * 计数带 10 秒进程内缓存（见 lib/bell-counts），命中时不占用连接。
 */
export async function BellSlot({
  context,
  canManage,
  canReminder,
}: {
  context: UserContext;
  canManage: boolean;
  canReminder: boolean;
}) {
  const counts = await loadShellBellCounts(context);

  return (
    <BellMenu
      pendingApprovals={counts.approvals}
      pendingClaimApprovals={counts.claimApprovals}
      pendingMergeApprovals={counts.mergeApprovals}
      pendingQuoteApprovals={counts.quoteApprovals}
      pendingContractApprovals={counts.contractApprovals}
      pendingSampleApprovals={counts.sampleApprovals}
      pendingShareApprovals={counts.shareApprovals}
      pendingNotifications={counts.notifications}
      pendingReminders={counts.reminders}
      canManage={canManage}
      canReminder={canReminder}
    />
  );
}
