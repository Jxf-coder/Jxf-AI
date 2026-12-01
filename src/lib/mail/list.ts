/**
 * 邮件中心列表查询：页面（服务端渲染）与 GET /api/mail/messages 共用同一套筛选、
 * 计数与 RLS 上下文，保证「列表接口与页面查询同源」。
 *
 * - 可见性完全跟随 mail_accounts / mail_messages 的 RLS，不在应用层另开范围；
 * - `snapshot` 在 P1 生效：第 2 页起按进入该页时的时间戳冻结，避免新邮件造成重复/漏项；
 * - `version` 由「范围内 max(updated_at) + 总数 + 未读数」组成，筛选条件与列表完全一致。
 */

import type { PoolClient } from "pg";

import { resolveContextPermissions } from "@/lib/permissions/server";
import { loadMailComposeLibrary } from "@/lib/mail/library";
import { toMailSyncSummary } from "@/lib/mail/summary";
import type {
  MailAccountOption,
  MailComposeLibrary,
  MailFolderCounts,
  MailFolderKey,
  MailListItem,
} from "@/lib/mail/types";
import { unrepliedMailCondition } from "@/lib/mail/unreplied";

import type { UserContext } from "@/lib/db/user-context";

/** 每次拉取 30 封：列表可视区约 10 行，超出在列表内滚动；总数超过 30 才出现分页 */
export const MAIL_PAGE_SIZE = 30;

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

/** 页面与接口共用的列表筛选参数 */
export interface MailListQuery {
  folder: MailFolderKey;
  accountId: string;
  query: string;
  page: number;
  pageSize: number;
  unreadOnly: boolean;
  attachmentsOnly: boolean;
  range: string;
  /** 第 2 页起的时间戳；第 1 页为空串，表示实时 */
  snapshot: string;
}

