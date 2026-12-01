import { headers } from "next/headers";

import { emptyState, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import {
  loadMailCenterData,
  resolveMailDeepLinkParams,
  resolveMailListQuery,
} from "@/lib/mail/list";
import type { MailCrmOption } from "@/lib/mail/types";

import { MailCenterClient } from "./MailCenterClient";

export const dynamic = "force-dynamic";

interface CrmOptionRow {
  id: string;
  name: string;
  code: string;
}

export default async function MailCenterPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法查看邮件。</div>
      </section>
    );
  }

  const params = await searchParams;
  // 列表、筛选与计数与 GET /api/mail/messages 共用同一套查询
  const query = resolveMailListQuery(params);
  const { focusMessageId, initialBackfillCrmAccountId } = resolveMailDeepLinkParams(params);

  const data = await withUserContext(context, async (client) => {
    // 同一事务连接上严格顺序 await
    const center = await loadMailCenterData(client, context, query);
    if (!center) {
      return null;
    }
    const crmOptions = await client.query<CrmOptionRow>(
      `select id, name, code
         from crm_accounts
        where tenant_id = $1 and archived_at is null
        order by name
        limit 300`,
      [context.tenantId],
    );
    return { center, crmOptions: crmOptions.rows };
  });

  if (!data) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有邮件查看权限，请联系上级管理员授权。</div>
      </section>
    );
  }

  const { center } = data;
  const crmOptions: MailCrmOption[] = data.crmOptions.map((row) => ({
    id: row.id,
    name: row.name,
    code: row.code,
  }));
  const canOrganize = center.accounts.some((row) => row.canManage);
  const pulseIntervalRaw = Number.parseInt(process.env.MAIL_PULSE_INTERVAL_MS ?? "", 10);
  const pulseIntervalMs = Number.isFinite(pulseIntervalRaw)
    ? Math.max(5_000, Math.min(300_000, pulseIntervalRaw))
    : 20_000;

  return (
    <MailCenterClient
      accounts={center.accounts}
      counts={center.counts}
      messages={center.messages}
      total={center.total}
      page={center.page}
      pageSize={center.pageSize}
      folder={query.folder}
      accountId={query.accountId}
      query={query.query}
      unreadOnly={query.unreadOnly}
      attachmentsOnly={query.attachmentsOnly}
      range={query.range}
      snapshot={query.snapshot}
      initialVersion={center.version}
      pulseEnabled={process.env.MAIL_PULSE_ENABLED === "1"}
      pulseIntervalMs={pulseIntervalMs}
      pulseHidden={process.env.MAIL_PULSE_HIDDEN === "1"}
      sseEnabled={process.env.MAIL_SSE_ENABLED === "1"}
      focusMessageId={focusMessageId}
      initialBackfillCrmAccountId={initialBackfillCrmAccountId}
      crmOptions={crmOptions}
      library={center.library}
      canOrganize={canOrganize}
      canSuppressionManage={center.canSuppressionManage}
      canSend={center.accounts.some((account) => account.canSend)}
    />
  );
}
