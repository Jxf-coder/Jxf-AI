/**
 * 按客户域名历史补拉：任务领取、IMAP 分页拉取与进度回写。
 *
 * - 只由宿主机 ops runner 以 owner 连接领取任务，落库仍走邮箱所有者上下文 + RLS；
 * - 同一邮箱同一时刻只允许 1 个任务（库层唯一索引），租户级运行中任务上限 2；
 * - 每个任务先补收件箱（from 域名），再补已发送（to 域名），游标按 UID 推进；
 * - 每轮最多处理 2 批 × 30 封，进度落库，可随时取消（下一批前检查状态）。
 */

import type { Client } from "pg";

import {
  listActiveMemberships,
  resolveUserContextForMembership,
  withUserContext,
} from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";
import { decryptSecret } from "@/lib/settings/crypto";

import { fetchInbound } from "./imap-sync";
import { assertPublicMailHost } from "./security";
import { persistSyncedMessages, type MailSyncAccount } from "./sync-store";

const BACKFILL_BATCH_SIZE = 30;
const BACKFILL_BATCHES_PER_TICK = 2;
const TENANT_RUNNING_LIMIT = 2;
const MAX_ATTEMPTS = 3;

interface BackfillTaskRow {
  id: string;
  tenant_id: string;
  account_id: string;
  department_id: string;
  created_by: string | null;
  crm_account_id: string | null;
  domain: string;
  window_start: Date;
  window_end: Date;
  phase: "inbox" | "sent";
  status: string;
  cursor_uid: number;
  processed: number;
  inserted: number;
  skipped: number;
  attempts: number;
}

export interface MailBackfillTickSummary {
  picked: number;
  completed: number;
  failed: number;
  inserted: number;
  skipped: number;
}

/** runner 重启时把中断的运行中任务放回队列，避免永久卡住 */
export async function recoverStaleMailBackfillTasks(owner: Client): Promise<number> {
  const { rowCount } = await owner.query(
    `update mail_backfill_tasks
        set status = 'pending',
            error = '后台任务中断，等待重试'
      where status = 'running'`,
  );
  return rowCount ?? 0;
}

/**
 * 领取一个待处理任务：按租户统计运行中数量，恒定上限 2；
 * 单邮箱串行由部分唯一索引保证。
 */
async function claimTask(owner: Client): Promise<BackfillTaskRow | null> {
  const { rows } = await owner.query<BackfillTaskRow>(
    `update mail_backfill_tasks t
        set status = 'running',
            started_at = coalesce(t.started_at, now()),
            finished_at = null,
            error = null,
            attempts = t.attempts + 1
       from mail_accounts a
      where a.id = t.account_id
        and t.id = (
          select x.id
            from mail_backfill_tasks x
           where x.status = 'pending'
             and (
               select count(*)
                 from mail_backfill_tasks y
                where y.tenant_id = x.tenant_id
                  and y.status = 'running'
             ) < $1
           order by x.created_at
           limit 1
           for update skip locked
        )
      returning t.id, t.tenant_id, t.account_id, a.department_id, t.created_by,
                t.crm_account_id, t.domain, t.window_start, t.window_end, t.phase,
                t.status, t.cursor_uid, t.processed, t.inserted, t.skipped, t.attempts`,
    [TENANT_RUNNING_LIMIT],
  );
  return rows[0] ?? null;
}

/** 用任务创建者的部门任用构造上下文，再按该上下文读取账号与密文 */
async function loadTaskContext(owner: Client, task: BackfillTaskRow) {
  if (!task.created_by) {
    throw new Error("任务缺少发起人，无法读取邮箱凭据");
  }
  const memberships = await listActiveMemberships(task.created_by);
  const membership =
    memberships.find((item) => item.departmentId === task.department_id) ??
    memberships.find((item) => item.level === "L1") ??
    memberships[0];
  if (!membership) {
    throw new Error("任务发起人没有有效任用，无法执行补拉");
  }
  const context = await resolveUserContextForMembership(task.created_by, membership.id);
  if (!context.accessLevel) {
    throw new Error("任务发起人的任用已失效，无法执行补拉");
  }

  const loaded = await withUserContext(context, async (client) => {
    const { rows } = await client.query<MailSyncAccount & { secret_enc: string | null }>(
      `select a.id, a.department_id, a.email, a.imap_host, a.imap_port, a.username,
              a.initial_window_days, a.sync_cursor, a.sent_sync_cursor,
              app.mail_account_secret(a.id) as secret_enc
         from mail_accounts a
        where a.id = $1 and a.tenant_id = $2`,
      [task.account_id, context.tenantId],
    );
    return rows[0] ?? null;
  });
  if (!loaded) {
    throw new Error("邮箱账号不存在或已无权访问");
  }
  if (!loaded.secret_enc) {
    throw new Error("该邮箱没有可用凭据，请在邮件设置重新填写密码");
  }
  const secret = decryptSecret(loaded.secret_enc);
  if (!secret) {
    throw new Error("邮箱凭据无法解密，请在邮件设置重新填写密码");
  }
  return { context, account: loaded, secret };
}

