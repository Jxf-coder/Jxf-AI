/**
 * 后台定时收信（宿主机 runner 使用）。
 *
 * 用 owner 连接挑出「到期该同步」的邮箱，再逐个以**邮箱所有者本人的上下文**调用
 * syncAccountMailboxes：落库仍走 jxf_app + RLS，不新开任何绕过策略的通道。
 *
 * - 只处理 status = 'active' 且有 owner_user_id 的邮箱；
 * - 按 last_sync_at 升序，每轮最多 N 个，配合间隔分钟数做限频；
 * - 单个邮箱失败只回写 last_error，不影响其它邮箱。
 */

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

import {
  MAX_SYNC_FAILURES,
  recordSyncFailure,
  syncAccountMailboxes,
  type MailSyncAccount,
} from "./sync-store";

const DEFAULT_INTERVAL_MINUTES = 5;
const DEFAULT_MAX_ACCOUNTS = 5;
const SYNC_BATCH_SIZE = 30;

interface BackgroundAccountRow extends MailSyncAccount {
  owner_user_id: string | null;
}

export interface BackgroundSyncSummary {
  /** 本轮捞到的到期邮箱数 */
  considered: number;
  /** 成功同步（含没有新邮件）的邮箱数 */
  synced: number;
  /** 因缺少任用/凭据而跳过的邮箱数 */
  skipped: number;
  failed: number;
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

/** 记录一次同步失败，并在首次达到阈值时推送一次通知（避免每轮重复提醒） */
async function recordFailureAndNotify(
  context: UserContext,
  accountId: string,
  accountEmail: string,
  reason: string,
): Promise<void> {
  const failure = await recordSyncFailure(context, accountId, reason);
  if (!failure || failure.failures !== MAX_SYNC_FAILURES) {
    return;
  }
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

export async function syncMailAccountsBackground(owner: Client): Promise<BackgroundSyncSummary> {
  const intervalMinutes = numberFromEnv(process.env.MAIL_SYNC_INTERVAL_MINUTES, DEFAULT_INTERVAL_MINUTES, 1, 1440);
  const maxAccounts = numberFromEnv(process.env.MAIL_SYNC_MAX_ACCOUNTS, DEFAULT_MAX_ACCOUNTS, 1, 20);

  const { rows } = await owner.query<BackgroundAccountRow>(
    `select a.id, a.department_id, a.email, a.imap_host, a.imap_port, a.username,
            a.initial_window_days, a.sync_cursor, a.sent_sync_cursor, a.owner_user_id
       from mail_accounts a
      where a.status = 'active'
        and a.owner_user_id is not null
        and (a.last_sync_at is null or a.last_sync_at < now() - ($1 || ' minutes')::interval)
      order by a.last_sync_at asc nulls first
      limit $2`,
    [String(intervalMinutes), maxAccounts],
  );

  const summary: BackgroundSyncSummary = {
    considered: rows.length,
    synced: 0,
    skipped: 0,
    failed: 0,
    inboxInserted: 0,
    sentInserted: 0,
  };

  for (const account of rows) {
    const ownerUserId = account.owner_user_id;
    if (!ownerUserId) {
      summary.skipped += 1;
      continue;
    }

    try {
      // 选与邮箱同部门的任用，避免跨部门上下文导致写入被 RLS 拒掉
      const memberships = await listActiveMemberships(ownerUserId);
      const membership =
        memberships.find((item) => item.departmentId === account.department_id) ??
        memberships.find((item) => item.level === "L1") ??
        memberships[0];
      if (!membership) {
        summary.skipped += 1;
        log("warn", "mail_bg_sync_no_membership", { account_id: account.id });
        continue;
      }
      const context = await resolveUserContextForMembership(ownerUserId, membership.id);
      if (!context.accessLevel) {
        summary.skipped += 1;
        continue;
      }

      // 重新在用户上下文里读账号与密文：凭据函数只承认 L1 / 负责人 / 本部门 L2
      const loaded = await withUserContext(context, async (client) => {
        const { rows } = await client.query<MailSyncAccount & { secret_enc: string | null }>(
          `select a.id, a.department_id, a.email, a.imap_host, a.imap_port, a.username,
                  a.initial_window_days, a.sync_cursor, a.sent_sync_cursor,
                  app.mail_account_secret(a.id) as secret_enc
             from mail_accounts a
            where a.id = $1 and a.tenant_id = $2`,
          [account.id, context.tenantId],
        );
        return rows[0] ?? null;
      });
      if (!loaded) {
        summary.skipped += 1;
        continue;
      }

      if (!loaded.secret_enc) {
        summary.skipped += 1;
        await recordFailureAndNotify(
          context,
          account.id,
          account.email,
          "该邮箱没有可用凭据，请在邮件设置重新填写密码",
        );
        continue;
      }
      const secret = decryptSecret(loaded.secret_enc);
      if (!secret) {
        summary.skipped += 1;
        await recordFailureAndNotify(
          context,
          account.id,
          account.email,
          "邮箱凭据无法解密，请在邮件设置重新填写密码",
        );
        continue;
      }

      const stats = await syncAccountMailboxes({
        context,
        account: loaded,
        secret,
        limit: SYNC_BATCH_SIZE,
      });
      summary.synced += 1;
      summary.inboxInserted += stats.inboxInserted;
      summary.sentInserted += stats.sentInserted;
    } catch (error) {
      summary.failed += 1;
      const reason = error instanceof Error ? error.message : "未知错误";
      log("warn", "mail_bg_sync_failed", {
        account_id: account.id,
        error: errorMessage(error),
      });
      // 失败原因回写交给一个独立上下文，回写失败不能再影响其它邮箱
      try {
        const memberships = await listActiveMemberships(ownerUserId);
        const membership =
          memberships.find((item) => item.departmentId === account.department_id) ?? memberships[0];
        if (membership) {
          const context = await resolveUserContextForMembership(ownerUserId, membership.id);
          if (context.accessLevel) {
            await recordFailureAndNotify(context, account.id, account.email, reason);
          }
        }
      } catch (writeError) {
        log("warn", "mail_bg_sync_error_record_failed", {
          account_id: account.id,
          error: errorMessage(writeError),
        });
      }
    }
  }

  return summary;
}
