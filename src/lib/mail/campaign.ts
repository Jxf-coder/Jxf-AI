/**
 * 邮件群发后台任务（runner 使用）。
 *
 * - 任务落 mail_campaigns，收件人落 mail_campaign_recipients，附件按批次落 mail_campaign_attachments；
 * - runner 用 owner 连接挑选到期任务，再用创建人用户上下文走 sendMailCore（权限、抑制、留档与归档全部复用）；
 * - 一轮只推进少量收件人：interval_seconds > 0 时每轮 1 封，否则每轮最多 3 封；
 * - 抢占全部使用条件更新，天然防重；崩溃后 sending 超过 10 分钟会被 sweep 回 pending。
 */

import type { Client } from "pg";

import {
  listActiveMemberships,
  resolveUserContextForMembership,
  withUserContext,
  type UserContext,
} from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";
import { readMailAttachment } from "@/lib/mail/attachments";
import { loadMailSecret, loadSendAccount, sendMailCore } from "@/lib/mail/send";
import { mailDateText, replaceMailVariables } from "@/lib/mail/variables";

const MAX_CAMPAIGNS_PER_TICK = 5;
const MAX_SENDS_PER_UNTHROTTLED_TICK = 3;
const STALE_SENDING_MINUTES = 10;

export interface CampaignTickSummary {
  campaigns: number;
  sent: number;
  failed: number;
  skipped: number;
}

interface CampaignRow {
  id: string;
  tenant_id: string;
  created_by: string;
  department_id: string | null;
  account_ids: string[];
  subject: string;
  body_text: string;
  body_html: string | null;
  reply_to: string | null;
  signature_id: string | null;
  dsn_requested: boolean;
  mdn_requested: boolean;
  interval_seconds: number;
}

interface RecipientRow {
  id: string;
  email: string;
}

interface CampaignAttachmentRow {
  filename: string;
  storage_key: string;
  mime: string;
  size_bytes: number;
  sha256: string;
}

/** 崩溃恢复：长时间停在 sending 的收件人回到 pending，attempts 保留供排查 */
export async function recoverStaleCampaignRecipients(owner: Client): Promise<number> {
  const result = await owner.query(
    `update mail_campaign_recipients
        set status = 'pending', claimed_at = null
      where status = 'sending'
        and claimed_at is not null
        and claimed_at < now() - make_interval(mins => $1)`,
    [STALE_SENDING_MINUTES],
  );
  return result.rowCount ?? 0;
}

async function selectDueCampaigns(owner: Client): Promise<CampaignRow[]> {
  const { rows } = await owner.query<CampaignRow>(
    `select id, tenant_id, created_by, department_id, account_ids, subject, body_text, body_html,
            reply_to, signature_id, dsn_requested, mdn_requested, interval_seconds
       from mail_campaigns
      where status in ('pending', 'running')
        and (scheduled_at is null or scheduled_at <= now())
        and (next_send_at is null or next_send_at <= now())
      order by created_at
      limit $1`,
    [MAX_CAMPAIGNS_PER_TICK],
  );
  return rows;
}

/** 条件更新抢占任务：同一条任务在同一时刻只允许一个 runner 推进 */
async function claimCampaign(owner: Client, campaignId: string): Promise<boolean> {
  const result = await owner.query(
    `update mail_campaigns
        set status = 'running',
            started_at = coalesce(started_at, now()),
            last_run_at = now(),
            next_send_at = now() + make_interval(secs => greatest(interval_seconds, 1)),
            updated_at = now()
      where id = $1
        and status in ('pending', 'running')
        and (scheduled_at is null or scheduled_at <= now())
        and (next_send_at is null or next_send_at <= now())`,
    [campaignId],
  );
  return (result.rowCount ?? 0) > 0;
}

async function claimRecipient(owner: Client, campaignId: string): Promise<RecipientRow | null> {
  const { rows } = await owner.query<RecipientRow>(
    `update mail_campaign_recipients r
        set status = 'sending', claimed_at = now(), attempts = attempts + 1
      where r.id = (
        select id
          from mail_campaign_recipients
         where campaign_id = $1 and status = 'pending'
         order by created_at
         limit 1
         for update skip locked
      )
      returning r.id, r.email`,
    [campaignId],
  );
  return rows[0] ?? null;
}

async function resolveCreatorContext(
  campaign: CampaignRow,
): Promise<UserContext | null> {
  const memberships = await listActiveMemberships(campaign.created_by);
  const membership =
    memberships.find((item) => item.departmentId === campaign.department_id) ??
    memberships.find((item) => item.level === "L1") ??
    memberships[0];
  if (!membership) {
    return null;
  }
  const context = await resolveUserContextForMembership(campaign.created_by, membership.id);
  return context.accessLevel ? context : null;
}

