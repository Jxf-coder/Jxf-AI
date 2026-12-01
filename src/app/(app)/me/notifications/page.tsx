import { headers } from "next/headers";

import { emptyState, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";

import { NotificationsClient, type NotificationItem } from "./NotificationsClient";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

interface NotificationQueryRow {
  id: string;
  title: string;
  body: string;
  path: string | null;
  read_at: Date | null;
  created_at: Date;
}

export default async function NotificationsPage() {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法查看通知。</div>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const rows = await client.query<NotificationQueryRow>(
      `select id, title, body, path, read_at, created_at
         from user_notifications
        where tenant_id = $1
          and user_id = app.current_user_id()
        order by created_at desc
        limit $2`,
      [context.tenantId, PAGE_SIZE],
    );
    const unread = await client.query<{ count: number }>(
      `select count(*)::int as count
         from user_notifications
        where tenant_id = $1
          and user_id = app.current_user_id()
          and read_at is null`,
      [context.tenantId],
    );
    return { rows: rows.rows, unread: unread.rows[0]?.count ?? 0 };
  });

  const items: NotificationItem[] = data.rows.map((row) => ({
    id: row.id,
    title: row.title,
    body: row.body,
    path: row.path,
    unread: row.read_at === null,
    createdAt: new Date(row.created_at).toISOString(),
  }));

  return (
    <section className={pageWrap}>
      <NotificationsClient items={items} unread={data.unread} />
    </section>
  );
}
