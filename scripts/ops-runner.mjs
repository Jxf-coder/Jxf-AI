/**
 * P5 切片 2：运维任务 runner（宿主机常驻进程）。
 *
 * Web 容器不持有 docker 权限，只负责往 ops_tasks 落单；
 * 本脚本用 owner 连接领取任务，执行白名单内的固定命令，再回写状态。
 *
 * 用法：
 *   npm run ops:runner            # 常驻轮询（3 秒一次）+ 连接器心跳 + 产线推进 + 邮件定时收信
 *   npm run ops:runner -- --once  # 执行一轮任务后退出，可交给 cron / systemd timer
 *   npm run ops:runner -- --health-once   # 只做一次连接器体检后退出
 *   npm run ops:runner -- --pipelines-once # 只推进一轮产线后退出
 *   npm run ops:runner -- --mail-sync-once # 只做一轮邮件收信后退出
 *   npm run ops:runner -- --mail-backfill-once # 只推进一轮历史补拉后退出
 *   npm run ops:runner -- --mail-reminder-once # 只扫一轮未回复提醒后退出
 *   npm run ops:runner -- --crm-reminder-once # 只扫一轮 CRM 提醒后退出
 *   npm run ops:runner -- --mail-auto-reply-once # 只跑一轮自动回复后退出
 *   npm run ops:runner -- --mail-campaign-once # 只推进一轮邮件群发任务后退出
 *   npm run ops:runner -- --mail-outbox-once # 只推进一轮写邮件定时发信后退出
 *   npm run ops:runner -- --no-health     # 关闭周期性连接器体检
 *   npm run ops:runner -- --no-pipelines  # 关闭产线定时触发与链式推进
 *   npm run ops:runner -- --no-mail-sync  # 关闭邮件定时收信
 *   npm run ops:runner -- --no-mail-backfill # 关闭历史补拉任务
 *   npm run ops:runner -- --no-mail-reminder # 关闭未回复提醒
 *   npm run ops:runner -- --no-crm-reminder  # 关闭 CRM 提醒生成
 *   npm run ops:runner -- --no-mail-auto-reply # 关闭自动回复
 *   npm run ops:runner -- --no-mail-campaign # 关闭邮件群发任务推进
 *   npm run ops:runner -- --no-mail-outbox # 关闭写邮件定时发信推进
 *   npm run ops:runner -- --no-mail        # 关闭全部邮件/收信循环（Docker 部署交给 mail-worker 容器）
 *   npm run ops:runner -- --no-ops-tasks   # 不领取运维任务（容器内没有 docker CLI 时使用）
 *
 * 依赖：宿主机已 `npm install`（runner 通过 tsx 直接加载 src/lib 下的 TS 模块）。
 *
 * 安全边界：
 * - 只支持 backup / restore_verify 两种类型，参数只有 cold；
 * - 不拼接 shell，不执行来自数据库的任意命令或路径；
 * - 恢复演练固定使用最近一次备份，永不覆盖生产库；
 * - 产线推进仍走 assignWork（jxf_app + RLS），使用产线发起人的用户上下文。
 */
import { spawnSync } from "node:child_process";
import path from "node:path";

import { Client } from "pg";

import { checkConnectorsAsOwner, sendHealthWebhook } from "../src/lib/mcp/health.ts";
import { resolveUserContext } from "../src/lib/db/user-context.ts";
import { generateCrmReminders } from "../src/lib/crm/reminders.ts";
import { deliverPendingCrmReminders } from "../src/lib/crm/reminder-delivery.ts";
import {
  recoverStaleMailBackfillTasks,
  runMailBackfillTick,
} from "../src/lib/mail/backfill.ts";
import { runMailAutoReplyTick } from "../src/lib/mail/auto-reply.ts";
import { runMailCampaignTick } from "../src/lib/mail/campaign.ts";
import { runMailOutboxTick } from "../src/lib/mail/outbox.ts";
import { syncMailAccountsBackground, backfillMailArchives } from "../src/lib/mail/background-sync.ts";
import { createMailIdleManager } from "../src/lib/mail/idle.ts";
import { remindUnrepliedMail } from "../src/lib/mail/reminders.ts";
import { advancePipelineRuns, sweepScheduledPipelines } from "../src/lib/pipeline-runner.ts";
import { sweepAutomationTasks } from "../src/lib/automation.ts";
import {
  dispatchPipelineEvents,
  publishPipelineEventSafe,
} from "../src/lib/pipeline-events.ts";
import {
  notifyAutomationFailure,
  notifyHealthAlert,
  notifyOpsTaskFailure,
  notifyPipelineFailure,
} from "../src/lib/notifications/events.ts";
import { ROOT, latestBackupDir, parseArgs } from "./lib/delivery.mjs";