async function loadCampaignAttachments(
  owner: Client,
  campaignId: string,
): Promise<CampaignAttachmentRow[]> {
  const { rows } = await owner.query<CampaignAttachmentRow>(
    `select filename, storage_key, mime, size_bytes, sha256
       from mail_campaign_attachments
      where campaign_id = $1
      order by created_at`,
    [campaignId],
  );
  return rows;
}

async function markRecipient(
  owner: Client,
  campaignId: string,
  recipientId: string,
  status: "sent" | "failed" | "skipped",
  fields: { accountId: string; messageId?: string; reason?: string },
): Promise<void> {
  await owner.query(
    `update mail_campaign_recipients
        set status = $3,
            account_id = $4,
            message_id = $5,
            reason = $6,
            sent_at = case when $3 = 'sent' then now() else sent_at end,
            claimed_at = null
      where id = $1 and campaign_id = $2`,
    [
      recipientId,
      campaignId,
      status,
      fields.accountId || null,
      fields.messageId || null,
      fields.reason?.slice(0, 500) ?? null,
    ],
  );
}

async function bumpCampaignCounter(
  owner: Client,
  campaignId: string,
  field: "sent_count" | "failed_count" | "skipped_count",
  error: string | null,
): Promise<void> {
  await owner.query(
    `update mail_campaigns
        set ${field} = ${field} + 1,
            last_error = coalesce($2, last_error),
            updated_at = now()
      where id = $1`,
    [campaignId, error],
  );
}

/** 一轮结束后收尾：没有待发收件人就标记完成 */
async function settleCampaign(owner: Client, campaignId: string): Promise<void> {
  const { rows } = await owner.query<{ pending: number }>(
    `select count(*)::int as pending
       from mail_campaign_recipients
      where campaign_id = $1 and status in ('pending', 'sending')`,
    [campaignId],
  );
  if ((rows[0]?.pending ?? 0) > 0) {
    return;
  }
  await owner.query(
    `update mail_campaigns
        set status = 'done', finished_at = now(), next_send_at = null, updated_at = now()
      where id = $1 and status in ('pending', 'running')`,
    [campaignId],
  );
}