export interface MailCenterData {
  accounts: MailAccountOption[];
  counts: MailFolderCounts;
  /** 当前筛选范围的内容版本；账号/文件夹/筛选任一变化都会改变它 */
  version: string | null;
  messages: MailListItem[];
  total: number;
  page: number;
  pageSize: number;
  canRead: boolean;
  canManage: boolean;
  canSuppressionManage: boolean;
  library: MailComposeLibrary;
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

/** snapshot 只接受可解析的时间戳，非法值按实时处理 */
function normalizeSnapshot(raw: string | undefined): string {
  const value = (raw ?? "").trim();
  if (!value || value.length > 40) {
    return "";
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : "";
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

/** 解析页面 searchParams 与接口 query string 的公共入口 */
export function resolveMailListQuery(
  params: Record<string, string | string[] | undefined>,
): MailListQuery {
  // 页面使用 account / q；接口同时兼容 accountId / query 两种命名
  const rawAccount =
    (typeof params.account === "string" ? params.account : "") ||
    (typeof params.accountId === "string" ? params.accountId : "");
  const rawQuery =
    (typeof params.q === "string" ? params.q : "") ||
    (typeof params.query === "string" ? params.query : "");
  const rawRange = typeof params.range === "string" ? params.range : "";
  return {
    folder: normalizeFolder(typeof params.folder === "string" ? params.folder : undefined),
    accountId: isUuid(rawAccount) ? rawAccount : "",
    query: rawQuery.trim().slice(0, 100),
    page: toPage(typeof params.page === "string" ? params.page : undefined),
    pageSize: MAIL_PAGE_SIZE,
    unreadOnly: params.unread === "1",
    attachmentsOnly: params.attachment === "1",
    range: RANGE_INTERVAL[rawRange] ? rawRange : "",
    snapshot: normalizeSnapshot(typeof params.snapshot === "string" ? params.snapshot : undefined),
  };
}

/** 深链参数：focusMessageId 与补拉预选客户都只接受 UUID */
export function resolveMailDeepLinkParams(
  params: Record<string, string | string[] | undefined>,
): { focusMessageId: string; initialBackfillCrmAccountId: string } {
  const rawMessage = typeof params.message === "string" ? params.message : "";
  const rawBackfill = typeof params.backfill === "string" ? params.backfill : "";
  return {
    focusMessageId: isUuid(rawMessage) ? rawMessage : "",
    initialBackfillCrmAccountId: isUuid(rawBackfill) ? rawBackfill : "",
  };
}

interface MailFilter {
  where: string;
  params: unknown[];
}

/**
 * 列表筛选条件：账号、文件夹、关键词、未读、附件、时间范围。
 * 列表、计数与 pulse 版本共用，避免三处各写一套筛选导致口径漂移。
 */
function buildMailListFilter(context: UserContext, query: MailListQuery): MailFilter {
  const params: unknown[] = [context.tenantId];
  let where = "m.tenant_id = $1";
  if (query.accountId) {
    params.push(query.accountId);
    where += ` and m.account_id = $${params.length}::uuid`;
  }
  where += ` and ${folderCondition(query.folder)}`;
  if (query.query) {
    params.push(`%${query.query}%`);
    where += ` and (
      m.subject ilike $${params.length}
      or m.from_addr ilike $${params.length}
      or array_to_string(m.to_addrs, ' ') ilike $${params.length}
      or coalesce(m.body_text, '') ilike $${params.length}
    )`;
  }
  if (query.unreadOnly) {
    where += " and not m.is_read";
  }
  if (query.attachmentsOnly) {
    where += " and m.has_attachments";
  }
  if (query.range) {
    params.push(RANGE_INTERVAL[query.range]);
    where += ` and coalesce(m.received_at, m.sent_at, m.created_at) >= now() - $${params.length}::interval`;
  }
  return { where, params };
}

function toFolderCounts(row: CountRow | undefined): MailFolderCounts {
  return {
    inbox: row?.inbox ?? 0,
    inboxUnread: row?.inbox_unread ?? 0,
    sent: row?.sent ?? 0,
    drafts: row?.drafts ?? 0,
    trash: row?.trash ?? 0,
    unclaimed: row?.unclaimed ?? 0,
    unreplied: row?.unreplied ?? 0,
  };
}

/** 文件夹计数：只按账号过滤（与页面左侧计数一致），不受文件夹/搜索条件影响 */
export async function loadMailCounts(
  client: PoolClient,
  context: UserContext,
  accountId: string,
): Promise<MailFolderCounts> {
  const params: unknown[] = [context.tenantId];
  let filter = "m.tenant_id = $1";
  if (accountId) {
    params.push(accountId);
    filter += ` and m.account_id = $${params.length}::uuid`;
  }
  const { rows } = await client.query<CountRow>(
    `select
       count(*) filter (where m.folder = 'inbox')::int as inbox,
       count(*) filter (where m.folder = 'inbox' and not m.is_read)::int as inbox_unread,
       count(*) filter (where m.folder = 'sent')::int as sent,
       count(*) filter (where m.folder in ('draft', 'outbox'))::int as drafts,
       count(*) filter (where m.folder = 'trash')::int as trash,
       count(*) filter (where m.folder = 'inbox' and m.crm_account_id is null)::int as unclaimed,
       count(*) filter (where ${unrepliedMailCondition("m")})::int as unreplied
     from mail_messages m
    where ${filter}`,
    params,
  );
  return toFolderCounts(rows[0]);
}

/**
 * 当前筛选范围的内容版本：`<max(updated_at)>:<总数>:<未读数>`。
 * 不应用 snapshot，这样第 2 页也能感知新邮件并提示回到第 1 页。
 */
export async function loadMailVersion(
  client: PoolClient,
  context: UserContext,
  query: MailListQuery,
): Promise<string | null> {
  const { where, params } = buildMailListFilter(context, query);
  const { rows } = await client.query<{
    max_updated_at: Date | null;
    total: number;
    unread: number;
  }>(
    `select max(m.updated_at) as max_updated_at,
            count(*)::int as total,
            count(*) filter (where not m.is_read)::int as unread
       from mail_messages m
      where ${where}`,
    params,
  );
  const row = rows[0];
  if (!row) {
    return null;
  }
  const total = Number(row.total ?? 0);
  if (total === 0) {
    return "empty:0:0";
  }
  const max = row.max_updated_at ? new Date(row.max_updated_at).toISOString() : "unknown";
  return `${max}:${total}:${Number(row.unread ?? 0)}`;
}

/**
 * 读取邮件中心列表数据。无可读权限时返回 null，由调用方决定展示空态或 403。
 * 调用方需自行提供同一事务连接（withUserContext），保证上下文与 RLS 一致。
 */
export async function loadMailCenterData(
  client: PoolClient,
  context: UserContext,
  query: MailListQuery,
): Promise<MailCenterData | null> {
  const permissions = await resolveContextPermissions(client, context);
  const canRead = permissions.grants.has("mail:account_read");
  const canManage = permissions.grants.has("mail:account_manage");
  const canSuppressionManage = permissions.grants.has("mail:suppression_manage");
  if (!canRead && !canManage) {
    return null;
  }

  const { page, pageSize } = query;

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

  const counts = await loadMailCounts(client, context, query.accountId);
  const version = await loadMailVersion(client, context, query);

  const { where, params } = buildMailListFilter(context, query);
  let listWhere = where;
  const listParams = [...params];
  // 第 2 页起按 snapshot 冻结：只取进入该页之前已更新的邮件
  if (page > 1 && query.snapshot) {
    listParams.push(query.snapshot);
    listWhere += ` and m.updated_at <= $${listParams.length}::timestamptz`;
  }
  listParams.push(pageSize);
  const limitIndex = listParams.length;
  listParams.push((page - 1) * pageSize);
  const offsetIndex = listParams.length;

  const messages = await client.query<MessageRow>(
    `select m.id, m.account_id, a.email as account_email, m.folder, m.direction,
            coalesce(m.from_addr, '') as from_addr, m.to_addrs, m.subject,
            left(regexp_replace(left(coalesce(m.body_text, m.body_html, ''), 4000), '<[^>]+>', ' ', 'g'), 180) as snippet,
            coalesce(m.received_at, m.sent_at, m.created_at) as date,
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
      where ${listWhere}
      order by coalesce(m.received_at, m.sent_at, m.created_at) desc
      limit $${limitIndex} offset $${offsetIndex}`,
    listParams,
  );

  const library = await loadMailComposeLibrary(client, context);

  return {
    accounts: accounts.rows.map((row) => ({
      id: row.id,
      email: row.email,
      displayName: row.display_name ?? "",
      canSend: Boolean(row.can_send),
      canManage: Boolean(row.can_manage),
      lastSyncAt: row.last_sync_at ? row.last_sync_at.toISOString() : null,
      lastSyncSummary: toMailSyncSummary(row.last_sync_summary),
    })),
    counts,
    version,
    messages: messages.rows.map((row) => ({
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
    })),
    total: Number(messages.rows[0]?.total ?? 0),
    page,
    pageSize,
    canRead,
    canManage,
    canSuppressionManage,
    library,
  };
}