const HOST = process.env.SEED_DB_HOST ?? "127.0.0.1";
const PORT = process.env.SEED_DB_PORT ?? process.env.POSTGRES_PORT ?? "5432";
const DB = process.env.POSTGRES_DB;
const OWNER_URL = `postgresql://${process.env.JXF_OWNER_USER}:${process.env.JXF_OWNER_PASSWORD}@${HOST}:${PORT}/${DB}`;
const POLL_MS = 3_000;
const HEALTH_INTERVAL_MS =
  Number.parseInt(process.env.MCP_HEALTH_INTERVAL_MS ?? "300000", 10) || 300_000;
const PIPELINE_TICK_MS =
  Number.parseInt(process.env.PIPELINE_TICK_MS ?? "60000", 10) || 60_000;
/** 邮件定时收信的调度间隔；单个邮箱的实际间隔由 MAIL_SYNC_INTERVAL_MINUTES 控制 */
const MAIL_SYNC_TICK_MS =
  Number.parseInt(process.env.MAIL_SYNC_TICK_MS ?? "60000", 10) || 60_000;
/** 存量补归档间隔：只读写数据库、不连 IMAP，与收信节奏解耦 */
const MAIL_ARCHIVE_TICK_MS =
  Number.parseInt(process.env.MAIL_ARCHIVE_TICK_MS ?? "120000", 10) || 120_000;
/** 历史补拉任务推进间隔；任务本身按 UID 游标分页，不抢占实时收信 */
const MAIL_BACKFILL_TICK_MS =
  Number.parseInt(process.env.MAIL_BACKFILL_TICK_MS ?? "60000", 10) || 60_000;
/** 未回复提醒扫描间隔；默认 30 分钟 */
const MAIL_REMINDER_TICK_MS =
  Number.parseInt(process.env.MAIL_REMINDER_TICK_MS ?? "1800000", 10) || 1_800_000;
/** CRM 提醒生成扫描间隔；默认 30 分钟 */
const CRM_REMINDER_TICK_MS =
  Number.parseInt(process.env.CRM_REMINDER_TICK_MS ?? "1800000", 10) || 1_800_000;
/** 自动回复扫描间隔；默认 1 分钟，具体发不发由每个邮箱的配置与时间段决定 */
const MAIL_AUTO_REPLY_TICK_MS =
  Number.parseInt(process.env.MAIL_AUTO_REPLY_TICK_MS ?? "60000", 10) || 60_000;
/** 邮件群发任务推进间隔；默认 15 秒，用来贴近任务里设置的逐封间隔 */
const MAIL_CAMPAIGN_TICK_MS =
  Number.parseInt(process.env.MAIL_CAMPAIGN_TICK_MS ?? "15000", 10) || 15_000;
/** 写邮件定时发信推进间隔；默认 30 秒，到点后由后台复用发信核心发送 */
const MAIL_OUTBOX_TICK_MS =
  Number.parseInt(process.env.MAIL_OUTBOX_TICK_MS ?? "30000", 10) || 30_000;
const AUDIT_PARTITION_INTERVAL_MS =
  Number.parseInt(process.env.AUDIT_PARTITION_INTERVAL_MS ?? "86400000", 10) || 86_400_000;
/** 重点池候选超时回落：默认 10 分钟扫一次，按部门 key_pending_ttl_days 判定 */
const KEY_EXPIRE_INTERVAL_MS =
  Number.parseInt(process.env.KEY_EXPIRE_INTERVAL_MS ?? "600000", 10) || 600_000;
const TRADE_OVERDUE_INTERVAL_MS =
  Number.parseInt(process.env.TRADE_OVERDUE_INTERVAL_MS ?? "21600000", 10) || 21_600_000;

let stopping = false;

