/**
 * 顶栏待办铃铛计数（交接审批 / 客户领用 / 合并 / 报价 / 合同 / 寄样 / 知识共享 / 站内通知 / 提醒中心）。
 *
 * 九个计数都是 RLS 裁剪后的实时聚合，单次成本很低但每次渲染都会打库。
 * 这里加 10 秒进程内缓存：
 * - 命中缓存时不再占用连接，多人并发下显著降低重复计数；
 * - 用户自己的写操作（审批、提醒状态流转、合并/报价提交与审批、通知已读）会主动清空缓存，保证"我处理完角标立刻掉"；
 * - 跨用户的变化（别人提交的申请、别人给我发的通知）最多滞后 10 秒，角标属于提示性数据，可接受。
 *
 * 九个查询仍按「单连接串行 await」执行，不引入并发查询。
 */

import type { UserContext } from "@/lib/db/user-context";
import { withUserContext } from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";

export interface ShellBellCounts {
  approvals: number;
  claimApprovals: number;
  /** 待我审批的客户合并申请 */
  mergeApprovals: number;
  /** 待我审批的报价单（L3→L2、L2→L1） */
  quoteApprovals: number;
  /** 待我审批的合同 */
  contractApprovals: number;
  /** 待我审批的寄样单 */
  sampleApprovals: number;
  /** 待 L1 审批的知识库公司共享 */
  shareApprovals: number;
  /** 我的未读站内通知 */
  notifications: number;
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
    const counts: ShellBellCounts = {
      approvals: 0,
      claimApprovals: 0,
      mergeApprovals: 0,
      quoteApprovals: 0,
      contractApprovals: 0,
      sampleApprovals: 0,
      shareApprovals: 0,
      notifications: 0,
      reminders: 0,
    };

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

    // 客户合并申请：口径与审批中心、app.crm_merge_decide 一致（排除自己提交的）
    const mergeCount = await client.query<{ count: number }>(
      `select count(*)::int as count
         from crm_merge_requests r
        where r.tenant_id = $1
          and r.status = 'pending'
          and r.requester_user_id <> app.current_user_id()
          and (
            app.current_access_level() = 'L1'
            or (app.current_access_level() = 'L2'
                and r.requester_level = 'L3'
                and app.can_write(r.department_id))
          )`,
      [context.tenantId],
    );
    counts.mergeApprovals = mergeCount.rows[0]?.count ?? 0;

    // 报价单：与 app.quote_decide 一致，L2 批 L3、L1 批 L2，排除自己提交的
    const quoteCount = await client.query<{ count: number }>(
      `select count(*)::int as count
         from quotes q
        where q.tenant_id = $1
          and q.approval_status = 'pending'
          and q.submitted_by <> app.current_user_id()
          and (
            (app.current_access_level() = 'L1' and q.submitted_level = 'L2')
            or (app.current_access_level() = 'L2'
                and q.submitted_level = 'L3'
                and app.can_write(q.department_id))
          )`,
      [context.tenantId],
    );
    counts.quoteApprovals = quoteCount.rows[0]?.count ?? 0;

    // 合同：仅对持有合同审批权限的人计数，可见范围由 contracts 的 RLS 裁剪
    const contractCount = await client.query<{ count: number }>(
      `select count(*)::int as count
         from contracts
        where tenant_id = $1
          and status = 'pending_approval'
          and app.has_permission_key('trade:contract_approve')`,
      [context.tenantId],
    );
    counts.contractApprovals = contractCount.rows[0]?.count ?? 0;

    // 寄样单：L1 全部、L2 只看本部门 L3 提交，排除自己提交的（与 app.sample_shipment_decide 一致）
    const sampleCount = await client.query<{ count: number }>(
      `select count(*)::int as count
         from sample_shipments s
        where s.tenant_id = $1
          and s.status = 'pending_approval'
          and s.submitted_by <> app.current_user_id()
          and (
            app.current_access_level() = 'L1'
            or (app.current_access_level() = 'L2'
                and s.submitted_level = 'L3'
                and app.can_write(s.department_id))
          )`,
      [context.tenantId],
    );
    counts.sampleApprovals = sampleCount.rows[0]?.count ?? 0;

    // 知识库公司共享：仅 L1 审批，文档与知识卡两类来源合计
    const shareCount = await client.query<{ count: number }>(
      `select case
                when app.current_access_level() = 'L1' then (
                  (select count(*) from documents
                    where tenant_id = $1 and share_status = 'pending_approval' and deleted_at is null)
                  + (select count(*) from knowledge_cards
                      where tenant_id = $1 and share_status = 'pending_approval' and status <> 'dropped')
                )
                else 0
              end::int as count`,
      [context.tenantId],
    );
    counts.shareApprovals = shareCount.rows[0]?.count ?? 0;

    // 站内通知未读：只看本人（RLS 已按 user_id 限定，这里显式再收一次）
    const notificationCount = await client.query<{ count: number }>(
      `select count(*)::int as count
         from user_notifications
        where tenant_id = $1
          and user_id = app.current_user_id()
          and read_at is null`,
      [context.tenantId],
    );
    counts.notifications = notificationCount.rows[0]?.count ?? 0;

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

/** 读取铃铛计数：优先命中 10 秒缓存；fresh=true 时绕过缓存直接重算；失败时降级为 0，绝不拖垮外壳 */
export async function loadShellBellCounts(
  context: UserContext,
  options: { fresh?: boolean } = {},
): Promise<ShellBellCounts> {
  const key = cacheKey(context);
  const now = Date.now();

  if (!options.fresh) {
    const hit = cache.get(key);
    if (hit && hit.expiresAt > now) {
      return hit.value;
    }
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
    return {
      approvals: 0,
      claimApprovals: 0,
      mergeApprovals: 0,
      quoteApprovals: 0,
      contractApprovals: 0,
      sampleApprovals: 0,
      shareApprovals: 0,
      notifications: 0,
      reminders: 0,
    };
  }
}
