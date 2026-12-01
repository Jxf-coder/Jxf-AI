/**
 * 后台定时收信（宿主机 runner 使用）。
 *
 * 用 owner 连接挑出「有人主动请求」或「到期该同步」的邮箱，再逐个以**邮箱所有者本人的上下文**
 * 调用 syncAccountMailboxes：落库仍走 jxf_app + RLS，不新开任何绕过策略的通道。
 *
 * - 先领取 sync_requested_at 非空的邮箱（页面打开、「全部邮箱」按钮），再补 last_sync_at 到期的邮箱；
 * - 每个邮箱先抢账号租约（与手动同步共用），抢不到计入 busy 而不阻塞其它邮箱；
 * - 跳过 sync_backoff_until 未到期的账号，失败按 1/5/15/60 分钟退避；
 * - 执行期间按 MAIL_LEASE_RENEW_SECONDS 续租，租约丢失立即停止推进游标；
 * - 每进程并发由 MAIL_SYNC_MAX_CONCURRENT（默认 3）控制，单个邮箱失败只回写 last_error。
 */

import { randomUUID } from "node:crypto";

import type { ImapFlow } from "imapflow";
import type { Client } from "pg";

import {
  listActiveMemberships,
  resolveUserContextForMembership,
  withUserContext,
  type UserContext,
} from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";
import { notifyMailSyncFailed } from "@/lib/notifications/events";
import { decryptSecret } from "@/lib/settings/crypto";

import { archivePendingMessages } from "./archive";
import {
  MAX_SYNC_FAILURES,
  recordSyncFailure,
  syncAccountMailboxes,
  type MailSyncAccount,
  type MailSyncStats,
} from "./sync-store";
import {
  claimDueAccounts,
  claimRequestedAccounts,
  clearSyncRequested,
  mailLeaseRenewSeconds,
  mailLeaseTtlSeconds,
  markSyncBackoff,
  releaseAccountLease,
  renewAccountLease,
  syncBackoffMinutes,
  type ClaimedMailAccount,
} from "./sync-lease";

const DEFAULT_INTERVAL_MINUTES = 5;
const DEFAULT_MAX_ACCOUNTS = 5;
const DEFAULT_MAX_CONCURRENT = 3;
const SYNC_BATCH_SIZE = 30;

export interface BackgroundSyncSummary {
  /** 本轮领取到的邮箱数 */
  considered: number;
  /** 成功同步（含没有新邮件）的邮箱数 */
  synced: number;
  /** 因缺少任用/凭据而跳过的邮箱数 */
  skipped: number;
  /** 同步失败的邮箱数 */
  failed: number;
  /** 执行期间租约被接管的邮箱数 */
  busy: number;
  inboxInserted: number;
  sentInserted: number;
}

function numberFromEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, parsed));
}

/** 记录一次同步失败，并在首次达到阈值时推送一次通知；返回累计失败次数 */
async function recordFailureAndNotify(
  context: UserContext,
  accountId: string,
  accountEmail: string,
  reason: string,
): Promise<number> {
  const failure = await recordSyncFailure(context, accountId, reason);
  if (!failure) {
    return 0;
  }
  if (failure.failures === MAX_SYNC_FAILURES) {
    await notifyMailSyncFailed({
      accountEmail,
      failures: failure.failures,
      reason,
      at: new Date().toISOString(),
    }).catch((error) => {
      log("warn", "mail_sync_failure_notify_failed", {
        account_id: accountId,
        error: errorMessage(error),
      });
    });
  }
  return failure.failures;
}

/** 用简单工作队列控制每进程并发，不引入额外依赖 */
async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await worker(items[index]);
    }
  });
  await Promise.all(runners);
}