function log(message, fields = {}) {
  const suffix = Object.keys(fields).length > 0 ? ` ${JSON.stringify(fields)}` : "";
  console.log(`[ops-runner] ${new Date().toISOString()} ${message}${suffix}`);
}

function tail(text, lines = 20) {
  return String(text ?? "")
    .trim()
    .split(/\r?\n/)
    .slice(-lines)
    .join("\n");
}

function runScript(script, args) {
  const startedAt = Date.now();
  const result = spawnSync(
    process.execPath,
    ["--env-file=.env", path.join(ROOT, "scripts", script), ...args],
    {
      cwd: ROOT,
      env: process.env,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    durationMs: Date.now() - startedAt,
  };
}

async function execute(task) {
  const cold = task.params?.cold === true;
  log("开始执行", { id: task.id, kind: task.kind, cold });

  if (task.kind === "backup") {
    const args = cold ? ["--cold"] : [];
    const result = runScript("backup.mjs", args);
    if (result.status !== 0) {
      throw new Error(`备份失败（exit ${result.status}）：${tail(result.stderr || result.stdout)}`);
    }
    const dir = latestBackupDir();
    if (!dir) {
      throw new Error("备份命令成功，但未找到 manifest.json 产物");
    }
    log("备份完成", { dir: path.relative(ROOT, dir), duration_ms: result.durationMs });
    return {
      backup_dir: path.relative(ROOT, dir).replace(/\\/g, "/"),
      duration_ms: result.durationMs,
    };
  }

  if (task.kind === "restore_verify") {
    const dir = latestBackupDir();
    if (!dir) {
      throw new Error("没有可用的备份产物，请先执行备份任务");
    }
    const from = path.relative(ROOT, dir);
    const result = runScript("restore.mjs", ["--from", from, "--verify"]);
    if (result.status !== 0) {
      throw new Error(`恢复演练失败（exit ${result.status}）：${tail(result.stderr || result.stdout)}`);
    }
    log("恢复演练完成", { from, duration_ms: result.durationMs });
    return { from: from.replace(/\\/g, "/"), duration_ms: result.durationMs };
  }

  throw new Error(`不支持的任务类型：${task.kind}`);
}

async function claimTask(client) {
  const { rows } = await client.query(
    `update ops_tasks
        set status = 'running', started_at = now(), error = null
      where id = (
        select id from ops_tasks
         where status = 'queued'
         order by requested_at
         limit 1
         for update skip locked
      )
     returning id, kind, params`,
  );
  return rows[0] ?? null;
}

async function finishTask(client, id, status, result, error) {
  await client.query(
    `update ops_tasks
        set status = $1, result = $2::jsonb, error = $3, finished_at = now()
      where id = $4`,
    [status, JSON.stringify(result ?? {}), error, id],
  );
}

/** 连接器心跳：连续失败 ≥3 次标记熔断，状态迁移写审计、推 webhook 并发邮件 */
async function runHealthSweep(client) {
  const startedAt = Date.now();
  try {
    const results = await checkConnectorsAsOwner(client, {
      onAlert: async (alert) => {
        await sendHealthWebhook(alert);
        await notifyHealthAlert(alert);
      },
    });
    const down = results.filter((item) => item.status === "down").length;
    const degraded = results.filter((item) => item.status === "degraded").length;
    log("连接器体检完成", {
      total: results.length,
      healthy: results.length - down - degraded,
      degraded,
      down,
      duration_ms: Date.now() - startedAt,
    });

    // 状态迁移投递到内部事件总线，供产线订阅
    for (const result of results) {
      if (!result.transition) {
        continue;
      }
      await publishPipelineEventSafe(client, {
        tenantId: result.tenantId,
        eventType: "mcp.connector_changed",
        payload: {
          connector_id: result.serverId,
          name: result.name,
          status: result.status,
          transition: result.transition,
          error: result.error,
        },
      });
    }
  } catch (error) {
    log("连接器体检失败", { error: error instanceof Error ? error.message : String(error) });
  }
}

/** 产线推进：派发内部事件、触发定时产线，并推动已完成运行进入下一步 */
async function runPipelineTick(client) {
  const startedAt = Date.now();
  const hooks = { resolveContext: (userId) => resolveUserContext(userId) };
  try {
    const events = await dispatchPipelineEvents(client, hooks);
    for (const event of events) {
      if (event.status !== "processed" || event.errors.length > 0) {
        log("事件派发异常", {
          event: event.eventType,
          triggered: event.triggered,
          status: event.status,
          error: event.errors.join("; ").slice(0, 300),
        });
      }
    }

    const scheduled = await sweepScheduledPipelines(client, hooks);
    const advanced = await advancePipelineRuns(client, hooks);
    const automations = await sweepAutomationTasks(client, hooks);

    for (const item of automations) {
      if (item.error) {
        log("定时任务派发失败", { task: item.name, error: item.error });
        await notifyAutomationFailure({ taskName: item.name, error: item.error });
      }
    }

    for (const item of scheduled) {
      if (item.error) {
        log("定时产线触发失败", { pipeline: item.pipelineName, error: item.error });
        await notifyPipelineFailure({
          pipelineName: item.pipelineName,
          step: null,
          error: item.error,
          runId: item.runId,
        });
      }
    }
    for (const item of advanced) {
      if (item.action === "failed") {
        log("产线推进失败", {
          pipeline: item.pipelineName,
          step: item.failedStep,
          error: item.error,
        });
        await notifyPipelineFailure({
          pipelineName: item.pipelineName,
          step: item.failedStep,
          error: item.error,
          runId: item.runId,
        });
      }
    }

    const moved = advanced.filter((item) => item.action !== "waiting").length;
    const automationRuns = automations.filter((item) => item.workItemId).length;
    if (scheduled.length > 0 || moved > 0 || events.length > 0 || automations.length > 0) {
      log("产线推进完成", {
        events: events.length,
        scheduled: scheduled.length,
        advanced: moved,
        waiting: advanced.length - moved,
        automations: automationRuns,
        duration_ms: Date.now() - startedAt,
      });
    }
  } catch (error) {
    log("产线推进失败", { error: error instanceof Error ? error.message : String(error) });
  }
}

/** 邮件定时收信：owner 连接挑账号，落库仍走 jxf_app + 邮箱所有者上下文 */
async function runMailSync(client) {
  const startedAt = Date.now();
  try {
    const summary = await syncMailAccountsBackground(client);
    if (summary.considered > 0) {
      log("邮件收信完成", {
        considered: summary.considered,
        synced: summary.synced,
        skipped: summary.skipped,
        failed: summary.failed,
        busy: summary.busy,
        inbox_inserted: summary.inboxInserted,
        sent_inserted: summary.sentInserted,
        duration_ms: Date.now() - startedAt,
      });
    }
  } catch (error) {
    log("邮件收信失败", { error: error instanceof Error ? error.message : String(error) });
  }
}

/** 存量补归档：客户建档晚于邮件到达时，把已入库未关联的邮件补写进联系记录 */
async function runMailArchiveBackfill(client) {
  const startedAt = Date.now();
  try {
    const summary = await backfillMailArchives(client);
    if (summary.archived > 0) {
      log("邮件补归档完成", {
        accounts: summary.accounts,
        archived: summary.archived,
        duration_ms: Date.now() - startedAt,
      });
    }
  } catch (error) {
    log("邮件补归档失败", { error: error instanceof Error ? error.message : String(error) });
  }
}

/** 历史补拉：按域名 + 时间区间推进一个任务，低优先级、独立于实时收信 */
async function runMailBackfill(client) {
  const startedAt = Date.now();
  try {
    const summary = await runMailBackfillTick(client);
    if (summary.picked > 0) {
      log("历史补拉推进", {
        completed: summary.completed,
        failed: summary.failed,
        inserted: summary.inserted,
        skipped: summary.skipped,
        duration_ms: Date.now() - startedAt,
      });
    }
  } catch (error) {
    log("历史补拉失败", { error: error instanceof Error ? error.message : String(error) });
  }
}

/** 未回复提醒：24 小时未回复的客户邮件，按邮件去重后推送一次 */
async function runMailReminder(client) {
  const startedAt = Date.now();
  try {
    const summary = await remindUnrepliedMail(client);
    if (summary.reminded > 0) {
      log("未回复提醒发送", {
        detected: summary.detected,
        reminded: summary.reminded,
        duration_ms: Date.now() - startedAt,
      });
    }
  } catch (error) {
    log("未回复提醒失败", { error: error instanceof Error ? error.message : String(error) });
  }
}

/** CRM 提醒：生成/收口/升级后，把未外发提醒交给通知渠道（夜间自动顺延） */
async function runCrmReminders(client) {
  const startedAt = Date.now();
  try {
    const summary = await generateCrmReminders(client);
    const delivery = await deliverPendingCrmReminders(client);
    const created =
      summary.mailNoReply +
      summary.receivableDue +
      summary.nextFollowDue +
      summary.noFollowup +
      summary.silent +
      summary.quoteNoResponse +
      summary.protectionExpiring +
      summary.sampleNoFeedback +
      summary.campaignBounceRate +
      summary.keyPendingTimeout;
    if (created + summary.escalated + summary.resolved + delivery.delivered > 0) {
      log("CRM 提醒生成", {
        created,
        escalated: summary.escalated,
        resolved: summary.resolved,
        delivered: delivery.delivered,
        urged: delivery.urged,
        delivery_groups: delivery.groups,
        delivery_failed: delivery.failed,
        quiet_hours: delivery.quietHours,
        duration_ms: Date.now() - startedAt,
      });
    }
  } catch (error) {
    log("CRM 提醒生成失败", { error: error instanceof Error ? error.message : String(error) });
  }
}

/** 自动回复：按邮箱配置在生效时间段内回复首次来信，内部已做去重与防循环 */
async function runMailAutoReply(client) {
  const startedAt = Date.now();
  try {
    const summary = await runMailAutoReplyTick(client);
    if (summary.replied > 0 || summary.failed > 0) {
      log("自动回复完成", {
        considered: summary.considered,
        replied: summary.replied,
        skipped: summary.skipped,
        failed: summary.failed,
        duration_ms: Date.now() - startedAt,
      });
    }
  } catch (error) {
    log("自动回复失败", { error: error instanceof Error ? error.message : String(error) });
  }
}

/** 邮件群发：按任务的间隔与定时时间推进待发收件人，内部用条件更新防重 */
async function runMailCampaign(client) {
  const startedAt = Date.now();
  try {
    const summary = await runMailCampaignTick(client);
    if (summary.campaigns > 0) {
      log("邮件群发推进", {
        campaigns: summary.campaigns,
        sent: summary.sent,
        failed: summary.failed,
        skipped: summary.skipped,
        duration_ms: Date.now() - startedAt,
      });
    }
  } catch (error) {
    log("邮件群发失败", { error: error instanceof Error ? error.message : String(error) });
  }
}

/** 写邮件定时发信：到点的 outbox 邮件复用发信核心发送，失败延迟重试 */
async function runMailOutbox(client) {
  const startedAt = Date.now();
  try {
    const summary = await runMailOutboxTick(client);
    if (summary.picked > 0) {
      log("定时发信推进", {
        picked: summary.picked,
        sent: summary.sent,
        failed: summary.failed,
        deferred: summary.deferred,
        duration_ms: Date.now() - startedAt,
      });
    }
  } catch (error) {
    log("定时发信失败", { error: error instanceof Error ? error.message : String(error) });
  }
}

async function ensureAuditPartitions(client) {
  try {
    const result = await client.query("select app.ensure_audit_partitions(4) as created");
    const created = Number(result.rows[0]?.created ?? 0);
    if (created > 0) {
      log("已预建审计分区", { created });
    }
  } catch (error) {
    // 分区预建失败不阻断 runner 的其他职责；迁移未完成时函数尚不存在
    log("审计分区预建失败", { error: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * 重点池候选超时回落：按部门 key_pending_ttl_days 把未确认的 key_pending
 * 降级回 public，流水与审计由数据库函数自己写。
 */
async function expireKeyPending(client) {
  try {
    const result = await client.query("select app.crm_pool_expire_key_pending() as expired");
    const expired = Number(result.rows[0]?.expired ?? 0);
    if (expired > 0) {
      log("重点池候选超时回落", { expired });
    }
  } catch (error) {
    // 迁移未完成时函数尚不存在，不阻断其他职责
    log("重点池候选回落失败", { error: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * 应收与收款计划逾期扫描：按到期日翻转 overdue，收齐的回到 paid。
 * 只动有到期日的行，避免没有账期的应收被误标。
 */
async function sweepTradeOverdue(client) {
  try {
    const receivable = await client.query(
      `update receivables
          set status = case
                         when received_amount >= amount and amount > 0 then 'paid'
                         when due_date < current_date then 'overdue'
                         when received_amount > 0 then 'partial'
                         else 'open'
                       end,
              updated_at = now()
        where due_date is not null
          and status in ('open', 'partial', 'overdue')
          and status is distinct from case
                when received_amount >= amount and amount > 0 then 'paid'
                when due_date < current_date then 'overdue'
                when received_amount > 0 then 'partial'
                else 'open'
              end`,
    );
    const plan = await client.query(
      `update contract_payment_plans
          set status = 'overdue'
        where due_date is not null
          and due_date < current_date
          and status in ('planned', 'invoiced')`,
    );
    const changed = Number(receivable.rowCount ?? 0) + Number(plan.rowCount ?? 0);
    if (changed > 0) {
      log("交易逾期状态已更新", {
        receivables: receivable.rowCount ?? 0,
        payment_plans: plan.rowCount ?? 0,
      });
    }
  } catch (error) {
    // 迁移未完成时表可能还不存在，不阻断其他职责
    log("交易逾期扫描失败", { error: error instanceof Error ? error.message : String(error) });
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!DB || !process.env.JXF_OWNER_USER || !process.env.JXF_OWNER_PASSWORD) {
    throw new Error("缺少数据库 owner 环境变量，请用 npm run ops:runner 执行");
  }

  const client = new Client({ connectionString: OWNER_URL, application_name: "jxf-ops-runner" });
  await client.connect();

  await ensureAuditPartitions(client);

  // 上一个 runner 异常退出时，running 任务不会自己结束，启动时统一收口
  // mail-worker 容器不领运维任务，也不应把宿主机正在跑的任务误判为失败
  if (args["no-ops-tasks"] !== true) {
    const swept = await client.query(
      `update ops_tasks
          set status = 'failed', error = 'runner 重启前中断，请重新发起', finished_at = now()
        where status = 'running'`,
    );
    if (swept.rowCount > 0) {
      log("已收口中断任务", { count: swept.rowCount });
    }
  }

  // 历史补拉任务同样收口：进程重启后把 running 放回队列
  const recovered = await recoverStaleMailBackfillTasks(client).catch(() => 0);
  if (recovered > 0) {
    log("已收口中断补拉任务", { count: recovered });
  }

  // 只推进一轮产线（可交给 cron / systemd timer）
  if (args["pipelines-once"] === true) {
    await runPipelineTick(client);
    await client.end().catch(() => undefined);
    log("已退出");
    return;
  }

  // 只做一次连接器体检（可交给 cron / systemd timer）
  if (args["health-once"] === true) {
    await runHealthSweep(client);
    await client.end().catch(() => undefined);
    log("已退出");
    return;
  }

  // 只做一轮邮件收信（可交给 cron / systemd timer）
  if (args["mail-sync-once"] === true) {
    await runMailSync(client);
    await client.end().catch(() => undefined);
    log("已退出");
    return;
  }

  // 只推进一轮历史补拉（可交给 cron / systemd timer）
  if (args["mail-backfill-once"] === true) {
    await runMailBackfill(client);
    await client.end().catch(() => undefined);
    log("已退出");
    return;
  }

  // 只扫一轮未回复提醒（可交给 cron / systemd timer）
  if (args["mail-reminder-once"] === true) {
    await runMailReminder(client);
    await client.end().catch(() => undefined);
    log("已退出");
    return;
  }

  // 只扫一轮 CRM 提醒（可交给 cron / systemd timer）
  if (args["crm-reminder-once"] === true) {
    await runCrmReminders(client);
    await client.end().catch(() => undefined);
    log("已退出");
    return;
  }

  // 只跑一轮自动回复（可交给 cron / systemd timer）
  if (args["mail-auto-reply-once"] === true) {
    await runMailAutoReply(client);
    await client.end().catch(() => undefined);
    log("已退出");
    return;
  }

  // 只推进一轮群发任务（可交给 cron / systemd timer）
  if (args["mail-campaign-once"] === true) {
    await runMailCampaign(client);
    await client.end().catch(() => undefined);
    log("已退出");
    return;
  }

  // 只推进一轮定时发信（可交给 cron / systemd timer）
  if (args["mail-outbox-once"] === true) {
    await runMailOutbox(client);
    await client.end().catch(() => undefined);
    log("已退出");
    return;
  }

  process.on("SIGINT", () => {
    stopping = true;
  });
  process.on("SIGTERM", () => {
    stopping = true;
  });

  // P2：IDLE 实时收信默认关闭，MAIL_IDLE_ENABLED=1 时与定时收信共用同一条 owner 连接
  // --no-mail 时整体关闭，避免与容器内的 mail-worker 重复连同一个邮箱
  const mailDisabled = args["no-mail"] === true;
  let mailIdle = null;
  if (!mailDisabled && process.env.MAIL_IDLE_ENABLED === "1") {
    mailIdle = createMailIdleManager(client);
    await mailIdle.start();
  }

  const opsTasksEnabled = args["no-ops-tasks"] !== true;
  const healthEnabled = args["no-health"] !== true;
  const pipelineEnabled = args["no-pipelines"] !== true;
  const mailSyncEnabled = !mailDisabled && args["no-mail-sync"] !== true;
  const mailBackfillEnabled = !mailDisabled && args["no-mail-backfill"] !== true;
  const mailReminderEnabled = !mailDisabled && args["no-mail-reminder"] !== true;
  const crmReminderEnabled = !mailDisabled && args["no-crm-reminder"] !== true;
  const mailAutoReplyEnabled = !mailDisabled && args["no-mail-auto-reply"] !== true;
  const mailCampaignEnabled = !mailDisabled && args["no-mail-campaign"] !== true;
  const mailOutboxEnabled = !mailDisabled && args["no-mail-outbox"] !== true;
  let lastHealthAt = args.once === true ? Date.now() : 0;
  let lastPipelineAt = args.once === true ? Date.now() : 0;
  let lastMailSyncAt = args.once === true ? Date.now() : 0;
  // 启动即扫一次存量补归档，之后按 MAIL_ARCHIVE_TICK_MS 周期执行
  let lastMailArchiveAt = 0;
  let lastMailBackfillAt = args.once === true ? Date.now() : 0;
  let lastMailReminderAt = args.once === true ? Date.now() : 0;
  // CRM 提醒首次进入循环立即扫一次
  let lastCrmReminderAt = 0;
  let lastMailAutoReplyAt = args.once === true ? Date.now() : 0;
  let lastMailCampaignAt = args.once === true ? Date.now() : 0;
  let lastMailOutboxAt = args.once === true ? Date.now() : 0;
  let lastAuditPartitionAt = Date.now();
  // 首次进入循环立即扫一次，之后按 KEY_EXPIRE_INTERVAL_MS 周期执行
  let lastKeyExpireAt = 0;
  // 逾期状态同样在启动后立即校正一次
  let lastTradeOverdueAt = 0;

  log("已启动", {
    once: args.once === true,
    poll_ms: POLL_MS,
    ops_tasks_enabled: opsTasksEnabled,
    health_enabled: healthEnabled,
    health_interval_ms: HEALTH_INTERVAL_MS,
    pipelines_enabled: pipelineEnabled,
    pipeline_tick_ms: PIPELINE_TICK_MS,
    mail_sync_enabled: mailSyncEnabled,
    mail_sync_tick_ms: MAIL_SYNC_TICK_MS,
    mail_idle_enabled: process.env.MAIL_IDLE_ENABLED === "1",
    mail_backfill_enabled: mailBackfillEnabled,
    mail_backfill_tick_ms: MAIL_BACKFILL_TICK_MS,
    mail_reminder_enabled: mailReminderEnabled,
    mail_reminder_tick_ms: MAIL_REMINDER_TICK_MS,
    crm_reminder_enabled: crmReminderEnabled,
    crm_reminder_tick_ms: CRM_REMINDER_TICK_MS,
    mail_auto_reply_enabled: mailAutoReplyEnabled,
    mail_auto_reply_tick_ms: MAIL_AUTO_REPLY_TICK_MS,
    mail_campaign_enabled: mailCampaignEnabled,
    mail_campaign_tick_ms: MAIL_CAMPAIGN_TICK_MS,
    mail_outbox_enabled: mailOutboxEnabled,
    mail_outbox_tick_ms: MAIL_OUTBOX_TICK_MS,
    audit_partition_interval_ms: AUDIT_PARTITION_INTERVAL_MS,
    key_expire_interval_ms: KEY_EXPIRE_INTERVAL_MS,
    trade_overdue_interval_ms: TRADE_OVERDUE_INTERVAL_MS,
  });

  try {
    while (!stopping) {
      if (Date.now() - lastKeyExpireAt >= KEY_EXPIRE_INTERVAL_MS) {
        lastKeyExpireAt = Date.now();
        await expireKeyPending(client);
      }

      if (Date.now() - lastTradeOverdueAt >= TRADE_OVERDUE_INTERVAL_MS) {
        lastTradeOverdueAt = Date.now();
        await sweepTradeOverdue(client);
      }

      if (Date.now() - lastAuditPartitionAt >= AUDIT_PARTITION_INTERVAL_MS) {
        lastAuditPartitionAt = Date.now();
        await ensureAuditPartitions(client);
      }

      if (healthEnabled && Date.now() - lastHealthAt >= HEALTH_INTERVAL_MS) {
        lastHealthAt = Date.now();
        await runHealthSweep(client);
      }

      if (pipelineEnabled && Date.now() - lastPipelineAt >= PIPELINE_TICK_MS) {
        lastPipelineAt = Date.now();
        await runPipelineTick(client);
      }

      if (mailSyncEnabled && Date.now() - lastMailSyncAt >= MAIL_SYNC_TICK_MS) {
        lastMailSyncAt = Date.now();
        await runMailSync(client);
      }

      if (mailSyncEnabled && Date.now() - lastMailArchiveAt >= MAIL_ARCHIVE_TICK_MS) {
        lastMailArchiveAt = Date.now();
        await runMailArchiveBackfill(client);
      }

      if (mailBackfillEnabled && Date.now() - lastMailBackfillAt >= MAIL_BACKFILL_TICK_MS) {
        lastMailBackfillAt = Date.now();
        await runMailBackfill(client);
      }

      if (mailReminderEnabled && Date.now() - lastMailReminderAt >= MAIL_REMINDER_TICK_MS) {
        lastMailReminderAt = Date.now();
        await runMailReminder(client);
      }

      if (crmReminderEnabled && Date.now() - lastCrmReminderAt >= CRM_REMINDER_TICK_MS) {
        lastCrmReminderAt = Date.now();
        await runCrmReminders(client);
      }

      if (mailAutoReplyEnabled && Date.now() - lastMailAutoReplyAt >= MAIL_AUTO_REPLY_TICK_MS) {
        lastMailAutoReplyAt = Date.now();
        await runMailAutoReply(client);
      }

      if (mailCampaignEnabled && Date.now() - lastMailCampaignAt >= MAIL_CAMPAIGN_TICK_MS) {
        lastMailCampaignAt = Date.now();
        await runMailCampaign(client);
      }

      if (mailOutboxEnabled && Date.now() - lastMailOutboxAt >= MAIL_OUTBOX_TICK_MS) {
        lastMailOutboxAt = Date.now();
        await runMailOutbox(client);
      }

      let task = null;
      if (opsTasksEnabled) {
        try {
          task = await claimTask(client);
        } catch (error) {
          log("领取任务失败", { error: error instanceof Error ? error.message : String(error) });
        }
      }

      if (!task) {
        if (args.once === true) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        continue;
      }

      try {
        const result = await execute(task);
        await finishTask(client, task.id, "done", result, null);
        log("任务完成", { id: task.id, kind: task.kind });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await finishTask(client, task.id, "failed", null, message.slice(0, 2000));
        log("任务失败", { id: task.id, kind: task.kind, error: message.slice(0, 300) });
        await notifyOpsTaskFailure({ id: task.id, kind: task.kind, error: message.slice(0, 2000) });
      }

      if (args.once === true) {
        break;
      }
    }
  } finally {
    if (mailIdle) {
      await mailIdle.stop().catch((error) => {
        log("邮件 IDLE 停止失败", { error: error instanceof Error ? error.message : String(error) });
      });
    }
    await client.end().catch(() => {});
    log("已退出");
  }
}

main().catch((error) => {
  console.error(`[ops-runner] 失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