async function processCampaign(owner: Client, campaign: CampaignRow): Promise<{
  sent: number;
  failed: number;
  skipped: number;
}> {
  const result = { sent: 0, failed: 0, skipped: 0 };
  if (!(await claimCampaign(owner, campaign.id))) {
    return result;
  }

  const context = await resolveCreatorContext(campaign);
  if (!context) {
    await owner.query(
      `update mail_campaigns
          set status = 'paused', last_error = '任务创建人已失去有效任用，群发已暂停', updated_at = now()
        where id = $1`,
      [campaign.id],
    );
    return result;
  }

  const attachments = await loadCampaignAttachments(owner, campaign.id);
  const slots =
    campaign.interval_seconds > 0 ? 1 : MAX_SENDS_PER_UNTHROTTLED_TICK;

  for (let index = 0; index < slots; index += 1) {
    // 用户可能刚刚暂停/取消，每封前都重新确认状态
    const state = await owner.query<{ status: string }>(
      "select status from mail_campaigns where id = $1",
      [campaign.id],
    );
    const status = state.rows[0]?.status;
    if (status !== "running" && status !== "pending") {
      break;
    }

    const recipient = await claimRecipient(owner, campaign.id);
    if (!recipient) {
      break;
    }

    let accountId = "";
    try {
      // 事务只做账号校验、凭据与签名读取；SMTP 与附件字节读取都在事务外
      const prepared = await withUserContext(context, async (client) => {
        // 轮流选择发件账号：按已处理数量取模，账号失效则顺延
        const start = result.sent + result.failed + result.skipped;
        let account: Awaited<ReturnType<typeof loadSendAccount>> | null = null;
        let lastError: unknown = null;
        for (let offset = 0; offset < campaign.account_ids.length; offset += 1) {
          const candidate = campaign.account_ids[(start + offset) % campaign.account_ids.length];
          try {
            account = await loadSendAccount(client, context, candidate);
            accountId = candidate;
            break;
          } catch (error) {
            lastError = error;
          }
        }
        if (!account) {
          throw lastError instanceof Error ? lastError : new Error("没有可用的发件邮箱");
        }

        const secret = await loadMailSecret(client, account.id);
        const signature = campaign.signature_id
          ? await client.query<{
              image_storage_key: string | null;
              image_mime: string | null;
              image_name: string | null;
              image_url: string | null;
            }>(
              `select image_storage_key, image_mime, image_name, image_url
                 from mail_signatures
                where id = $1 and tenant_id = $2 and user_id = $3`,
              [campaign.signature_id, context.tenantId, campaign.created_by],
            )
          : { rows: [] };

        // 「收件人名字 / 客户名字」逐封按邮箱回查，同一事务连接上顺序 await
        const contact = await client.query<{ contact_name: string | null; account_name: string | null }>(
          `select c.name as contact_name, a.name as account_name
             from crm_contacts c
             left join crm_accounts a on a.id = c.account_id and a.archived_at is null
            where c.tenant_id = $1
              and c.email is not null
              and lower(c.email) = lower($2)
            order by c.created_at desc
            limit 1`,
          [context.tenantId, recipient.email],
        );
        let customerName = contact.rows[0]?.account_name?.trim() ?? "";
        if (!customerName) {
          const accountRow = await client.query<{ name: string | null }>(
            `select name from crm_accounts
              where tenant_id = $1 and archived_at is null
                and email is not null and lower(email) = lower($2)
              limit 1`,
            [context.tenantId, recipient.email],
          );
          customerName = accountRow.rows[0]?.name?.trim() ?? "";
        }
        const recipientName =
          contact.rows[0]?.contact_name?.trim() || recipient.email.split("@")[0] || recipient.email;

        return {
          account,
          secret,
          signature: signature.rows[0] ?? null,
          recipientName,
          customerName,
        };
      });

      const preparedAttachments = [];
      for (const item of attachments) {
        // 批次附件只落盘一次，这里读取字节用于 SMTP，元数据继续复用 storage_key
        const object = await readMailAttachment(item.storage_key);
        preparedAttachments.push({
          filename: item.filename,
          mime: item.mime,
          sha256: item.sha256,
          storageKey: item.storage_key,
          sizeBytes: item.size_bytes,
          bytes: object.body,
        });
      }

      const variableContext = {
        email: recipient.email,
        subject: campaign.subject,
        dateText: mailDateText(),
        recipientName: prepared.recipientName,
        customerName: prepared.customerName || "客户",
      };
      const sent = await sendMailCore({
        context,
        account: prepared.account,
        secret: prepared.secret,
        to: [recipient.email],
        cc: [],
        bcc: [],
        subject: campaign.subject,
        body: replaceMailVariables(campaign.body_text, variableContext),
        bodyHtml: campaign.body_html
          ? replaceMailVariables(campaign.body_html, variableContext, { html: true })
          : "",
        replyTo: campaign.reply_to ?? "",
        signature: prepared.signature,
        signatureId: campaign.signature_id ?? "",
        attachments: preparedAttachments,
        dsnRequested: campaign.dsn_requested,
        mdnRequested: campaign.mdn_requested,
        threadKey: null,
        draft: null,
        crmAccountId: "",
        crmContactId: "",
      });

      await markRecipient(owner, campaign.id, recipient.id, "sent", {
        accountId,
        messageId: sent.persisted ? sent.persistedId : "",
      });
      await bumpCampaignCounter(owner, campaign.id, "sent_count", null);
      result.sent += 1;
    } catch (error) {
      const reason = errorMessage(error) || "发送失败";
      const skipped = /抑制|无权|凭据|停用/.test(reason);
      await markRecipient(owner, campaign.id, recipient.id, skipped ? "skipped" : "failed", {
        accountId,
        reason,
      });
      await bumpCampaignCounter(
        owner,
        campaign.id,
        skipped ? "skipped_count" : "failed_count",
        skipped ? null : reason,
      );
      if (skipped) {
        result.skipped += 1;
      } else {
        result.failed += 1;
      }
      log("warn", "mail_campaign_send_failed", {
        campaign_id: campaign.id,
        recipient: recipient.email,
        error: reason,
      });
    }
  }

  await settleCampaign(owner, campaign.id);
  return result;
}

/** 后台轮询入口：由 ops-runner 周期调用 */
export async function runMailCampaignTick(owner: Client): Promise<CampaignTickSummary> {
  const summary: CampaignTickSummary = { campaigns: 0, sent: 0, failed: 0, skipped: 0 };

  const recovered = await recoverStaleCampaignRecipients(owner).catch((error) => {
    log("warn", "mail_campaign_recover_failed", { error: errorMessage(error) });
    return 0;
  });
  if (recovered > 0) {
    log("info", "mail_campaign_recovered", { recipients: recovered });
  }

  const campaigns = await selectDueCampaigns(owner);
  for (const campaign of campaigns) {
    try {
      const result = await processCampaign(owner, campaign);
      summary.campaigns += 1;
      summary.sent += result.sent;
      summary.failed += result.failed;
      summary.skipped += result.skipped;
    } catch (error) {
      log("warn", "mail_campaign_tick_failed", {
        campaign_id: campaign.id,
        error: errorMessage(error),
      });
    }
  }
  return summary;
}
