/**
 * 顶栏待办铃铛计数（交接审批 / 客户领用申请 / 提醒中心）。
 *
 * 三个计数都是 RLS 裁剪后的实时聚合，单次成本很低但每次渲染都会打库。
 * 这里加 10 秒进程内缓存：
 * - 命中缓存时不再占用连接，多人并发下显著降低重复计数；
 * - 用户自己的写操作（审批、提醒状态流转）会主动清空缓存，保证"我处理完角标立刻掉"；
 * - 跨用户的变化（别人提交的申请）最多滞后 10 秒，角标属于提示性数据，可接受。
 *
 * 三个查询仍按「单连接串行 await」执行，不引入并发查询。
 */

import type { UserContext } from "@/lib/db/user-context";
import { withUserContext } from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";

export interface ShellBellCounts {
  approvals: number;
  claimApprovals: number;
  reminders: number;
}

/** 缓存有效期：角标允许的滞后上限 */
const BELL_CACHE_TTL_MS = 10_000;

const cache = new Map<string, { value: ShellBellCounts; expiresAt: number }>();

/** 缓存键必须覆盖 RLS 作用域，避免不同部门 / 权限版本之间串号 */
function cacheKey(context: UserContext): string {
  return [
    context.tenantId,
    context.userId,
    context.activeMembershipId ?? "",
    context.permissionVersion,
  ].join("|");
}

/** 写操作后清空全部缓存：计数来源分散，整体失效比精确失效更安全且成本可忽略 */
export function invalidateShellBellCounts(): void {
  cache.clear();
}

async function queryBellCounts(context: UserContext): Promise<ShellBellCounts> {
  return withUserContext(context, async (client) => {
    const counts: ShellBellCounts = { approvals: 0, claimApprovals: 0, reminders: 0 };

    // 顶栏待审批铃铛：非 L1 由数据库函数直接返回 0
    const approvalResult = await client.query<{ count: number }>(
      "select app.pending_approval_count() as count",
    );
    counts.approvals = approvalResult.rows[0]?.count ?? 0;

    // 客户领用申请：L1 全部、L2 只看本部门 L3 的申请，排除自己提交的
    const claimCount = await client.query<{ count: number }>(
      `select count(*)::int as count
         from crm_claim_requests r
         join crm_accounts a
           on a.id = r.account_id
          and a.pool_status = 'public'
          and a.archived_at is null
        where r.tenant_id = $1
          and r.status = 'pending'
          and r.requester_user_id <> app.current_user_id()
          and (
            app.current_access_level() = 'L1'
            or (app.current_access_level() = 'L2'
                and app.can_write(r.department_id)
                and app.effective_access_level(r.requester_user_id) = 'L3')
          )`,
      [context.tenantId],
    );
    counts.claimApprovals = claimCount.rows[0]?.count ?? 0;

    // 提醒中心未处理数：可见范围由 reminders RLS 按负责人与部门裁剪
    try {
      const reminderCount = await client.query<{ count: number }>(
        `select count(*)::int as count
           from reminders
          where tenant_id = $1
            and status in ('open', 'snoozed')
            and (snoozed_until is null or snoozed_until <= now())`,
        [context.tenantId],
      );
      counts.reminders = reminderCount.rows[0]?.count ?? 0;
    } catch (error) {
      log("warn", "layout_reminder_count_failed", { error: errorMessage(error) });
    }

    return counts;
  });
}

/** 读取铃铛计数：优先命中 10 秒缓存；失败时降级为 0，绝不拖垮外壳 */
export async function loadShellBellCounts(context: UserContext): Promise<ShellBellCounts> {
  const key = cacheKey(context);
  const now = Date.now();

  const hit = cache.get(key);
  if (hit && hit.expiresAt > now) {
    return hit.value;
  }

  try {
    const value = await queryBellCounts(context);
    cache.set(key, { value, expiresAt: Date.now() + BELL_CACHE_TTL_MS });
    // 顺手清掉过期条目，避免长期运行后 Map 无限增长
    for (const [entryKey, entry] of cache) {
      if (entry.expiresAt <= now) {
        cache.delete(entryKey);
      }
    }
    return value;
  } catch (error) {
    log("error", "layout_bell_counts_failed", {
      error: errorMessage(error),
      request_id: context.requestId ?? null,
    });
    return { approvals: 0, claimApprovals: 0, reminders: 0 };
  }
}
