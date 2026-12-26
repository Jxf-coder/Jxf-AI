import { auth } from "@/auth";
import { loadShellBellCounts, type ShellBellCounts } from "@/lib/bell-counts";
import { resolveUserContext } from "@/lib/db/user-context";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

const ZERO_COUNTS: ShellBellCounts = {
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

/**
 * 顶栏铃铛计数刷新接口：供客户端在提醒等写操作成功后或定时轮询时拉取最新角标。
 * 计数由 RLS 按当前用户裁剪；`fresh=1` 绕过服务端 10 秒缓存强制重算。
 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return new Response("Unauthorized", { status: 401 });
  }

  const fresh = new URL(request.url).searchParams.get("fresh") === "1";
  const context = await resolveUserContext(session.user.id);
  if (!context.accessLevel) {
    return Response.json(ZERO_COUNTS, { headers: NO_STORE });
  }

  const counts = await loadShellBellCounts(context, { fresh });
  return Response.json(counts, { headers: NO_STORE });
}
