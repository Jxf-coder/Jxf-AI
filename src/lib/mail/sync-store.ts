/**
 * 邮件同步落库核心：把 IMAP 拉到的邮件写入本地库。
 *
 * - 事务 A 去重入库 → 事务外落附件 → 事务 B 写附件元数据、自动匹配客户、推进游标；
 * - 收件箱与已发送共用同一套逻辑，各自维护 UID 游标；
 * - 不依赖 Next.js 运行时，交互式同步与后台定时同步都复用这里。
 */

import { randomUUID } from "node:crypto";

import type { ImapFlow } from "imapflow";
import type { PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import type { UserContext } from "@/lib/db/user-context";
import { withUserContext } from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";
import { archiveInteraction, countMatchedAccounts, findCrmTarget } from "@/lib/mail/archive";
import { mailAttachmentKey, putMailAttachment } from "@/lib/mail/attachments";
import { matchesMailBlocklist } from "@/lib/mail/blocklist";
import { loadDistributionRule, resolveDistributionAssignee } from "@/lib/mail/distribution";
import { notifyMailChange } from "@/lib/mail/events";
import {
  fetchInbound,
  fetchInboundOnClient,
  formatSyncCursor,
  parseSyncCursor,
  type InboundAttachment,
  type InboundFetchResult,
  type InboundMessage,
} from "@/lib/mail/imap-sync";
import { assertPublicMailHost } from "@/lib/mail/security";
import type { MailSyncSummary } from "@/lib/mail/types";

/** 同步落库所需的账号字段（不包含密文） */
export interface MailSyncAccount {
  id: string;
  department_id: string;
  email: string;
  imap_host: string;
  imap_port: number;
  username: string;
  initial_window_days: number;
  sync_cursor: string | null;
  sent_sync_cursor: string | null;
}

export interface MailSyncStats {
  inboxInserted: number;
  sentInserted: number;
  archived: number;
  attachments: number;
  skipped: number;
  blocked: number;
  hasMore: boolean;
  /** 有邮件读取或解析失败，游标停在该 UID 之前 */
  stalled: boolean;
}

type SyncMailboxKind = "inbox" | "sent";

/** 连续失败达到该次数后把账号标记为 error，停止后台自动重试 */
export const MAX_SYNC_FAILURES = 3;

interface SyncedStats {
  inserted: number;
  archived: number;
  attachments: number;
  blocked: number;
}

export interface PersistSyncedInput {
  context: UserContext;
  account: MailSyncAccount;
  result: InboundFetchResult;
  kind: SyncMailboxKind;
  /** 历史补拉不推进主同步游标，也不改动 last_sync_at */
  advanceCursor?: boolean;
  /** 审计动作；传 null 时跳过审计（如补拉由任务表自行记录） */
  auditAction?: "mail.synced" | "mail.backfilled" | null;
  /** 持有账号租约的 token：传入时游标只在仍持有租约时提交 */
  leaseOwner?: string | null;
}

/**
 * 推进游标：租约 token 存在时把提交条件绑定到 sync_lock_owner，
 * 租约丢失（被接管）则不提交，避免两个执行者交替推进同一条游标。
 */
async function advanceSyncCursor(
  client: PoolClient,
  context: UserContext,
  account: MailSyncAccount,
  kind: SyncMailboxKind,
  result: InboundFetchResult,
  leaseOwner: string | null | undefined,
  insertedCount: number,
): Promise<void> {
  const cursor = formatSyncCursor(result.uidValidity, result.nextCursorUid);
  const params: unknown[] = [cursor, account.id, context.tenantId];
  const conditions = ["id = $2", "tenant_id = $3"];
  if (leaseOwner) {
    params.push(leaseOwner);
    conditions.push(`sync_lock_owner = $${params.length}::uuid`);
  }
  const where = conditions.join(" and ");
  // 有新邮件入库时同步记录 last_new_at，供邮件页展示「最近有新信」
  const newMail = kind !== "sent" && insertedCount > 0 ? ", last_new_at = now()" : "";
  let statement: string;
  if (kind === "sent") {
    statement = `update mail_accounts
      set sent_sync_cursor = $1, last_sync_at = now()
    where ${where}`;
  } else if (result.stalledUid !== null) {
    // 有邮件解析失败时不重置失败计数，让连续失败能累计到退避阈值
    statement = `update mail_accounts
      set sync_cursor = $1, last_sync_at = now()${newMail}
    where ${where}`;
  } else {
    statement = `update mail_accounts
      set sync_cursor = $1, last_sync_at = now(), last_error = null, sync_fail_count = 0${newMail}
    where ${where}`;
  }
  await client.query(statement, params);
}

/**
 * 把已拉取的邮件写入本地：事务 A 去重入库 → 事务外落附件 → 事务 B 写附件元数据、
 * 自动匹配客户并推进对应文件夹的游标。
 */
export async function persistSyncedMessages(input: PersistSyncedInput): Promise<SyncedStats> {
  const { context, account, result, kind } = input;
  const advanceCursor = input.advanceCursor !== false;
  const auditAction = input.auditAction === undefined ? "mail.synced" : input.auditAction;
  const leaseOwner = input.leaseOwner ?? null;
  const isSent = kind === "sent";

  // 回执邮件不入库：先回写对应已发送邮件的送达/已读状态，其余邮件再走正常落库
  const receipts = result.messages.filter(
    (message) => message.deliveryReceipt !== null || message.readReceipt !== null,
  );
  const messages = result.messages.filter(
    (message) => message.deliveryReceipt === null && message.readReceipt === null,
  );
  if (receipts.length > 0) {
    await applyReceipts(context, account.id, receipts);
  }

  if (messages.length === 0) {
    if (advanceCursor) {
      await withUserContext(context, async (client) => {
        await advanceSyncCursor(client, context, account, kind, result, leaseOwner, 0);
      });
    }
    return { inserted: 0, archived: 0, attachments: 0, blocked: 0 };
  }

  // 事务 A：只插入新邮件；重复 Message-ID 直接跳过；黑名单只作用于收件箱
  const inserted = await withUserContext(context, async (client) => {
    const patterns = isSent
      ? []
      : (
          await client.query<{ pattern: string }>(
            "select lower(pattern) as pattern from mail_blocklist where tenant_id = $1",
            [context.tenantId],
          )
        ).rows.map((row) => row.pattern);
    const created: { message: InboundMessage; id: string; blocked: boolean }[] = [];

    for (const message of messages) {
      const id = randomUUID();
      const blockedSender = !isSent && matchesMailBlocklist(message.fromAddr, patterns);
      const { rows } = await client.query<{ id: string }>(
        `insert into mail_messages
           (id, tenant_id, account_id, message_id, thread_key, direction, folder,
            from_addr, to_addrs, cc_addrs, bcc_addrs, subject, body_text, body_html,
            sent_at, received_at, is_read, has_attachments, raw_headers, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9::text[], $10::text[], $11::text[],
                 $12, $13, $14, $15::timestamptz, $16::timestamptz, $17, false, $18::jsonb, now())
         on conflict (tenant_id, account_id, message_id) do nothing
         returning id`,
        [
          id,
          context.tenantId,
          account.id,
          message.messageId,
          message.threadKey,
          isSent ? "out" : "in",
          isSent ? "sent" : blockedSender ? "trash" : "inbox",
          message.fromAddr,
          message.toAddrs,
          message.ccAddrs,
          [],
          message.subject,
          message.bodyText,
          message.bodyHtml,
          message.sentAt ? message.sentAt.toISOString() : null,
          message.receivedAt ? message.receivedAt.toISOString() : null,
          isSent ? true : blockedSender ? true : message.isRead,
          JSON.stringify(message.rawHeaders),
        ],
      );
      if (rows[0]) {
        created.push({ message, id, blocked: blockedSender });
      }
    }
    return created;
  });

  // 附件文件先落盘（不在事务内），失败的单个附件只丢弃元数据；黑名单邮件不落附件
  const stored: { id: string; key: string; attachment: InboundAttachment }[] = [];
  for (const { message, id, blocked } of inserted) {
    if (blocked) {
      continue;
    }
    for (const attachment of message.attachments) {
      try {
        const key = mailAttachmentKey({
          accountId: account.id,
          messageId: id,
          filename: attachment.filename,
          sha256: attachment.sha256,
        });
        await putMailAttachment(key, attachment.bytes);
        stored.push({ id, key, attachment });
      } catch {
        // 单个附件落盘失败不影响邮件本身
      }
    }
  }

  // 事务 B：附件元数据、自动匹配客户、同步游标与审计
  const archived = await withUserContext(context, async (client) => {
    const filesByMessage = new Map<string, typeof stored>();
    for (const item of stored) {
      const list = filesByMessage.get(item.id) ?? [];
      list.push(item);
      filesByMessage.set(item.id, list);
    }

    // 分发规则只作用于收件箱；规则未配置时按手动分发处理
    const distributionRule = isSent
      ? null
      : await loadDistributionRule(client, context.tenantId, account.id);
    const mailboxOwnerUserId = distributionRule
      ? (
          await client.query<{ owner_user_id: string | null }>(
            "select owner_user_id from mail_accounts where id = $1 and tenant_id = $2",
            [account.id, context.tenantId],
          )
        ).rows[0]?.owner_user_id ?? null
      : null;
    // 轮流分派的游标：该邮箱最近一次已分发的对象
    let lastAssigneeUserId =
      distributionRule?.mode === "auto"
        ? (
            await client.query<{ distributed_to: string | null }>(
              `select distributed_to
                 from mail_messages
                where tenant_id = $1 and account_id = $2 and distributed_to is not null
                order by distributed_at desc nulls last
                limit 1`,
              [context.tenantId, account.id],
            )
          ).rows[0]?.distributed_to ?? null
        : null;

    let archivedCount = 0;
    for (const { message, id, blocked } of inserted) {
      if (blocked) {
        continue;
      }
      const files = filesByMessage.get(id) ?? [];
      for (const file of files) {
        await client.query(
          `insert into mail_attachments
             (tenant_id, message_id, filename, storage_key, mime, size_bytes, sha256, content_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            context.tenantId,
            id,
            file.attachment.filename,
            file.key,
            file.attachment.mime,
            file.attachment.bytes.byteLength,
            file.attachment.sha256,
            file.attachment.contentId,
          ],
        );
      }
      if (files.length > 0) {
        await client.query(
          "update mail_messages set has_attachments = true where id = $1 and tenant_id = $2",
          [id, context.tenantId],
        );
      }

      // 收件箱按发件人匹配客户；已发送按收件人匹配客户
      const matchAddresses = isSent ? [...message.toAddrs, ...message.ccAddrs] : [message.fromAddr];
      const target = await findCrmTarget(client, matchAddresses);

      // 分发优先级：命中已有客户时一律交给客户档案当前负责人；
      // 只有未命中客户时才进入分发模式（手动 / 指定人员 / 关键字 / 轮流）
      if (!isSent && !blocked) {
        let assignee: string | null = null;
        if (target) {
          const owner = await client.query<{ owner_user_id: string | null }>(
            "select owner_user_id from crm_accounts where id = $1",
            [target.accountId],
          );
          assignee = owner.rows[0]?.owner_user_id ?? null;
        }
        if (!assignee && distributionRule) {
          assignee = resolveDistributionAssignee({
            rule: distributionRule,
            subject: message.subject,
            body: message.bodyText || message.bodyHtml.replace(/<[^>]+>/g, " "),
            lastAssigneeUserId,
            mailboxOwnerUserId,
          });
        }
        if (assignee) {
          const updated = await client.query<{ id: string }>(
            `update mail_messages
                set distributed_to = $1, distributed_at = now(), distributed_by = $2
              where id = $3 and tenant_id = $4 and distributed_to is null
              returning id`,
            [assignee, context.userId, id, context.tenantId],
          );
          if (updated.rows[0]) {
            lastAssigneeUserId = assignee;
          }
        }
      }

      if (!target) {
        continue;
      }
      // 同一地址命中多个在用客户时不猜归属，留待人工认领
      if ((await countMatchedAccounts(client, matchAddresses)) > 1) {
        continue;
      }
      const wrote = await archiveInteraction(client, context, {
        messageId: id,
        crmAccountId: target.accountId,
        crmContactId: target.contactId,
        direction: isSent ? "out" : "in",
        subject: message.subject,
        content: message.bodyText || message.bodyHtml.replace(/<[^>]+>/g, " "),
        occurredAt: (message.receivedAt ?? message.sentAt ?? new Date()).toISOString(),
      });
      if (!wrote) {
        continue;
      }
      archivedCount += 1;
      await client.query(
        `update mail_messages
            set crm_account_id = $1, crm_contact_id = $2, claimed_at = now(), claimed_by = $3
          where id = $4 and tenant_id = $5`,
        [target.accountId, target.contactId, context.userId, id, context.tenantId],
      );
    }

    if (advanceCursor) {
      await advanceSyncCursor(client, context, account, kind, result, leaseOwner, inserted.length);
    }

    if (auditAction) {
      await auditSync(client, context, account, kind, result, {
        inserted: inserted.length,
        archived: archivedCount,
        attachments: stored.length,
        blocked: inserted.filter((item) => item.blocked).length,
      }, auditAction);
    }

    // 附件与客户匹配已落库后再广播：提交时投递，回滚不投递
    if (inserted.length > 0) {
      await notifyMailChange(client, {
        tenantId: context.tenantId,
        accountId: account.id,
        kind: "sync",
        inserted: inserted.length,
      });
    }

    return archivedCount;
  });

  return {
    inserted: inserted.length,
    archived,
    attachments: stored.length,
    blocked: inserted.filter((item) => item.blocked).length,
  };
}

/**
 * 回执邮件不入库：按原始 Message-ID 回写已发送邮件的送达/已读状态。
 * 匹配不到原邮件时只记日志，避免把回执当成普通来信显示在收件箱。
 */
async function applyReceipts(
  context: UserContext,
  accountId: string,
  receipts: InboundMessage[],
): Promise<void> {
  await withUserContext(context, async (client) => {
    for (const message of receipts) {
      const delivery = message.deliveryReceipt;
      if (delivery) {
        const updated = await client.query<{ to_addrs: string[] | null; cc_addrs: string[] | null }>(
          `update mail_messages
              set dsn_status = $1, dsn_at = now(), dsn_detail = $2
            where tenant_id = $3 and account_id = $4 and direction = 'out' and message_id = $5
            returning to_addrs, cc_addrs`,
          [delivery.status, delivery.detail, context.tenantId, accountId, delivery.originalMessageId],
        );
        const row = updated.rows[0];
        if (!row) {
          log("warn", "mail_dsn_unmatched", {
            account_id: accountId,
            message_id: delivery.originalMessageId.slice(0, 120),
          });
        } else {
          log("info", "mail_dsn_applied", { account_id: accountId, status: delivery.status });
        }

        // 硬退信：把原邮件收件人加入抑制名单，并同步 CRM 邮箱状态为 bounced
        if (row && delivery.status === "failed") {
          const recipients = [...(row.to_addrs ?? []), ...(row.cc_addrs ?? [])]
            .map((email) => email.trim().toLowerCase())
            .filter((email) => email.includes("@"));
          for (const email of recipients) {
            await client.query("select app.record_mail_suppression($1, $2, $3, $4)", [
              email,
              "hard_bounce",
              delivery.detail,
              accountId,
            ]);
          }
          if (recipients.length > 0) {
            const marked = await client.query<{ count: number }>(
              "select app.mark_crm_email_bounced($1::text[]) as count",
              [recipients],
            );
            log("info", "mail_dsn_suppressed", {
              account_id: accountId,
              suppressed: recipients.length,
              crm_marked: Number(marked.rows[0]?.count ?? 0),
            });
          }
        }
      }

      const read = message.readReceipt;
      if (read) {
        const updated = await client.query(
          `update mail_messages
              set mdn_status = 'read', mdn_at = now()
            where tenant_id = $1 and account_id = $2 and direction = 'out' and message_id = $3`,
          [context.tenantId, accountId, read.originalMessageId],
        );
        if ((updated.rowCount ?? 0) === 0) {
          log("warn", "mail_mdn_unmatched", {
            account_id: accountId,
            message_id: read.originalMessageId.slice(0, 120),
          });
        } else {
          log("info", "mail_mdn_applied", { account_id: accountId });
        }
      }
    }
  });
}

/** 同步审计与通用落库解耦，避免把审计字段散落在各处 */
async function auditSync(
  client: PoolClient,
  context: UserContext,
  account: MailSyncAccount,
  kind: SyncMailboxKind,
  result: InboundFetchResult,
  counts: { inserted: number; archived: number; attachments: number; blocked: number },
  action: "mail.synced" | "mail.backfilled",
): Promise<void> {
  await auditInTx(client, context, {
    actorUserId: context.userId,
    departmentId: account.department_id,
    action,
    targetType: "mail_account",
    targetId: account.id,
    payload: {
      accountEmail: account.email,
      mailbox: kind,
      initial: result.initial,
      fetched: result.messages.length,
      inserted: counts.inserted,
      archived: counts.archived,
      attachments: counts.attachments,
      skippedTooLarge: result.skippedTooLarge,
      blocked: counts.blocked,
      hasMore: result.hasMore,
    },
  });
}

/**
 * 游标异常只记账号与 UID，不写主题、发件人或正文：
 * - UIDVALIDITY 变化：旧游标失效，已按回拉窗口重置；
 * - 单封失败：游标停在该 UID 之前，下一轮重试。
 */
function logCursorIssue(accountId: string, mailbox: SyncMailboxKind, result: InboundFetchResult): void {
  if (result.uidValidityReset) {
    log("warn", "mail_uidvalidity_reset", {
      account_id: accountId,
      mailbox,
      uid_validity: result.uidValidity,
    });
  }
  if (result.stalledUid !== null) {
    log("warn", "mail_sync_stalled", {
      account_id: accountId,
      mailbox,
      uid: result.stalledUid,
    });
  }
}

/**
 * 同步单个邮箱：先收件箱，再已发送（独立游标）。
 * 已发送失败只记日志，不影响已完成的收件箱同步。
 */
export async function syncAccountMailboxes(input: {
  context: UserContext;
  account: MailSyncAccount;
  secret: string;
  limit: number;
  /** 账号租约 token：传入时游标只在仍持有租约时提交 */
  leaseOwner?: string | null;
  /** IDLE 传入已打开 INBOX 的连接：收件箱复用该连接，不再新建 */
  inboxClient?: ImapFlow | null;
}): Promise<MailSyncStats> {
  const { context, account, secret, limit } = input;
  const leaseOwner = input.leaseOwner ?? null;
  const host = await assertPublicMailHost(account.imap_host, account.imap_port);
  const windowDays = Math.max(1, Math.min(365, Number(account.initial_window_days) || 90));
  const common = {
    host,
    port: account.imap_port,
    username: account.username,
    secret,
    since: new Date(Date.now() - windowDays * 86_400_000),
    limit,
  };

  const stats: MailSyncStats = {
    inboxInserted: 0,
    sentInserted: 0,
    archived: 0,
    attachments: 0,
    skipped: 0,
    blocked: 0,
    hasMore: false,
    stalled: false,
  };

  const inboxCursor = parseSyncCursor(account.sync_cursor);
  const inboxInput = {
    ...common,
    cursorUid: inboxCursor.uid,
    cursorUidValidity: inboxCursor.uidValidity,
  };
  const inboxResult = input.inboxClient
    ? await fetchInboundOnClient(input.inboxClient, inboxInput, { mailboxOpened: true })
    : await fetchInbound(inboxInput);
  logCursorIssue(account.id, "inbox", inboxResult);
  const inboxStats = await persistSyncedMessages({
    context,
    account,
    result: inboxResult,
    kind: "inbox",
    leaseOwner,
  });
  const summary: MailSyncSummary = {
    at: new Date().toISOString(),
    inserted: inboxStats.inserted,
    skipped: inboxResult.skippedTooLarge,
    blocked: inboxStats.blocked,
    archived: inboxStats.archived,
    attachments: inboxStats.attachments,
    hasMore: inboxResult.hasMore,
  };
  stats.inboxInserted = inboxStats.inserted;
  stats.archived += inboxStats.archived;
  stats.attachments += inboxStats.attachments;
  stats.skipped += inboxResult.skippedTooLarge;
  stats.blocked += inboxStats.blocked;
  stats.hasMore = stats.hasMore || inboxResult.hasMore;
  stats.stalled = stats.stalled || inboxResult.stalledUid !== null;

  try {
    const sentCursor = parseSyncCursor(account.sent_sync_cursor);
    const sentResult = await fetchInbound({
      ...common,
      cursorUid: sentCursor.uid,
      cursorUidValidity: sentCursor.uidValidity,
      mailbox: "sent",
    });
    logCursorIssue(account.id, "sent", sentResult);
    if (!sentResult.mailboxMissing) {
      const sentStats = await persistSyncedMessages({
        context,
        account,
        result: sentResult,
        kind: "sent",
        leaseOwner,
      });
      stats.sentInserted = sentStats.inserted;
      stats.archived += sentStats.archived;
      stats.attachments += sentStats.attachments;
      stats.skipped += sentResult.skippedTooLarge;
      stats.hasMore = stats.hasMore || sentResult.hasMore;
      stats.stalled = stats.stalled || sentResult.stalledUid !== null;
    }
  } catch (error) {
    log("warn", "mail_sent_sync_failed", {
      account_id: account.id,
      error: errorMessage(error),
    });
  }

  // 摘要只记录收件箱结果；写入失败不影响已完成的邮件落库
  try {
    await recordSyncSummary(context, account.id, summary);
  } catch (error) {
    log("warn", "mail_sync_summary_failed", {
      account_id: account.id,
      error: errorMessage(error),
    });
  }

  return stats;
}

/** 持久化最近一次收信摘要，供邮件设置页直接展示 */
async function recordSyncSummary(
  context: UserContext,
  accountId: string,
  summary: MailSyncSummary,
): Promise<void> {
  await withUserContext(context, async (client) => {
    await client.query(
      `update mail_accounts
          set last_sync_summary = $1::jsonb
        where id = $2 and tenant_id = $3`,
      [JSON.stringify(summary), accountId, context.tenantId],
    );
  });
}

/**
 * 记录一次同步失败：累加连续失败次数，达到阈值后把账号标记为 error，
 * 后台定时收信只挑 status = 'active' 的账号，从而停止自动重试。
 * 成功同步任意一次都会把计数清零（见 persistSyncedMessages）。
 */
export async function recordSyncFailure(
  context: UserContext,
  accountId: string,
  reason: string,
): Promise<{ failures: number; status: string } | null> {
  const message = reason.replace(/[\r\n]+/g, " ").slice(0, 300);
  return withUserContext(context, async (client) => {
    const { rows } = await client.query<{ sync_fail_count: number; status: string }>(
      `update mail_accounts
          set last_error = $1,
              sync_fail_count = sync_fail_count + 1,
              status = case when sync_fail_count + 1 >= $2 then 'error' else status end
        where id = $3 and tenant_id = $4
        returning sync_fail_count, status`,
      [message, MAX_SYNC_FAILURES, accountId, context.tenantId],
    );
    const row = rows[0];
    return row ? { failures: Number(row.sync_fail_count), status: row.status } : null;
  });
}

