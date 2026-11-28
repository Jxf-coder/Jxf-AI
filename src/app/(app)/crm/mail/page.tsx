import { headers } from "next/headers";

import { emptyState, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import type {
  MailAccountOption,
  MailCrmOption,
  MailFolderCounts,
  MailFolderKey,
  MailListItem,
} from "@/lib/mail/types";
import { resolveContextPermissions } from "@/lib/permissions/server";
import { loadMailComposeLibrary } from "@/lib/mail/library";
import { toMailSyncSummary } from "@/lib/mail/summary";
import { unrepliedMailCondition } from "@/lib/mail/unreplied";

import { MailCenterClient } from "./MailCenterClient";

export const dynamic = "force-dynamic";

/** 每次拉取 30 封：列表可视区约 10 行，超出在列表内滚动；总数超过 30 才出现分页 */
const PAGE_SIZE = 30;
const FOLDERS: readonly MailFolderKey[] = [
  "inbox",
  "sent",
  "drafts",
  "trash",
  "unclaimed",
  "unreplied",
];
/** 时间范围筛选：只允许白名单值拼进 SQL 的 interval */
const RANGE_INTERVAL: Record<string, string> = {
  "7d": "7 days",
  "30d": "30 days",
  "90d": "90 days",
};

interface CountRow {
  inbox: number;
  inbox_unread: number;
  sent: number;
  drafts: number;
  trash: number;
  unclaimed: number;
  unreplied: number;
}

interface MessageRow {
  id: string;
  account_id: string;
  account_email: string;
  folder: "inbox" | "sent" | "draft" | "outbox" | "trash";
  direction: "in" | "out";
  from_addr: string;
  to_addrs: string[];
  subject: string | null;
  snippet: string | null;
  date: Date | null;
  is_read: boolean;
  has_attachments: boolean;
  size_bytes: string | number;
  crm_account_name: string | null;
  crm_account_code: string | null;
  crm_contact_name: string | null;
  claimed: boolean;
  dsn_requested: boolean;
  dsn_status: string | null;
  mdn_requested: boolean;
  mdn_status: string | null;
  total: string | number;
}

interface AccountRow {
  id: string;
  email: string;
  display_name: string | null;
  can_send: boolean;
  can_manage: boolean;
  last_sync_at: Date | null;
  last_sync_summary: unknown;
}

interface CrmOptionRow {
  id: string;
  name: string;
  code: string;
}

function normalizeFolder(raw: string | undefined): MailFolderKey {
  return FOLDERS.includes(raw as MailFolderKey) ? (raw as MailFolderKey) : "inbox";
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function toPage(raw: string | undefined): number {
  const page = Number(raw);
  return Number.isInteger(page) && page > 0 ? page : 1;
}

function folderCondition(folder: MailFolderKey): string {
  if (folder === "sent") {
    return "m.folder = 'sent'";
  }
  if (folder === "drafts") {
    return "m.folder in ('draft', 'outbox')";
  }
  if (folder === "trash") {
    return "m.folder = 'trash'";
  }
  if (folder === "unclaimed") {
    return "m.folder = 'inbox' and m.crm_account_id is null";
  }
  if (folder === "unreplied") {
    return unrepliedMailCondition("m");
  }
  return "m.folder = 'inbox'";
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
  const folder = normalizeFolder(typeof params.folder === "string" ? params.folder : undefined);
  const rawAccount = typeof params.account === "string" ? params.account : "";
  const accountId = isUuid(rawAccount) ? rawAccount : "";
  const query = (typeof params.q === "string" ? params.q : "").trim().slice(0, 100);
  const page = toPage(typeof params.page === "string" ? params.page : undefined);
  const unreadOnly = params.unread === "1";
  const attachmentsOnly = params.attachment === "1";
  const rawRange = typeof params.range === "string" ? params.range : "";
  const range = RANGE_INTERVAL[rawRange] ? rawRange : "";
  const rawMessage = typeof params.message === "string" ? params.message : "";
  const focusMessageId = isUuid(rawMessage) ? rawMessage : "";
  const rawBackfill = typeof params.backfill === "string" ? params.backfill : "";
  const initialBackfillCrmAccountId = isUuid(rawBackfill) ? rawBackfill : "";

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    const canRead = permissions.grants.has("mail:account_read");
    const canManagePermission = permissions.grants.has("mail:account_manage");
    const canSuppressionManage = permissions.grants.has("mail:suppression_manage");
    if (!canRead && !canManagePermission) {
      return null;
    }

    // 同一事务连接上严格顺序 await
    const accounts = await client.query<AccountRow>(
      `select a.id, a.email, a.display_name,
              (
                a.status = 'active'
                and (
                  a.owner_user_id = app.current_user_id()
                  or app.current_access_level() = 'L1'
                  or (app.current_access_level() = 'L2' and app.can_write(a.department_id))
                  or app.has_resource_capability('mail_account', a.id, 'send')
                )
              ) as can_send,
              app.can_manage_mail_account(a.id) as can_manage,
              a.last_sync_at, a.last_sync_summary
         from mail_accounts a
        where a.tenant_id = $1
        order by a.created_at`,
      [context.tenantId],
    );

    const countParams: unknown[] = [context.tenantId];
    let countFilter = "m.tenant_id = $1";
    if (accountId) {
      countParams.push(accountId);
      countFilter += ` and m.account_id = $${countParams.length}::uuid`;
    }
    const counts = await client.query<CountRow>(
      `select
         count(*) filter (where m.folder = 'inbox')::int as inbox,
         count(*) filter (where m.folder = 'inbox' and not m.is_read)::int as inbox_unread,
         count(*) filter (where m.folder = 'sent')::int as sent,
         count(*) filter (where m.folder in ('draft', 'outbox'))::int as drafts,
         count(*) filter (where m.folder = 'trash')::int as trash,
         count(*) filter (where m.folder = 'inbox' and m.crm_account_id is null)::int as unclaimed,
         count(*) filter (where ${unrepliedMailCondition("m")})::int as unreplied
       from mail_messages m
      where ${countFilter}`,
      countParams,
    );

    const listParams: unknown[] = [context.tenantId];
    let where = "m.tenant_id = $1";
    if (accountId) {
      listParams.push(accountId);
      where += ` and m.account_id = $${listParams.length}::uuid`;
    }
    where += ` and ${folderCondition(folder)}`;
    if (query) {
      listParams.push(`%${query}%`);
      where += ` and (
        m.subject ilike $${listParams.length}
        or m.from_addr ilike $${listParams.length}
        or array_to_string(m.to_addrs, ' ') ilike $${listParams.length}
        or coalesce(m.body_text, '') ilike $${listParams.length}
      )`;
    }
    if (unreadOnly) {
      where += " and not m.is_read";
    }
    if (attachmentsOnly) {
      where += " and m.has_attachments";
    }
    if (range) {
      listParams.push(RANGE_INTERVAL[range]);
      where += ` and coalesce(m.sent_at, m.received_at, m.created_at) >= now() - $${listParams.length}::interval`;
    }
    listParams.push(PAGE_SIZE);
    const limitIndex = listParams.length;
    listParams.push((page - 1) * PAGE_SIZE);
    const offsetIndex = listParams.length;

    const messages = await client.query<MessageRow>(
      `select m.id, m.account_id, a.email as account_email, m.folder, m.direction,
              coalesce(m.from_addr, '') as from_addr, m.to_addrs, m.subject,
              left(regexp_replace(left(coalesce(m.body_text, m.body_html, ''), 4000), '<[^>]+>', ' ', 'g'), 180) as snippet,
              coalesce(m.sent_at, m.received_at, m.created_at) as date,
              m.is_read, m.has_attachments,
              coalesce((select sum(at.size_bytes) from mail_attachments at where at.message_id = m.id), 0)::bigint as size_bytes,
              ca.name as crm_account_name, ca.code as crm_account_code,
              cc.name as crm_contact_name,
              (m.crm_account_id is not null) as claimed,
              m.dsn_requested, m.dsn_status,
              m.mdn_requested, m.mdn_status,
              count(*) over() as total
         from mail_messages m
         join mail_accounts a on a.id = m.account_id
         left join crm_accounts ca on ca.id = m.crm_account_id
         left join crm_contacts cc on cc.id = m.crm_contact_id
        where ${where}
        order by coalesce(m.sent_at, m.received_at, m.created_at) desc
        limit $${limitIndex} offset $${offsetIndex}`,
      listParams,
    );

    const crmOptions = canManagePermission || canRead
      ? await client.query<CrmOptionRow>(
          `select id, name, code
             from crm_accounts
            where tenant_id = $1 and archived_at is null
            order by name
            limit 300`,
          [context.tenantId],
        )
      : { rows: [] as CrmOptionRow[] };

    const library = await loadMailComposeLibrary(client, context);

    return {
      accounts: accounts.rows,
      counts: counts.rows[0] ?? {
        inbox: 0,
        inbox_unread: 0,
        sent: 0,
        drafts: 0,
        trash: 0,
        unclaimed: 0,
        unreplied: 0,
      },
      messages: messages.rows,
      crmOptions: crmOptions.rows,
      library,
      canSuppressionManage,
    };
  });

  if (!data) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有邮件查看权限，请联系上级管理员授权。</div>
      </section>
    );
  }

  const accounts: MailAccountOption[] = data.accounts.map((row) => ({
    id: row.id,
    email: row.email,
    displayName: row.display_name ?? "",
    canSend: Boolean(row.can_send),
    canManage: Boolean(row.can_manage),
    lastSyncAt: row.last_sync_at ? row.last_sync_at.toISOString() : null,
    lastSyncSummary: toMailSyncSummary(row.last_sync_summary),
  }));
  const canOrganize = data.accounts.some((row) => row.can_manage);

  const counts: MailFolderCounts = {
    inbox: data.counts.inbox,
    inboxUnread: data.counts.inbox_unread,
    sent: data.counts.sent,
    drafts: data.counts.drafts,
    trash: data.counts.trash,
    unclaimed: data.counts.unclaimed,
    unreplied: data.counts.unreplied,
  };

  const messages: MailListItem[] = data.messages.map((row) => ({
    id: row.id,
    accountId: row.account_id,
    accountEmail: row.account_email,
    folder: row.folder,
    direction: row.direction,
    fromAddr: row.from_addr,
    toAddrs: row.to_addrs ?? [],
    subject: row.subject ?? "(无主题)",
    snippet: (row.snippet ?? "").replace(/\s+/g, " ").trim(),
    date: row.date ? row.date.toISOString() : null,
    isRead: Boolean(row.is_read),
    hasAttachments: Boolean(row.has_attachments),
    sizeBytes: Number(row.size_bytes ?? 0),
    crmAccountName: row.crm_account_name?.trim() || "",
    crmAccountCode: row.crm_account_code ?? "",
    crmContactName: row.crm_contact_name?.trim() || "",
    claimed: Boolean(row.claimed),
    dsnRequested: Boolean(row.dsn_requested),
    dsnStatus:
      row.dsn_status === "delivered" || row.dsn_status === "failed" || row.dsn_status === "delayed"
        ? row.dsn_status
        : null,
    mdnRequested: Boolean(row.mdn_requested),
    mdnStatus: row.mdn_status === "read" ? "read" : null,
  }));

  const crmOptions: MailCrmOption[] = data.crmOptions.map((row) => ({
    id: row.id,
    name: row.name,
    code: row.code,
  }));

  return (
    <MailCenterClient
      accounts={accounts}
      counts={counts}
      messages={messages}
      total={Number(data.messages[0]?.total ?? 0)}
      page={page}
      pageSize={PAGE_SIZE}
      folder={folder}
      accountId={accountId}
      query={query}
      unreadOnly={unreadOnly}
      attachmentsOnly={attachmentsOnly}
      range={range}
      focusMessageId={focusMessageId}
      initialBackfillCrmAccountId={initialBackfillCrmAccountId}
      crmOptions={crmOptions}
      library={data.library}
      canOrganize={canOrganize}
      canSuppressionManage={Boolean(data.canSuppressionManage)}
      canSend={accounts.some((account) => account.canSend)}
    />
  );
}
