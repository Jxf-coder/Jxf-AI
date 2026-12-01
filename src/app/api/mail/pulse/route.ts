import { auth } from "@/auth";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { loadMailCounts, loadMailVersion, resolveMailListQuery } from "@/lib/mail/list";
import { allowPulseRequest } from "@/lib/mail/pulse-limit";
import { errorMessage, log } from "@/lib/logger";
import { resolveContextPermissions } from "@/lib/permissions/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface PulseAccountRow {
  id: string;
  email: string;
  last_sync_at: Date | null;
  last_new_at: Date | null;
  locked: boolean;
}

/**
 * 邮件状态 pulse：账号最近同步时间、租约占用与当前筛选范围的内容版本。
 *
 * - `version` 与 GET /api/mail/messages 使用完全相同的筛选条件，前端据此判断是否静默替换；
 * - `counts` 为左侧文件夹计数（只按账号过滤，与页面一致）；
 * - 账号与计数范围由 RLS 决定，只读，响应 `Cache-Control: no-store`。
 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  // 会话级兜底限流：10 秒最多 3 次，超出直接 429，前端按「跳过本轮」处理
  if (!allowPulseRequest(session.user.id)) {
    return Response.json(
      { error: "too_many_requests" },
      { status: 429, headers: { "cache-control": "no-store", "retry-after": "10" } },
    );
  }

  const context = await resolveUserContext(session.user.id);
  const url = new URL(request.url);
  const params: Record<string, string> = {};
  url.searchParams.forEach((value, key) => {
    params[key] = value;
  });
  const query = resolveMailListQuery(params);

  try {
    const data = await withUserContext(context, async (client) => {
      const permissions = await resolveContextPermissions(client, context);
      if (
        !permissions.grants.has("mail:account_read") &&
        !permissions.grants.has("mail:account_manage")
      ) {
        return null;
      }

      const accounts = await client.query<PulseAccountRow>(
        `select a.id, a.email, a.last_sync_at, a.last_new_at,
                (a.sync_lock_until is not null and a.sync_lock_until > now()) as locked
           from mail_accounts a
          where a.tenant_id = $1
          order by a.created_at`,
        [context.tenantId],
      );
      const counts = await loadMailCounts(client, context, query.accountId);
      const version = await loadMailVersion(client, context, query);
      return { accounts: accounts.rows, counts, version };
    });

    if (!data) {
      return Response.json({ error: "forbidden" }, { status: 403 });
    }

    return Response.json(
      {
        version: data.version,
        accounts: data.accounts.map((row) => ({
          id: row.id,
          lastSyncAt: row.last_sync_at ? row.last_sync_at.toISOString() : null,
          lastNewAt: row.last_new_at ? row.last_new_at.toISOString() : null,
          locked: Boolean(row.locked),
        })),
        counts: data.counts,
        serverTime: new Date().toISOString(),
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    log("warn", "mail_pulse_failed", { error: errorMessage(error) });
    return Response.json({ error: "pulse_failed" }, { status: 500 });
  }
}
