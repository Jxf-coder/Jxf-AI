"use server";

import { createHash, randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext, type UserContext } from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";
import { putMailAttachment } from "@/lib/mail/attachments";
import { normalizeSignatureImageUrl } from "@/lib/mail/signature";
import { sanitizeRichMailHtml } from "@/lib/mail/sanitize";
import { loadSendAccount } from "@/lib/mail/send";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission, resolveContextPermissions } from "@/lib/permissions/server";
import { deleteObject, uploadKey } from "@/lib/storage/local";

type ActionResult = { ok: true; message: string; campaignId?: string } | { ok: false; message: string };

const MAX_RECIPIENTS = 5000;
const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 40 * 1024 * 1024;
const MAX_BODY_LENGTH = 200_000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface PreparedAttachment {
  filename: string;
  mime: string;
  bytes: Uint8Array;
  sha256: string;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function refresh(): void {
  revalidatePath("/crm/mail/bulk");
  revalidatePath("/crm/mail/bulk/tasks");
}

/**
 * 群发任务的操作权限：创建人本人，或具备覆盖该任务部门的 mail:campaign。
 * RLS 已经限制可见/可写范围，这里补上显式守卫，避免「操作成功但实际 0 行」。
 */
async function assertCampaignAccess(
  client: PoolClient,
  context: UserContext,
  campaignId: string,
): Promise<{ departmentId: string | null }> {
  const { rows } = await client.query<{ created_by: string; department_id: string | null }>(
    `select created_by, department_id
       from mail_campaigns
      where id = $1 and tenant_id = $2`,
    [campaignId, context.tenantId],
  );
  const row = rows[0];
  if (!row) {
    throw new Error("任务不存在或无权操作");
  }
  if (row.created_by === context.userId) {
    return { departmentId: row.department_id };
  }
  await requireContextPermission(client, context, "mail:campaign", {
    kind: "mail_campaign",
    id: campaignId,
    departmentId: row.department_id,
    ownerUserId: row.created_by,
  });
  return { departmentId: row.department_id };
}

function parseRecipients(raw: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(/[\s,;，；、]+/)) {
    const email = part.trim().toLowerCase();
    if (!email) {
      continue;
    }
    if (email.length > 320 || !EMAIL_PATTERN.test(email)) {
      continue;
    }
    if (seen.has(email)) {
      continue;
    }
    seen.add(email);
    result.push(email);
  }
  return result;
}

