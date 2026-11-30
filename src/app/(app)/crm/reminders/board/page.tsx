import Link from "next/link";
import { headers } from "next/headers";

import { Alert } from "@/components/ui/alert";
import { btnGhost, emptyState, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { loadReminderBoard } from "./load";
import { ReminderBoardClient } from "./ReminderBoardClient";
import type { ReminderBoard } from "./types";

export const dynamic = "force-dynamic";

function Notice({ children }: { children: string }) {
  return (
    <section className={pageWrap}>
      <Alert tone="warning">{children}</Alert>
      <div className="mt-3">
        <Link href="/crm/reminders" className={btnGhost}>
          返回提醒中心
        </Link>
      </div>
    </section>
  );
}

export default async function ReminderBoardPage() {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法查看看板。</div>
      </section>
    );
  }
  if (context.accessLevel !== "L1" && context.accessLevel !== "L2") {
    return <Notice>团队看板仅对 L1 / L2 开放；你的提醒请到提醒中心查看。</Notice>;
  }

  const board = await withUserContext(context, async (client): Promise<ReminderBoard | null> => {
    const permissions = await resolveContextPermissions(client, context);
    if (!permissions.grants.has("crm:reminder_read")) {
      return null;
    }
    return loadReminderBoard(client, context.tenantId);
  });

  if (!board) {
    return <Notice>当前账号没有「查看提醒」权限，无法查看看板。</Notice>;
  }

  return <ReminderBoardClient initial={board} />;
}
