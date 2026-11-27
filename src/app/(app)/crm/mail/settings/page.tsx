import { headers } from "next/headers";

import { headerRow, pageSubtitle, pageTitle, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { loadMailComposeLibrary } from "@/lib/mail/library";
import type {
  MailAccountRow,
  MailAutoReplyConfig,
  MailBlocklistEntry,
  MailMember,
  MailShareRow,
  MailSuppressionEntry,
} from "@/lib/mail/types";
import { toMailSyncSummary } from "@/lib/mail/summary";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { MailSettingsTab } from "./MailSettingsTab";
import { EmptyState } from "@/components/knowledge/EmptyState";

export const dynamic = "force-dynamic";

interface MemberQueryRow {
  id: string;
  name: string | null;
  department_name: string;
}

interface MailAccountQueryRow {
  id: string;
  email: string;
  display_name: string | null;
  provider: string;
  status: string;
  department_name: string | null;
  owner_name: string | null;
  owner_user_id: string | null;
  imap_host: string;
  imap_port: number;
  smtp_host: string;
  smtp_port: number;
  secret_last4: string | null;
  charset: string;
  visibility: string;
  initial_window_days: number;
  last_error: string | null;
  sync_fail_count: number;
  last_tested_at: Date | null;
  last_sync_at: Date | null;
  last_sync_summary: unknown;
  can_manage: boolean;
  can_grant_manage: boolean;
}

interface MailShareQueryRow {
  id: string;
  account_id: string;
  grantee_user_id: string;
  grantee_name: string | null;
  capability: string;
  valid_until: Date | null;
  reason: string | null;
}

interface BlocklistQueryRow {
  id: string;
  pattern: string;
  note: string | null;
  created_at: Date;
}

interface SuppressionQueryRow {
  id: string;
  email: string;
  reason: string;
  note: string | null;
  source_email: string | null;
  created_at: Date;
}

interface AutoReplyQueryRow {
  account_id: string;
  enabled: boolean;
  schedule_mode: string;
  work_start: string;
  work_end: string;
  range_start: Date | null;
  range_end: Date | null;
  subject: string;
  body: string;
  include_signature: boolean;
  cooldown_hours: number;
  updated_at: Date;
}

export default async function CrmMailSettingsPage() {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有有效任用，无法查看邮件设置。</EmptyState>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    const canMailRead = permissions.grants.has("mail:account_read");
    const canMailManage = permissions.grants.has("mail:account_manage");
    const canSuppression = permissions.grants.has("mail:suppression_manage");
    const canArchiveExport = permissions.grants.has("mail:archive_export");
    if (!canMailRead && !canMailManage && !canSuppression && !canArchiveExport) {
      return null;
    }

    // 同一个事务连接上不能并发执行查询，这里按顺序串行读取
    const accounts = await client.query<MailAccountQueryRow>(
      `select a.id, a.email, a.display_name, a.provider, a.status,
              d.name as department_name, u.name as owner_name, a.owner_user_id,
              a.imap_host, a.imap_port, a.smtp_host, a.smtp_port,
              a.secret_last4, a.charset, a.visibility, a.initial_window_days,
              a.last_error, a.sync_fail_count, a.last_tested_at, a.last_sync_at,
              a.last_sync_summary,
              app.can_manage_mail_account(a.id) as can_manage,
              app.has_resource_manage('mail_account', a.id) as can_grant_manage
         from mail_accounts a
         left join departments d on d.id = a.department_id
         left join users u on u.id = a.owner_user_id
        where a.tenant_id = $1
        order by a.created_at desc`,
      [context.tenantId],
    );
    const shares = await client.query<MailShareQueryRow>(
      `select s.id, s.resource_id as account_id, s.grantee_user_id,
              u.name as grantee_name, s.capability, s.valid_until, s.reason
         from resource_shares s
         left join users u on u.id = s.grantee_user_id
        where s.tenant_id = $1
          and s.resource_type = 'mail_account'
        order by s.created_at desc`,
      [context.tenantId],
    );
    const members =
      canMailManage || accounts.rows.some((row) => Boolean(row.can_manage))
        ? await client.query<MemberQueryRow>(
            `select u.id, u.name, d.name as department_name
               from memberships m
               join users u on u.id = m.user_id
               join departments d on d.id = m.department_id
              where m.tenant_id = $1
                and m.status = 'active'
                and u.status = 'active'
              order by d.name, u.name nulls last`,
            [context.tenantId],
          )
        : { rows: [] as MemberQueryRow[] };

    // 黑名单 / 抑制名单只有具管理权限的人可见；只读用户不下发这两份名单
    const blocklist = canSuppression
      ? await client.query<BlocklistQueryRow>(
          `select id, pattern, note, created_at
             from mail_blocklist
            where tenant_id = $1
            order by created_at desc
            limit 200`,
          [context.tenantId],
        )
      : { rows: [] as BlocklistQueryRow[] };

    const library = await loadMailComposeLibrary(client, context);

    const suppressions = canSuppression
      ? await client.query<SuppressionQueryRow>(
          `select s.id, s.email, s.reason, s.note, s.created_at, a.email as source_email
             from mail_suppressions s
             left join mail_accounts a on a.id = s.source_account_id
            where s.tenant_id = $1
            order by s.created_at desc
            limit 200`,
          [context.tenantId],
        )
      : { rows: [] as SuppressionQueryRow[] };

    const autoReplies = await client.query<AutoReplyQueryRow>(
      `select account_id, enabled, schedule_mode,
              to_char(work_start, 'HH24:MI') as work_start,
              to_char(work_end, 'HH24:MI') as work_end,
              range_start, range_end, subject, body, include_signature,
              cooldown_hours, updated_at
         from mail_auto_replies
        where tenant_id = $1
          and account_id = any($2::uuid[])
        order by updated_at desc`,
      [context.tenantId, accounts.rows.map((row) => row.id)],
    );

    return {
      canMailRead,
      canMailManage,
      canSuppression,
      canArchiveExport,
      accounts: accounts.rows,
      shares: shares.rows,
      members: members.rows,
      blocklist: blocklist.rows,
      suppressions: suppressions.rows,
      autoReplies: autoReplies.rows,
      library,
    };
  });

  if (!data) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有邮箱配置权限，请联系上级管理员授权。</EmptyState>
      </section>
    );
  }

  const mailAccounts: MailAccountRow[] = data.accounts.map((row) => ({
    id: row.id,
    email: row.email,
    displayName: row.display_name ?? "",
    provider: row.provider === "gmail" ? "gmail" : "custom",
    status: row.status === "active" ? "active" : row.status === "error" ? "error" : "disabled",
    departmentName: row.department_name?.trim() || "—",
    ownerName: row.owner_name?.trim() || "未指定",
    ownerUserId: row.owner_user_id,
    imapHost: row.imap_host,
    imapPort: row.imap_port,
    smtpHost: row.smtp_host,
    smtpPort: row.smtp_port,
    secretLast4: row.secret_last4 ?? "",
    charset: row.charset,
    visibility:
      row.visibility === "department" ? "department" : row.visibility === "shared" ? "shared" : "private",
    initialWindowDays: row.initial_window_days,
    lastError: row.last_error ?? "",
    syncFailCount: Number(row.sync_fail_count ?? 0),
    lastTestedAt: row.last_tested_at ? row.last_tested_at.toISOString() : null,
    lastSyncAt: row.last_sync_at ? row.last_sync_at.toISOString() : null,
    lastSyncSummary: toMailSyncSummary(row.last_sync_summary),
    canManage: Boolean(row.can_manage),
    canGrantManage: context.accessLevel === "L1" || Boolean(row.can_grant_manage),
  }));

  const mailShares: MailShareRow[] = data.shares.map((row) => ({
    id: row.id,
    accountId: row.account_id,
    granteeUserId: row.grantee_user_id,
    granteeName: row.grantee_name?.trim() || "未命名成员",
    capability:
      row.capability === "send" ? "send" : row.capability === "manage" ? "manage" : "read",
    validUntil: row.valid_until ? row.valid_until.toISOString() : null,
    reason: row.reason ?? "",
  }));

  const mailMembers: MailMember[] = data.members.map((row) => ({
    id: row.id,
    name: row.name?.trim() || "未命名成员",
    departmentName: row.department_name,
  }));

  const blocklistEntries: MailBlocklistEntry[] = data.blocklist.map((row) => ({
    id: row.id,
    pattern: row.pattern,
    note: row.note ?? "",
    createdAt: row.created_at.toISOString(),
  }));

  const suppressionEntries: MailSuppressionEntry[] = data.suppressions.map((row) => ({
    id: row.id,
    email: row.email,
    reason: row.reason === "hard_bounce" ? "hard_bounce" : "manual",
    note: row.note ?? "",
    sourceAccountEmail: row.source_email ?? "",
    createdAt: row.created_at.toISOString(),
  }));

  const autoReplyConfigs: MailAutoReplyConfig[] = data.autoReplies.map((row) => ({
    accountId: row.account_id,
    enabled: Boolean(row.enabled),
    scheduleMode:
      row.schedule_mode === "always"
        ? "always"
        : row.schedule_mode === "date_range"
          ? "date_range"
          : "off_hours",
    workStart: row.work_start.slice(0, 5),
    workEnd: row.work_end.slice(0, 5),
    rangeStart: row.range_start ? row.range_start.toISOString() : null,
    rangeEnd: row.range_end ? row.range_end.toISOString() : null,
    subject: row.subject,
    body: row.body,
    includeSignature: Boolean(row.include_signature),
    cooldownHours: Number(row.cooldown_hours ?? 24),
    updatedAt: row.updated_at.toISOString(),
  }));

  return (
    <section className={pageWrap}>
      <div className={headerRow}>
        <div>
          <h1 className={pageTitle}>邮件设置</h1>
          <p className={pageSubtitle}>
            按分区管理邮箱账号、收件黑名单、退信抑制、自动回复、邮件模板、签名与常用语。密码只加密存储，
            前端仅展示末 4 位；邮件收发的后续能力在邮件中心展开。
          </p>
        </div>
      </div>

      <MailSettingsTab
        accounts={mailAccounts}
        shares={mailShares}
        members={mailMembers}
        blocklist={blocklistEntries}
        suppressions={suppressionEntries}
        autoReplies={autoReplyConfigs}
        templates={data.library.templates}
        signatures={data.library.signatures}
        quickReplies={data.library.quickReplies}
        canManage={data.canMailManage}
        canSuppression={data.canSuppression}
        canArchiveExport={data.canArchiveExport}
      />
    </section>
  );
}
