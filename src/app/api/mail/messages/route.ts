import { auth } from "@/auth";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { loadMailCenterData, resolveMailListQuery } from "@/lib/mail/list";
import { errorMessage, log } from "@/lib/logger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 邮件列表只读接口：筛选参数与邮件页完全一致，查询与页面同源。
 *
 * - 会话 cookie 鉴权，withUserContext 内执行，可见性完全由 RLS 判定；
 * - `snapshot` 参数从 P0 起即可传入，P0 忽略，P1 按 updated_at 冻结第 2 页起的结果；
 * - 不产生任何写入，响应 `Cache-Control: no-store`。
 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const context = await resolveUserContext(session.user.id);
  const url = new URL(request.url);
  const params: Record<string, string> = {};
  url.searchParams.forEach((value, key) => {
    params[key] = value;
  });
  const query = resolveMailListQuery(params);

  try {
    const data = await withUserContext(context, (client) =>
      loadMailCenterData(client, context, query),
    );
    if (!data) {
      return Response.json({ error: "forbidden" }, { status: 403 });
    }
    return Response.json(
      {
        messages: data.messages,
        total: data.total,
        counts: data.counts,
        page: data.page,
        pageSize: data.pageSize,
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    log("warn", "mail_messages_list_failed", { error: errorMessage(error) });
    return Response.json({ error: "list_failed" }, { status: 500 });
  }
}