async function readAttachments(formData: FormData): Promise<PreparedAttachment[]> {
  const values = formData.getAll("attachments");
  const files = values.filter((value): value is File => typeof File !== "undefined" && value instanceof File);
  if (files.length > MAX_ATTACHMENTS) {
    throw new Error(`附件最多 ${MAX_ATTACHMENTS} 个`);
  }
  const prepared: PreparedAttachment[] = [];
  let total = 0;
  for (const file of files) {
    if (file.size <= 0) {
      continue;
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      throw new Error(`附件「${file.name}」超过单文件 25MB 限制`);
    }
    total += file.size;
    if (total > MAX_TOTAL_ATTACHMENT_BYTES) {
      throw new Error("附件总大小超过 40MB 限制");
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    prepared.push({
      filename: file.name.replace(/[\\/]/g, "_").slice(0, 200) || "attachment",
      mime: file.type || "application/octet-stream",
      bytes,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  return prepared;
}

/** 群发页提交：落任务、收件人与批次附件，实际发送交给后台 runner */
export async function createMailCampaign(formData: FormData): Promise<ActionResult> {
  const createdKeys: string[] = [];
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountIds = formData
      .getAll("accountIds")
      .map((value) => text(value))
      .filter((value) => UUID_PATTERN.test(value));
    if (accountIds.length === 0) {
      throw new Error("请选择至少一个发件邮箱");
    }
    const subject = text(formData.get("subject")).replace(/[\r\n]+/g, " ").slice(0, 500);
    if (!subject) {
      throw new Error("请填写主题");
    }
    const body = typeof formData.get("body") === "string" ? String(formData.get("body")) : "";
    const rawBodyHtml = typeof formData.get("bodyHtml") === "string" ? String(formData.get("bodyHtml")) : "";
    if (!body.trim() && !rawBodyHtml.trim()) {
      throw new Error("请填写正文");
    }
    if (body.length > MAX_BODY_LENGTH || rawBodyHtml.length > MAX_BODY_LENGTH) {
      throw new Error("正文过长");
    }
    // 富文本在入库前就做白名单清洗，后台发送时只做关键字展开
    const bodyHtml = rawBodyHtml.trim() ? sanitizeRichMailHtml(rawBodyHtml).trim() : "";
    const replyTo = text(formData.get("replyTo"));
    if (replyTo && (replyTo.length > 320 || !EMAIL_PATTERN.test(replyTo))) {
      throw new Error("回复地址格式不正确");
    }
    const intervalSeconds = Number.parseInt(text(formData.get("intervalSeconds")), 10);
    if (!Number.isFinite(intervalSeconds) || intervalSeconds < 0 || intervalSeconds > 3600) {
      throw new Error("发送间隔不合法");
    }
    const dsnRequested = text(formData.get("dsnRequested")) === "1";
    const mdnRequested = text(formData.get("mdnRequested")) === "1";
    const rawSignatureId = text(formData.get("signatureId"));
    const signatureId = rawSignatureId && UUID_PATTERN.test(rawSignatureId) ? rawSignatureId : "";

    const recipients = parseRecipients(text(formData.get("recipients")));
    if (recipients.length === 0) {
      throw new Error("请添加至少一个有效收件人");
    }
    if (recipients.length > MAX_RECIPIENTS) {
      throw new Error(`单批最多 ${MAX_RECIPIENTS} 个收件人`);
    }

    // 定时发送：必须是未来时间，且不超过 30 天
    const rawScheduled = text(formData.get("scheduledAt"));
    let scheduledAt: string | null = null;
    if (rawScheduled) {
      const when = new Date(rawScheduled);
      if (Number.isNaN(when.getTime())) {
        throw new Error("定时发送时间格式不正确");
      }
      const now = Date.now();
      if (when.getTime() < now + 60_000) {
        throw new Error("定时发送时间需晚于当前时间至少 1 分钟");
      }
      if (when.getTime() > now + 30 * 24 * 3600 * 1000) {
        throw new Error("定时发送时间不能超过 30 天");
      }
      scheduledAt = when.toISOString();
    }

    // 先鉴权再落盘：避免无权限账号触发附件上传（单批最多 40MB）
    await withUserContext(context, async (client) => {
      const permissions = await resolveContextPermissions(client, context);
      if (!permissions.grants.has("mail:campaign")) {
        throw new Error("当前账号没有群发权限，请联系上级管理员授予「群发与效果跟踪」权限");
      }
      for (const accountId of accountIds) {
        await loadSendAccount(client, context, accountId);
      }
    });

    const attachments = await readAttachments(formData);

    const campaignId = randomUUID();
    const storedAttachments: { key: string; item: PreparedAttachment }[] = [];
    for (const item of attachments) {
      const key = uploadKey({
        department: "mail",
        role: "campaign",
        folder: campaignId,
        filename: `${item.sha256.slice(0, 12)}-${item.filename}`,
      });
      await putMailAttachment(key, item.bytes);
      createdKeys.push(key);
      storedAttachments.push({ key, item });
    }

    const signature = signatureId
      ? await withUserContext(context, async (client) =>
          client.query<{ image_storage_key: string | null; image_url: string | null }>(
            `select image_storage_key, image_url
               from mail_signatures
              where id = $1 and tenant_id = $2 and user_id = $3`,
            [signatureId, context.tenantId, context.userId],
          ),
        )
      : { rows: [] };
    if (signatureId && !signature.rows[0]) {
      throw new Error("签名不存在或无权使用");
    }
    // 群发只接受无图或公网图片地址的签名，避免内嵌图片被客户端列成附件
    if (signature.rows[0]?.image_storage_key && !normalizeSignatureImageUrl(signature.rows[0].image_url)) {
      throw new Error("该签名图片未配置公网地址，不能用于群发");
    }

    await withUserContext(context, async (client) => {
      const permissions = await resolveContextPermissions(client, context);
      // 群发是高风险能力，必须单独授予 mail:campaign；mail:send 只用于单封发信
      if (!permissions.grants.has("mail:campaign")) {
        throw new Error("当前账号没有群发权限，请联系上级管理员授予「群发与效果跟踪」权限");
      }
      // 逐个校验发件能力（存在、启用、具备 send 能力）
      for (const accountId of accountIds) {
        await loadSendAccount(client, context, accountId);
      }

      await client.query(
        `insert into mail_campaigns
           (id, tenant_id, created_by, department_id, account_ids, subject, body_text, body_html,
            reply_to, signature_id, dsn_requested, mdn_requested, interval_seconds, scheduled_at,
            total_count, next_send_at, created_at, updated_at)
         values ($1, $2, $3, $4, $5::uuid[], $6, $7, $8, $9, $10, $11, $12, $13,
                 $14::timestamptz, $15, coalesce($14::timestamptz, now()), now(), now())`,
        [
          campaignId,
          context.tenantId,
          context.userId,
          context.activeDepartmentId,
          accountIds,
          subject,
          body,
          bodyHtml || null,
          replyTo || null,
          signatureId || null,
          dsnRequested,
          mdnRequested,
          intervalSeconds,
          scheduledAt,
          recipients.length,
        ],
      );

      // 收件人一次写入；顺序即执行顺序
      await client.query(
        `insert into mail_campaign_recipients (tenant_id, campaign_id, email)
         select $1, $2, email from unnest($3::text[]) as email`,
        [context.tenantId, campaignId, recipients],
      );

      for (const stored of storedAttachments) {
        await client.query(
          `insert into mail_campaign_attachments
             (tenant_id, campaign_id, filename, storage_key, mime, size_bytes, sha256)
           values ($1, $2, $3, $4, $5, $6, $7)`,
          [
            context.tenantId,
            campaignId,
            stored.item.filename,
            stored.key,
            stored.item.mime,
            stored.item.bytes.byteLength,
            stored.item.sha256,
          ],
        );
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "mail.campaign_created",
        targetType: "mail_campaign",
        targetId: campaignId,
        payload: {
          subject,
          recipients: recipients.length,
          accounts: accountIds.length,
          attachments: storedAttachments.length,
          scheduledAt,
          intervalSeconds,
        },
      });
    });

    refresh();
    return {
      ok: true,
      campaignId,
      message: scheduledAt
        ? `群发任务已创建，将于 ${new Date(scheduledAt).toLocaleString("zh-CN")} 由后台发送`
        : "群发任务已创建，后台将逐封发送",
    };
  } catch (error) {
    for (const key of createdKeys) {
      await deleteObject(key).catch(() => undefined);
    }
    log("warn", "mail_campaign_create_failed", { error: errorMessage(error) });
    return { ok: false, message: toPermissionMessage(error) };
  }
}

async function mutateCampaign(
  rawId: string,
  action: string,
  message: string,
  mutate: (
    client: Parameters<Parameters<typeof withUserContext>[1]>[0],
    id: string,
    tenantId: string,
  ) => Promise<number>,
): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(rawId);
    if (!id || !UUID_PATTERN.test(id)) {
      throw new Error("缺少任务");
    }
    const touched = await withUserContext(context, async (client) => {
      const meta = await assertCampaignAccess(client, context, id);
      const count = await mutate(client, id, context.tenantId);
      if (count > 0) {
        await auditInTx(client, context, {
          actorUserId: context.userId,
          departmentId: meta.departmentId ?? context.activeDepartmentId,
          action,
          targetType: "mail_campaign",
          targetId: id,
          payload: {},
        });
      }
      return count;
    });
    if (touched === 0) {
      return { ok: false, message: "任务不存在或当前状态不允许该操作" };
    }
    refresh();
    return { ok: true, message };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

export async function pauseMailCampaign(input: { id: string }): Promise<ActionResult> {
  return mutateCampaign(text(input.id), "mail.campaign_paused", "已暂停", async (client, id, tenantId) => {
    const result = await client.query(
      `update mail_campaigns
          set status = 'paused', next_send_at = null, updated_at = now()
        where id = $1 and tenant_id = $2 and status in ('pending', 'running')`,
      [id, tenantId],
    );
    return result.rowCount ?? 0;
  });
}

export async function resumeMailCampaign(input: { id: string }): Promise<ActionResult> {
  return mutateCampaign(text(input.id), "mail.campaign_resumed", "已继续", async (client, id, tenantId) => {
    const result = await client.query(
      `update mail_campaigns
          set status = 'pending', scheduled_at = null, next_send_at = now(),
              finished_at = null, updated_at = now()
        where id = $1 and tenant_id = $2 and status = 'paused'`,
      [id, tenantId],
    );
    return result.rowCount ?? 0;
  });
}

export async function cancelMailCampaign(input: { id: string }): Promise<ActionResult> {
  return mutateCampaign(text(input.id), "mail.campaign_cancelled", "已取消", async (client, id, tenantId) => {
    // 先数出待发送量并更新任务本身；任务状态不满足时直接返回 0，避免出现“收件人已跳过、任务仍运行”
    const pending = await client.query<{ n: number }>(
      `select count(*)::int as n
         from mail_campaign_recipients
        where campaign_id = $1 and tenant_id = $2 and status in ('pending', 'sending')`,
      [id, tenantId],
    );
    const result = await client.query(
      `update mail_campaigns
          set status = 'cancelled', next_send_at = null, finished_at = now(),
              skipped_count = skipped_count + $3, updated_at = now()
        where id = $1 and tenant_id = $2 and status in ('pending', 'running', 'paused')`,
      [id, tenantId, pending.rows[0]?.n ?? 0],
    );
    if ((result.rowCount ?? 0) === 0) {
      return 0;
    }
    await client.query(
      `update mail_campaign_recipients
          set status = 'skipped', reason = '任务已取消', claimed_at = null
        where campaign_id = $1 and tenant_id = $2 and status in ('pending', 'sending')`,
      [id, tenantId],
    );
    return result.rowCount ?? 0;
  });
}

/** 重试失败收件人：回到 pending 并立即重新排队，历史失败计数清零 */
export async function retryFailedMailRecipients(input: { id: string }): Promise<ActionResult> {
  return mutateCampaign(text(input.id), "mail.campaign_retried", "失败收件人已重新排队", async (client, id, tenantId) => {
    const target = await client.query<{ exists: boolean }>(
      `select exists(
         select 1 from mail_campaigns
          where id = $1 and tenant_id = $2 and status <> 'cancelled'
       ) as exists`,
      [id, tenantId],
    );
    if (!target.rows[0]?.exists) {
      return 0;
    }
    const retried = await client.query(
      `update mail_campaign_recipients
          set status = 'pending', reason = null, attempts = 0, claimed_at = null
        where campaign_id = $1 and tenant_id = $2 and status = 'failed'`,
      [id, tenantId],
    );
    if ((retried.rowCount ?? 0) === 0) {
      return 0;
    }
    await client.query(
      `update mail_campaigns
          set status = 'pending', failed_count = 0, finished_at = null,
              next_send_at = now(), updated_at = now()
        where id = $1 and tenant_id = $2 and status in ('pending', 'running', 'paused', 'done')`,
      [id, tenantId],
    );
    return retried.rowCount ?? 0;
  });
}

/** 失败/跳过明细：任务页弹窗使用 */
export async function listMailCampaignFailures(input: {
  id: string;
}): Promise<
  { ok: true; items: { email: string; status: string; reason: string; attempts: number }[] } | { ok: false; message: string }
> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(input.id);
    if (!id || !UUID_PATTERN.test(id)) {
      throw new Error("缺少任务");
    }
    const rows = await withUserContext(context, async (client) => {
      await assertCampaignAccess(client, context, id);
      const result = await client.query<{
        email: string;
        status: string;
        reason: string | null;
        attempts: number;
      }>(
        `select email, status, reason, attempts
           from mail_campaign_recipients
          where campaign_id = $1 and tenant_id = $2 and status in ('failed', 'skipped')
          order by created_at
          limit 500`,
        [id, context.tenantId],
      );
      return result.rows;
    });
    return {
      ok: true,
      items: rows.map((row) => ({
        email: row.email,
        status: row.status,
        reason: row.reason?.trim() || (row.status === "skipped" ? "已跳过" : "发送失败"),
        attempts: row.attempts,
      })),
    };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}