/** 在邮箱所有者上下文里重新读取账号与密文：凭据函数只承认 L1 / 负责人 / 本部门 L2 */
async function loadAccountForSync(
  accountId: string,
  account: ClaimedMailAccount,
): Promise<{ context: UserContext; loaded: MailSyncAccount & { secret_enc: string | null } } | null> {
  const ownerUserId = account.owner_user_id;
  if (!ownerUserId) {
    return null;
  }
  const memberships = await listActiveMemberships(ownerUserId);
  const membership =
    memberships.find((item) => item.departmentId === account.department_id) ??
    memberships.find((item) => item.level === "L1") ??
    memberships[0];
  if (!membership) {
    return null;
  }
  const context = await resolveUserContextForMembership(ownerUserId, membership.id);
  if (!context.accessLevel) {
    return null;
  }

  const loaded = await withUserContext(context, async (client) => {
    const { rows } = await client.query<MailSyncAccount & { secret_enc: string | null }>(
      `select a.id, a.department_id, a.email, a.imap_host, a.imap_port, a.username,
              a.initial_window_days, a.sync_cursor, a.sent_sync_cursor,
              app.mail_account_secret(a.id) as secret_enc
         from mail_accounts a
        where a.id = $1 and a.tenant_id = $2`,
      [accountId, context.tenantId],
    );
    return rows[0] ?? null;
  });

  return loaded ? { context, loaded } : null;
}

export interface ClaimedAccountSyncResult {
  status: "synced" | "skipped" | "failed" | "busy";
  stats?: MailSyncStats;
}

/**
 * 同步一个已持有租约的邮箱：后台 tick 与 IDLE manager 共用。
 * 调用方负责先抢租约，并在结束后释放；这里只做落库与状态回写。
 * `inboxClient` 由 IDLE 传入（已打开 INBOX 的长连接），用于省掉建连与选箱。
 */
export async function runClaimedAccount(
  owner: Client,
  account: ClaimedMailAccount,
  token: string,
  inboxClient: ImapFlow | null = null,
): Promise<ClaimedAccountSyncResult> {
  let leaseLost = false;
  const renewMs = Math.max(10, mailLeaseRenewSeconds()) * 1000;
  const timer = setInterval(() => {
    void renewAccountLease(owner, account.id, token)
      .then((ok) => {
        if (!ok) {
          leaseLost = true;
        }
      })
      .catch((error) => {
        log("warn", "mail_lease_renew_failed", {
          account_id: account.id,
          error: errorMessage(error),
        });
      });
  }, renewMs);
  timer.unref?.();

  try {
    const resolved = await loadAccountForSync(account.id, account);
    if (!resolved) {
      // 无负责人/无有效任用的账号无法落库，清掉请求避免每轮重复领取
      await clearSyncRequested(owner, account.id, token).catch(() => undefined);
      log("warn", "mail_bg_sync_no_membership", { account_id: account.id });
      return { status: "skipped" };
    }
    const { context, loaded } = resolved;

    if (!loaded.secret_enc) {
      await recordFailureAndNotify(
        context,
        account.id,
        account.email,
        "该邮箱没有可用凭据，请在邮件设置重新填写密码",
      );
      return { status: "skipped" };
    }
    const secret = decryptSecret(loaded.secret_enc);
    if (!secret) {
      await recordFailureAndNotify(
        context,
        account.id,
        account.email,
        "邮箱凭据无法解密，请在邮件设置重新填写密码",
      );
      return { status: "skipped" };
    }

    // 续租已失败说明租约被接管：本轮不再发起拉取，交给新的执行者
    if (leaseLost) {
      return { status: "busy" };
    }

    const stats = await syncAccountMailboxes({
      context,
      account: loaded,
      secret,
      limit: SYNC_BATCH_SIZE,
      leaseOwner: token,
      inboxClient,
    });
    await clearSyncRequested(owner, account.id, token);

    // 单封长期失败：游标停在该 UID 前，按失败计数进入退避，避免无限阻塞
    if (stats.stalled) {
      const failures = await recordFailureAndNotify(
        context,
        account.id,
        account.email,
        "有邮件读取或解析失败，游标已暂停推进，等待人工处理",
      );
      await markSyncBackoff(
        owner,
        account.id,
        token,
        "有邮件读取或解析失败",
        syncBackoffMinutes(Math.max(1, failures)),
      );
    }
    return { status: "synced", stats };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "未知错误";
    log("warn", "mail_bg_sync_failed", {
      account_id: account.id,
      error: errorMessage(error),
    });
    // 失败原因回写交给独立上下文，回写失败不能再影响其它邮箱
    let failures = 0;
    try {
      const resolved = await loadAccountForSync(account.id, account);
      if (resolved) {
        failures = await recordFailureAndNotify(resolved.context, account.id, account.email, reason);
      }
    } catch (writeError) {
      log("warn", "mail_bg_sync_error_record_failed", {
        account_id: account.id,
        error: errorMessage(writeError),
      });
    }
    await markSyncBackoff(owner, account.id, token, reason, syncBackoffMinutes(Math.max(1, failures))).catch(
      (backoffError) => {
        log("warn", "mail_bg_sync_backoff_failed", {
          account_id: account.id,
          error: errorMessage(backoffError),
        });
      },
    );
    return { status: "failed" };
  } finally {
    clearInterval(timer);
  }
}

