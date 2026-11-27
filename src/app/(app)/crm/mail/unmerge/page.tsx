import { headers } from "next/headers";

import { pageSubtitle, pageTitle, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { MailUnmergeClient } from "./MailUnmergeClient";
import { UnmergeRecordsCard, RANGE_OPTIONS } from "./UnmergeRecordsCard";
import { queryMailUnmergeRecords } from "./records";
import { EmptyState } from "@/components/knowledge/EmptyState";

export const dynamic = "force-dynamic";

export default async function CrmMailUnmergePage({
  searchParams,
}: {
  searchParams: Promise<{ range?: string; q?: string }>;
}) {
  const params = await searchParams;
  const range = RANGE_OPTIONS.find((option) => option.key === params.range) ?? RANGE_OPTIONS[1];
  const keyword = (params.q ?? "").trim();

  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有有效任用，无法使用邮件归并撤销。</EmptyState>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    const allowed =
      permissions.grants.has("mail:account_read") || permissions.grants.has("mail:account_manage");
    if (!allowed) {
      return null;
    }
    const records = await queryMailUnmergeRecords(client, { keyword, days: range.days });
    return { records };
  });

  if (!data) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有邮件权限，请联系上级管理员授权。</EmptyState>
      </section>
    );
  }

  return (
    <section className={pageWrap}>
      <div>
        <h1 className={pageTitle}>邮件归并撤销</h1>
        <p className={pageSubtitle}>
          按邮件地址撤销已完成的归并：解除客户联系记录、分发关系，并把相关邮件恢复为陌生/未归并状态。
          只处理你有权管理的邮箱与客户，每次执行都会留下可查的操作记录。
        </p>
      </div>

      <div className="mt-4 grid gap-3 lg:h-[calc(100vh-20rem)] lg:max-h-[720px] lg:min-h-[560px] lg:grid-cols-2">
        <MailUnmergeClient />

        <UnmergeRecordsCard
          records={data.records}
          keyword={keyword}
          rangeKey={range.key}
          rangeLabel={range.label}
        />
      </div>
    </section>
  );
}
