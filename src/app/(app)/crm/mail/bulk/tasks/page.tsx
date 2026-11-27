import { headers } from "next/headers";

import Link from "next/link";

import { pageSubtitle, pageTitle, pageWrap, segmented, segmentedActive, segmentedIdle } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { CampaignTasksClient, type CampaignTaskItem, type CampaignTaskSummary } from "./CampaignTasksClient";
import { EmptyState } from "@/components/knowledge/EmptyState";

export const dynamic = "force-dynamic";

const RANGE_OPTIONS = [
  { key: "7", label: "近 7 天", days: 7 },
  { key: "30", label: "近 30 天", days: 30 },
  { key: "90", label: "近 90 天", days: 90 },
  { key: "all", label: "全部", days: 0 },
] as const;

interface CampaignQueryRow {
  id: string;
  subject: string;
  status: string;
  total_count: number;
  sent_count: number;
  failed_count: number;
  skipped_count: number;
  pending_count: number;
  reply_count: number;
  interval_seconds: number;
  scheduled_at: Date | null;
  created_at: Date;
  finished_at: Date | null;
  last_error: string | null;
  account_ids: string[];
  creator_name: string | null;
}

interface AccountRow {
  id: string;
  email: string;
}

export default async function CrmMailCampaignTasksPage({
  searchParams,
}: {
  searchParams: Promise<{ range?: string }>;
}) {
  const params = await searchParams;
  const range = RANGE_OPTIONS.find((option) => option.key === params.range) ?? RANGE_OPTIONS[0];
  const since =
    range.days > 0 ? new Date(Date.now() - range.days * 24 * 3600 * 1000).toISOString() : null;

  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有有效任用，无法查看群发任务。</EmptyState>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    // 群发任务记录属于群发能力（mail:campaign），单封发信者不进入管理页
    if (!permissions.grants.has("mail:campaign")) {
      return null;
    }

    const accounts = await client.query<AccountRow>(
      "select id, email from mail_accounts where tenant_id = $1",
      [context.tenantId],
    );

    const summary = await client.query<{
      campaigns: number;
      total: number;
      sent: number;
      failed: number;
      skipped: number;
    }>(
      `select count(*)::int as campaigns,
              coalesce(sum(total_count), 0)::int as total,
              coalesce(sum(sent_count), 0)::int as sent,
              coalesce(sum(failed_count), 0)::int as failed,
              coalesce(sum(skipped_count), 0)::int as skipped
         from mail_campaigns
        where tenant_id = $1
          and ($2::timestamptz is null or created_at >= $2::timestamptz)`,
      [context.tenantId, since],
    );

    const replies = await client.query<{ replies: number }>(
      `select count(distinct (r.campaign_id, r.email))::int as replies
         from mail_campaign_recipients r
         join mail_campaigns c on c.id = r.campaign_id
         join mail_messages m
           on m.tenant_id = c.tenant_id
          and m.direction = 'in'
          and lower(m.from_addr) = r.email
          and m.received_at >= r.sent_at
          and m.account_id = any(c.account_ids)
        where c.tenant_id = $1
          and ($2::timestamptz is null or c.created_at >= $2::timestamptz)
          and r.status = 'sent'
          and r.sent_at is not null`,
      [context.tenantId, since],
    );

    const campaigns = await client.query<CampaignQueryRow>(
      `select c.id, c.subject, c.status, c.total_count, c.sent_count, c.failed_count,
              c.skipped_count, c.interval_seconds, c.scheduled_at, c.created_at, c.finished_at,
              c.last_error, c.account_ids, u.name as creator_name,
              (select count(*)::int from mail_campaign_recipients r
                where r.campaign_id = c.id and r.status = 'pending') as pending_count,
              (select count(distinct r.email)::int
                 from mail_campaign_recipients r
                 join mail_messages m
                   on m.tenant_id = c.tenant_id
                  and m.direction = 'in'
                  and lower(m.from_addr) = r.email
                  and m.received_at >= r.sent_at
                  and m.account_id = any(c.account_ids)
                where r.campaign_id = c.id and r.status = 'sent' and r.sent_at is not null) as reply_count
         from mail_campaigns c
         left join users u on u.id = c.created_by
        where c.tenant_id = $1
          and ($2::timestamptz is null or c.created_at >= $2::timestamptz)
        order by c.created_at desc
        limit 200`,
      [context.tenantId, since],
    );

    return { accounts: accounts.rows, summary: summary.rows[0], replies: replies.rows[0]?.replies ?? 0, campaigns: campaigns.rows };
  });

  if (!data) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有群发权限，无法查看群发任务。</EmptyState>
      </section>
    );
  }

  const accountEmail = new Map(data.accounts.map((row) => [row.id, row.email]));
  const summaryRow = data.summary ?? { campaigns: 0, total: 0, sent: 0, failed: 0, skipped: 0 };
  const summary: CampaignTaskSummary = {
    campaigns: summaryRow.campaigns,
    total: summaryRow.total,
    sent: summaryRow.sent,
    failed: summaryRow.failed,
    skipped: summaryRow.skipped,
    replies: data.replies,
    replyRate: summaryRow.sent > 0 ? data.replies / summaryRow.sent : 0,
  };

  const items: CampaignTaskItem[] = data.campaigns.map((row) => ({
    id: row.id,
    subject: row.subject,
    status: row.status,
    creatorName: row.creator_name?.trim() || "",
    total: row.total_count,
    sent: row.sent_count,
    failed: row.failed_count,
    skipped: row.skipped_count,
    pending: row.pending_count,
    replies: row.reply_count,
    replyRate: row.sent_count > 0 ? row.reply_count / row.sent_count : 0,
    accountEmails: (row.account_ids ?? []).map((id) => accountEmail.get(id) ?? "").filter(Boolean),
    intervalSeconds: row.interval_seconds,
    scheduledAt: row.scheduled_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    finishedAt: row.finished_at?.toISOString() ?? null,
    lastError: row.last_error?.trim() || "",
  }));

  return (
    <section className={pageWrap}>
      <div>
        <h1 className={pageTitle}>群发任务记录</h1>
        <p className={pageSubtitle}>
          后台按收件人逐封发送，关闭页面不影响进度；这里汇总整体送达、失败、跳过与客户回信情况，
          并可按单个批次查看失败明细、暂停或重试。
        </p>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <div className={segmented}>
          {RANGE_OPTIONS.map((option) => (
            <Link
              key={option.key}
              href={`/crm/mail/bulk/tasks?range=${option.key}`}
              className={option.key === range.key ? segmentedActive : segmentedIdle}
            >
              {option.label}
            </Link>
          ))}
        </div>
        <Link href="/crm/mail/bulk" className="text-[12px] text-apple-blue hover:underline">
          新建群发任务
        </Link>
      </div>

      <CampaignTasksClient summary={summary} items={items} rangeLabel={range.label} />
    </section>
  );
}