export interface ArchiveBackfillSummary {
  /** 本轮扫描的邮箱数 */
  accounts: number;
  /** 补写入的联系记录数 */
  archived: number;
}

/**
 * 存量补归档：只读写数据库，不连接 IMAP。
 *
 * 用于保证「只要客户已建档，历史邮件也会自动归档」：按邮箱逐个以所有者上下文
 * 重扫 `crm_account_id is null` 的收件/已发送邮件，命中联系人/客户邮箱即补写联系记录。
 * 每个邮箱单轮限量，失败只记日志，不影响其它邮箱与收信主流程。
 */
export async function backfillMailArchives(owner: Client): Promise<ArchiveBackfillSummary> {
  const { rows } = await owner.query<ClaimedMailAccount>(
    `select id, owner_user_id, department_id, email
       from mail_accounts
      where status = 'active' and owner_user_id is not null
      order by last_sync_at asc nulls first
      limit 20`,
  );
  let accounts = 0;
  let archived = 0;
  for (const account of rows) {
    try {
      const resolved = await loadAccountForSync(account.id, account);
      if (!resolved) {
        continue;
      }
      const count = await withUserContext(resolved.context, (client) =>
        archivePendingMessages(client, resolved.context, { accountId: account.id, limit: 10 }),
      );
      accounts += 1;
      archived += count;
    } catch (error) {
      log("warn", "mail_archive_backfill_failed", {
        account_id: account.id,
        error: errorMessage(error),
      });
    }
  }
  return { accounts, archived };
}

async function syncOneAccount(
  owner: Client,
  account: ClaimedMailAccount,
  token: string,
  summary: BackgroundSyncSummary,
): Promise<void> {
  try {
    const result = await runClaimedAccount(owner, account, token);
    if (result.status === "synced") {
      summary.synced += 1;
      summary.inboxInserted += result.stats?.inboxInserted ?? 0;
      summary.sentInserted += result.stats?.sentInserted ?? 0;
    } else if (result.status === "skipped") {
      summary.skipped += 1;
    } else if (result.status === "busy") {
      summary.busy += 1;
    } else {
      summary.failed += 1;
    }
  } finally {
    await releaseAccountLease(owner, account.id, token).catch((error) => {
      log("warn", "mail_lease_release_failed", {
        account_id: account.id,
        error: errorMessage(error),
      });
    });
  }
}

export async function syncMailAccountsBackground(owner: Client): Promise<BackgroundSyncSummary> {
  const intervalMinutes = numberFromEnv(
    process.env.MAIL_SYNC_INTERVAL_MINUTES,
    DEFAULT_INTERVAL_MINUTES,
    1,
    1440,
  );
  const maxAccounts = numberFromEnv(process.env.MAIL_SYNC_MAX_ACCOUNTS, DEFAULT_MAX_ACCOUNTS, 1, 20);
  const maxConcurrent = numberFromEnv(
    process.env.MAIL_SYNC_MAX_CONCURRENT,
    DEFAULT_MAX_CONCURRENT,
    1,
    10,
  );
  const token = randomUUID();
  const ttl = mailLeaseTtlSeconds();

  // 主动请求优先：页面打开或「全部邮箱」登记后立即在下一轮被领取
  const requested = await claimRequestedAccounts(owner, token, maxAccounts, ttl);
  const remaining = maxAccounts - requested.length;
  const due =
    remaining > 0 ? await claimDueAccounts(owner, token, remaining, intervalMinutes, ttl) : [];
  const claimed = [...requested, ...due];

  const summary: BackgroundSyncSummary = {
    considered: claimed.length,
    synced: 0,
    skipped: 0,
    failed: 0,
    busy: 0,
    inboxInserted: 0,
    sentInserted: 0,
  };

  await runWithConcurrency(claimed, maxConcurrent, (account) =>
    syncOneAccount(owner, account, token, summary),
  );

  return summary;
}
