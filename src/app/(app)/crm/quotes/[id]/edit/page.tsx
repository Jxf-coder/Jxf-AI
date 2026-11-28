import { headers } from "next/headers";

import { emptyState, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { QuoteEditorPage } from "../../QuoteEditorPage";

export const dynamic = "force-dynamic";

/** 编辑报价单：整页编辑器，路由参数为报价单 id */
export default async function EditQuotePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法编辑报价。</div>
      </section>
    );
  }

  const grants = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    return permissions.grants;
  });

  if (!grants.has("trade:quote_write")) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有「维护报价」权限，无法编辑报价单。</div>
      </section>
    );
  }

  return (
    <QuoteEditorPage
      quoteId={id}
      canPrice={grants.has("trade:price_read")}
      canFx={grants.has("trade:fx_lock_read")}
      currentUserName={session.name}
      currentUserLevel={context.accessLevel}
      currentUserId={session.userId}
    />
  );
}