async function updateProgress(
  owner: Client,
  task: BackfillTaskRow,
  next: {
    status: "pending" | "completed";
    phase: "inbox" | "sent";
    cursorUid: number;
    processed: number;
    inserted: number;
    skipped: number;
  },
): Promise<boolean> {
  // 只有仍处于 running 的任务才回写，用户取消后立即停止
  const result = await owner.query(
    `update mail_backfill_tasks
        set status = $1,
            phase = $2,
            cursor_uid = $3,
            processed = processed + $4,
            inserted = inserted + $5,
            skipped = skipped + $6,
            error = null,
            finished_at = case when $1 = 'completed' then now() else null end
      where id = $7 and status = 'running'`,
    [
      next.status,
      next.phase,
      next.cursorUid,
      next.processed,
      next.inserted,
      next.skipped,
      task.id,
    ],
  );
  return (result.rowCount ?? 0) > 0;
}

async function markFailure(owner: Client, task: BackfillTaskRow, reason: string): Promise<void> {
  const message = reason.replace(/[\r\n]+/g, " ").slice(0, 500);
  const failed = task.attempts >= MAX_ATTEMPTS;
  await owner.query(
    `update mail_backfill_tasks
        set status = $1,
            error = $2,
            finished_at = case when $1 = 'failed' then now() else null end
      where id = $3 and status = 'running'`,
    [failed ? "failed" : "pending", message, task.id],
  );
  log(failed ? "warn" : "info", "mail_backfill_task_failed", {
    task_id: task.id,
    attempts: task.attempts,
    error: message,
  });
}

async function processTask(
  owner: Client,
  task: BackfillTaskRow,
): Promise<{ completed: boolean; failed: boolean; inserted: number; skipped: number }> {
  let inserted = 0;
  let skipped = 0;
  const { context, account, secret } = await loadTaskContext(owner, task);
  const host = await assertPublicMailHost(account.imap_host, account.imap_port);

  let phase = task.phase;
  let cursorUid = task.cursor_uid;

  for (let batch = 0; batch < BACKFILL_BATCHES_PER_TICK; batch += 1) {
    const isSent = phase === "sent";
    const result = await fetchInbound({
      host,
      port: account.imap_port,
      username: account.username,
      secret,
      since: task.window_start,
      before: task.window_end,
      cursorUid,
      limit: BACKFILL_BATCH_SIZE,
      mailbox: isSent ? "sent" : "inbox",
      mode: "backfill",
      addressDomain: task.domain,
      addressField: isSent ? "to" : "from",
    });

    if (result.mailboxMissing) {
      const updated = await updateProgress(owner, task, {
        status: "completed",
        phase,
        cursorUid,
        processed: 0,
        inserted: 0,
        skipped: 0,
      });
      return { completed: updated, failed: false, inserted, skipped };
    }

    const stats = await persistSyncedMessages({
      context,
      account,
      result,
      kind: isSent ? "sent" : "inbox",
      advanceCursor: false,
      auditAction: "mail.backfilled",
    });
    inserted += stats.inserted;
    skipped += result.skippedTooLarge;
    cursorUid = result.nextCursorUid;

    if (result.hasMore) {
      const updated = await updateProgress(owner, task, {
        status: "pending",
        phase,
        cursorUid,
        processed: result.messages.length,
        inserted: stats.inserted,
        skipped: result.skippedTooLarge,
      });
      return { completed: false, failed: false, inserted, skipped };
    }

    // 收件箱补完切到已发送；已发送补完则任务结束
    if (!isSent) {
      phase = "sent";
      cursorUid = 0;
      const updated = await updateProgress(owner, task, {
        status: "pending",
        phase,
        cursorUid,
        processed: result.messages.length,
        inserted: stats.inserted,
        skipped: result.skippedTooLarge,
      });
      return { completed: false, failed: false, inserted, skipped };
    }

    const updated = await updateProgress(owner, task, {
      status: "completed",
      phase,
      cursorUid,
      processed: result.messages.length,
      inserted: stats.inserted,
      skipped: result.skippedTooLarge,
    });
    return { completed: updated, failed: false, inserted, skipped };
  }

  return { completed: false, failed: false, inserted, skipped };
}

/** 每个调度周期处理一个任务的一部分，避免长时间占用 runner */
export async function runMailBackfillTick(owner: Client): Promise<MailBackfillTickSummary> {
  const summary: MailBackfillTickSummary = {
    picked: 0,
    completed: 0,
    failed: 0,
    inserted: 0,
    skipped: 0,
  };

  const task = await claimTask(owner);
  if (!task) {
    return summary;
  }
  summary.picked = 1;

  try {
    const result = await processTask(owner, task);
    summary.inserted += result.inserted;
    summary.skipped += result.skipped;
    if (result.completed) {
      summary.completed = 1;
      log("info", "mail_backfill_completed", {
        task_id: task.id,
        domain: task.domain,
        processed: task.processed + result.inserted,
      });
    }
    if (result.failed) {
      summary.failed = 1;
    }
  } catch (error) {
    summary.failed = 1;
    await markFailure(owner, task, errorMessage(error));
  }

  return summary;
}
