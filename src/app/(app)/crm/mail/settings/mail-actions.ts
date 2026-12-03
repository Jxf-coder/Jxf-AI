"use server";

import { createHash, randomUUID } from "node:crypto";
import { resolveTxt } from "node:dns/promises";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext, type UserContext } from "@/lib/db/user-context";
import { putMailAttachment } from "@/lib/mail/attachments";
import { testMailboxConnections } from "@/lib/mail/connection";
import { assertPublicMailHost, assertSecureMailEndpoint, GMAIL_IMAP_HOST, GMAIL_IMAP_PORT, GMAIL_SMTP_HOST, GMAIL_SMTP_PORT } from "@/lib/mail/security";
import { normalizeSignatureImageUrl } from "@/lib/mail/signature";
import { sanitizeRichMailHtml } from "@/lib/mail/sanitize";
import type { MailProvider, MailShareCapability, MailVisibility } from "@/lib/mail/types";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";
import { decryptSecret, encryptSecret } from "@/lib/settings/crypto";
import { deleteObject, uploadKey } from "@/lib/storage/local";

type ActionResult = { ok: true; message: string } | { ok: false; message: string };

const PROVIDERS = new Set<MailProvider>(["gmail", "custom"]);
const VISIBILITIES = new Set<MailVisibility>(["private", "department", "shared"]);
const SHARE_CAPABILITIES = new Set<MailShareCapability>(["read", "send", "manage"]);

interface AccountRow {
  id: string;
  tenant_id: string;
  department_id: string;
  owner_user_id: string | null;
  provider: MailProvider;
  email: string;
  display_name: string | null;
  username: string;
  imap_host: string;
  imap_port: number;
  smtp_host: string;
  smtp_port: number;
  status: string;
  visibility: string;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function refresh(): void {
  revalidatePath("/crm/mail/settings");
  revalidatePath("/crm/mail");
}

function parsePort(value: unknown, field: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${field}必须是 1 到 65535 之间的整数`);
  }
  return port;
}

function parseWindowDays(value: unknown): number {
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    throw new Error("初始回拉窗口必须是 1 到 3650 天");
  }
  return days;
}

function parseEmail(value: string): string {
  const email = value.toLowerCase();
  if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("邮箱地址格式不正确");
  }
  return email;
}

const MAIL_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAIL_DOMAIN_PATTERN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

async function resolveTxtRecords(name: string): Promise<string[]> {
  try {
    const records = await resolveTxt(name);
    return records.map((parts) => parts.join("").trim()).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * 发件域基础检查：只读 DNS，检查 SPF 与 DMARC 是否配置。
 * DKIM 依赖服务商选择器，无法可靠自动判断，返回文案里明确提示。
 */
export async function checkMailDomainAuth(input: {
  accountId?: string;
  email: string;
}): Promise<
  | { ok: true; message: string; domain: string; spf: string[]; dmarc: string[] }
  | { ok: false; message: string }
> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const accountId = text(input.accountId);
    const email = parseEmail(text(input.email));
    const domain = email.split("@")[1] ?? "";
    if (!MAIL_DOMAIN_PATTERN.test(domain)) {
      throw new Error("邮箱域名格式不正确");
    }

    await withUserContext(context, async (client) => {
      if (accountId && MAIL_UUID_PATTERN.test(accountId)) {
        const account = await loadAccount(client, accountId);
        await requireMailManage(client, context, account);
        return;
      }
      await requireContextPermission(client, context, "mail:account_manage");
    });

    const spf = (await resolveTxtRecords(domain)).filter((row) => row.toLowerCase().startsWith("v=spf1"));
    const dmarc = (await resolveTxtRecords(`_dmarc.${domain}`)).filter((row) =>
      row.toLowerCase().startsWith("v=dmarc1"),
    );
    return {
      ok: true,
      domain,
      spf,
      dmarc,
      message: `SPF ${spf.length > 0 ? "已配置" : "未检测到"}，DMARC ${dmarc.length > 0 ? "已配置" : "未检测到"}；DKIM 需按服务商选择器人工确认`,
    };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 凭据只允许在服务端内存中短暂存在；返回给前端的永远是末 4 位提示 */
function last4Of(secret: string): string {
  const trimmed = secret.trim();
  return trimmed.length <= 4 ? "••••" : `••••${trimmed.slice(-4)}`;
}

async function hasResourceManage(client: PoolClient, accountId: string): Promise<boolean> {
  const { rows } = await client.query<{ allowed: boolean }>(
    "select app.has_resource_manage('mail_account', $1) as allowed",
    [accountId],
  );
  return Boolean(rows[0]?.allowed);
}

async function canManageAccount(client: PoolClient, accountId: string): Promise<boolean> {
  const { rows } = await client.query<{ allowed: boolean }>(
    "select app.can_manage_mail_account($1) as allowed",
    [accountId],
  );
  return Boolean(rows[0]?.allowed);
}

async function canWriteDepartment(client: PoolClient, departmentId: string | null): Promise<boolean> {
  if (!departmentId) {
    return false;
  }
  const { rows } = await client.query<{ allowed: boolean }>("select app.can_write($1) as allowed", [
    departmentId,
  ]);
  return Boolean(rows[0]?.allowed);
}

/** 指定使用人必须是本租户在职成员，避免把邮箱交给离职或外部账号 */
async function resolveOwnerUserId(
  client: PoolClient,
  context: UserContext,
  ownerUserId: string,
): Promise<string> {
  if (!ownerUserId) {
    return context.userId;
  }
  const { rows } = await client.query<{ id: string }>(
    `select m.user_id as id
       from memberships m
       join users u on u.id = m.user_id
      where m.user_id = $1
        and m.tenant_id = $2
        and m.status = 'active'
        and u.status = 'active'
      limit 1`,
    [ownerUserId, context.tenantId],
  );
  if (!rows[0]) {
    throw new Error("指定使用人不存在或没有有效任用");
  }
  return rows[0].id;
}

/** 更换使用人与 mail_accounts 的写策略保持同源：L1 / 本部门 L2 / 该邮箱管理者 */
async function assertCanReassignOwner(
  client: PoolClient,
  context: UserContext,
  account: Pick<AccountRow, "id" | "department_id">,
): Promise<void> {
  if (context.accessLevel === "L1" || (await hasResourceManage(client, account.id))) {
    return;
  }
  if (context.accessLevel === "L2" && (await canWriteDepartment(client, account.department_id))) {
    return;
  }
  throw new Error("只有上级管理员、本部门管理者或该邮箱管理者可以更换使用人");
}

/**
 * 管理权限判定：
 * - L1 / 负责人 / 本部门 L2 由权限节点 + 资源范围判定；
 * - 被单独授予 manage 的共享人（可能跨部门）由 RLS 同源的函数放行。
 */
async function requireMailManage(
  client: PoolClient,
  context: UserContext,
  account: Pick<AccountRow, "id" | "department_id" | "owner_user_id"> | null,
): Promise<void> {
  // 负责人与 RLS 的 owner 分支同源，L3 负责人也能维护自己的邮箱
  if (account && account.owner_user_id === context.userId) {
    return;
  }
  if (account && (await hasResourceManage(client, account.id))) {
    return;
  }
  await requireContextPermission(client, context, "mail:account_manage", {
    kind: "mail_account",
    id: account?.id ?? undefined,
    departmentId: account?.department_id ?? context.activeDepartmentId,
    ownerUserId: account?.owner_user_id ?? context.userId,
  });
}

async function loadAccount(client: PoolClient, accountId: string): Promise<AccountRow> {
  const { rows } = await client.query<AccountRow>(
    `select id, tenant_id, department_id, owner_user_id, provider, email, display_name,
            username, imap_host, imap_port, smtp_host, smtp_port, status, visibility
       from mail_accounts
      where id = $1 and tenant_id = $2`,
    [accountId, (await currentTenantId(client))],
  );
  const row = rows[0];
  if (!row) {
    throw new Error("邮箱账号不存在或你无权访问");
  }
  return row;
}

async function currentTenantId(client: PoolClient): Promise<string> {
  const { rows } = await client.query<{ tenant_id: string }>(
    "select current_setting('app.tenant_id', true) as tenant_id",
  );
  const tenantId = rows[0]?.tenant_id;
  if (!tenantId) {
    throw new Error("缺少租户上下文");
  }
  return tenantId;
}

/** 绑定或编辑邮箱账号（Gmail 应用专用密码 / 通用 IMAP、SMTP） */
export async function saveMailAccount(input: {
  id?: string;
  provider: string;
  email: string;
  displayName: string;
  username: string;
  secret: string;
  imapHost: string;
  imapPort: number | string;
  smtpHost: string;
  smtpPort: number | string;
  charset: string;
  visibility: string;
  initialWindowDays: number | string;
  /** 指定使用人；留空时新建默认当前登录人、编辑保持原使用人 */
  ownerUserId?: string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const id = text(input.id);
    const ownerUserIdInput = text(input.ownerUserId);
    const provider = text(input.provider) as MailProvider;
    if (!PROVIDERS.has(provider)) {
      throw new Error("请选择 Gmail 或通用 IMAP/SMTP");
    }
    const visibility = (text(input.visibility) || "private") as MailVisibility;
    if (!VISIBILITIES.has(visibility)) {
      throw new Error("可见范围不正确");
    }

    const email = parseEmail(text(input.email));
    const displayName = text(input.displayName).slice(0, 120);
    const usernameInput = text(input.username);
    const username = usernameInput || email;
    if ((usernameInput || email).length > 320 || /[\r\n]/.test(usernameInput)) {
      throw new Error("登录账号格式不正确");
    }

    const gmail = provider === "gmail";
    const imapHost = gmail ? GMAIL_IMAP_HOST : text(input.imapHost);
    const smtpHost = gmail ? GMAIL_SMTP_HOST : text(input.smtpHost);
    const imapPort = gmail ? GMAIL_IMAP_PORT : parsePort(input.imapPort, "IMAP 端口");
    const smtpPort = gmail ? GMAIL_SMTP_PORT : parsePort(input.smtpPort, "SMTP 端口");
    const charset = text(input.charset) || "UTF-8";
    if (charset.length > 40) {
      throw new Error("编码名称不超过 40 字符");
    }
    const initialWindowDays = parseWindowDays(input.initialWindowDays);

    // 密码/授权码保留用户输入原样，不做 trim，避免吞掉首尾有效字符
    const secret = typeof input.secret === "string" ? input.secret : "";
    if (!id && !secret) {
      throw new Error("首次绑定必须填写密码或应用专用密码");
    }
    if (secret.length > 512 || /[\r\n]/.test(secret)) {
      throw new Error("密码/应用专用密码格式不正确");
    }

    // 网络解析（DNS）与加密都在数据库事务之外完成
    const hosts = await assertSecureMailEndpoint({ provider, imapHost, imapPort, smtpHost, smtpPort });
    const secretEnc = secret ? encryptSecret(secret) : null;
    const last4 = secret ? last4Of(secret) : null;
    if (!id && !secretEnc) {
      throw new Error("首次绑定必须填写密码或应用专用密码");
    }

    let message = "邮箱账号已更新";

    await withUserContext(context, async (client) => {
      if (id) {
        const existing = await loadAccount(client, id);
        await requireMailManage(client, context, existing);
        // 可见范围会直接改变 RLS，非负责人/非管理者不能把部门邮箱改成私有或按共享名单
        if (visibility !== existing.visibility) {
          const canChangeVisibility =
            context.accessLevel === "L1" ||
            existing.owner_user_id === context.userId ||
            (await hasResourceManage(client, existing.id));
          if (!canChangeVisibility) {
            throw new Error("只有上级管理员、账号负责人或该邮箱管理者可以修改可见范围");
          }
        }
        let ownerUserId = existing.owner_user_id;
        if (ownerUserIdInput && ownerUserIdInput !== existing.owner_user_id) {
          await assertCanReassignOwner(client, context, existing);
          ownerUserId = await resolveOwnerUserId(client, context, ownerUserIdInput);
        }
        try {
          await client.query(
            `update mail_accounts
                set provider = $1, email = $2, display_name = $3, username = $4,
                    imap_host = $5, imap_port = $6, smtp_host = $7, smtp_port = $8,
                    charset = $9, visibility = $10, initial_window_days = $11,
                    owner_user_id = $16,
                    secret_last4 = coalesce($12, secret_last4),
                    updated_by = $13, updated_at = now()
              where id = $14 and tenant_id = $15`,
            [
              provider,
              email,
              displayName || null,
              usernameInput || existing.username,
              hosts.imapHost,
              imapPort,
              hosts.smtpHost,
              smtpPort,
              charset,
              visibility,
              initialWindowDays,
              last4,
              context.userId,
              id,
              context.tenantId,
              ownerUserId,
            ],
          );
        } catch (error) {
          if ((error as { code?: string }).code === "23505") {
            throw new Error("该邮箱地址已被其他账号绑定");
          }
          throw error;
        }
        if (secretEnc) {
          await client.query("select app.mail_account_secret_set($1, $2)", [id, secretEnc]);
        }
        await auditInTx(client, context, {
          actorUserId: context.userId,
          departmentId: existing.department_id,
          action: "mail.account_updated",
          targetType: "mail_account",
          targetId: id,
          payload: {
            email,
            provider,
            imapHost: hosts.imapHost,
            imapPort,
            smtpHost: hosts.smtpHost,
            smtpPort,
            visibility,
            initialWindowDays,
            ownerUserId,
            secretRotated: Boolean(secretEnc),
          },
        });
        return;
      }

      await requireMailManage(client, context, null);
      if (!context.activeDepartmentId) {
        throw new Error("当前账号没有有效任用，无法绑定邮箱");
      }
      const accountId = randomUUID();
      const ownerUserId = await resolveOwnerUserId(client, context, ownerUserIdInput);
      try {
        await client.query(
          `insert into mail_accounts
             (id, tenant_id, department_id, owner_user_id, provider, auth_type, email, display_name,
              username, secret_last4, imap_host, imap_port, imap_tls, smtp_host, smtp_port, smtp_tls,
              charset, visibility, initial_window_days, status, created_by, updated_by)
           values ($1, $2, $3, $4, $5, 'password', $6, $7, $8, $9, $10, $11, true, $12, $13, true,
                   $14, $15, $16, 'active', $17, $17)`,
          [
            accountId,
            context.tenantId,
            context.activeDepartmentId,
            ownerUserId,
            provider,
            email,
            displayName || null,
            username,
            last4,
            hosts.imapHost,
            imapPort,
            hosts.smtpHost,
            smtpPort,
            charset,
            visibility,
            initialWindowDays,
            context.userId,
          ],
        );
      } catch (error) {
        if ((error as { code?: string }).code === "23505") {
          throw new Error("该邮箱地址已被其他账号绑定");
        }
        throw error;
      }
      await client.query("select app.mail_account_secret_set($1, $2)", [accountId, secretEnc!]);

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "mail.account_created",
        targetType: "mail_account",
        targetId: accountId,
        payload: {
          email,
          provider,
          imapHost: hosts.imapHost,
          imapPort,
          smtpHost: hosts.smtpHost,
          smtpPort,
          visibility,
          initialWindowDays,
          ownerUserId,
        },
      });
      message = "邮箱账号已绑定";
    });

    refresh();
    return { ok: true, message };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/**
 * 测试连接：先在一个事务内取配置与密文并提交，再在事务外做网络调用，
 * 最后用第二个事务回写测试结果，避免把 TCP/TLS 握手放进数据库事务。
 */
export async function testMailAccount(input: { accountId: string }): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const accountId = text(input.accountId);
    if (!accountId) {
      throw new Error("缺少邮箱账号");
    }

    const loaded = await withUserContext(context, async (client) => {
      const account = await loadAccount(client, accountId);
      await requireMailManage(client, context, account);
      const { rows } = await client.query<{ secret_enc: string | null }>(
        "select app.mail_account_secret($1) as secret_enc",
        [accountId],
      );
      return { account, secretEnc: rows[0]?.secret_enc ?? null };
    });

    if (!loaded.secretEnc) {
      throw new Error("该邮箱没有可用凭据，请重新填写密码或应用专用密码");
    }
    const secret = decryptSecret(loaded.secretEnc);
    if (!secret) {
      throw new Error("凭据无法解密，请重新填写密码或应用专用密码");
    }

    // 连接前重新做一次 DNS/SSRF 校验，防止保存后解析结果被篡改
    const imapHost = await assertPublicMailHost(loaded.account.imap_host, loaded.account.imap_port);
    const smtpHost = await assertPublicMailHost(loaded.account.smtp_host, loaded.account.smtp_port);

    const results = await testMailboxConnections({
      imap: {
        host: imapHost,
        port: loaded.account.imap_port,
        username: loaded.account.username,
        secret,
      },
      smtp: {
        host: smtpHost,
        port: loaded.account.smtp_port,
        username: loaded.account.username,
        secret,
      },
    });

    const allOk = results.every((result) => result.ok);
    const errorMessage = results
      .filter((result) => !result.ok)
      .map((result) => result.message)
      .join("；")
      .slice(0, 500);
    const authFailed = results.some(
      (result) => !result.ok && /auth|login|535|authentication/i.test(result.message),
    );

    await withUserContext(context, async (client) => {
      const account = await loadAccount(client, accountId);
      await requireMailManage(client, context, account);
      await client.query(
        `update mail_accounts
            set last_tested_at = now(),
                last_error = $1,
                status = case
                  when $2 then (case when status = 'error' then 'active' else status end)
                  else status
                end,
                updated_at = now()
          where id = $3 and tenant_id = $4`,
        [allOk ? null : errorMessage || "连接测试失败", allOk, accountId, context.tenantId],
      );
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: account.department_id,
        action: "mail.account_tested",
        targetType: "mail_account",
        targetId: accountId,
        payload: {
          email: account.email,
          ok: allOk,
          channels: results.map((result) => ({ channel: result.channel, ok: result.ok })),
          error: allOk ? null : errorMessage || null,
        },
      });
    });

    refresh();
    return {
      ok: allOk,
      message: allOk
        ? "IMAP 与 SMTP 连接测试通过"
        : `${errorMessage || "连接测试失败"}${
            authFailed
              ? "；认证被服务器拒绝：请确认使用的是邮箱独立密码/客户端授权码，并已在服务商后台开启 IMAP/SMTP"
              : ""
          }（账号未被自动停用）`,
    };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 启用/停用单个邮箱账号 */
export async function toggleMailAccount(input: {
  accountId: string;
  enabled: boolean;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const accountId = text(input.accountId);
    if (!accountId) {
      throw new Error("缺少邮箱账号");
    }

    await withUserContext(context, async (client) => {
      const account = await loadAccount(client, accountId);
      await requireMailManage(client, context, account);
      await client.query(
        `update mail_accounts
            set status = $1,
                last_error = case when $2 then null else last_error end,
                sync_fail_count = case when $2 then 0 else sync_fail_count end,
                updated_by = $3,
                updated_at = now()
          where id = $4 and tenant_id = $5`,
        [input.enabled ? "active" : "disabled", input.enabled, context.userId, accountId, context.tenantId],
      );
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: account.department_id,
        action: "mail.account_status_changed",
        targetType: "mail_account",
        targetId: accountId,
        payload: { email: account.email, status: input.enabled ? "active" : "disabled" },
      });
    });

    refresh();
    return { ok: true, message: input.enabled ? "邮箱已启用" : "邮箱已停用" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 一键停用异常账号：把当前可见范围内 status=error 的邮箱统一停用 */
export async function disableErroredMailAccounts(): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    let affected = 0;
    await withUserContext(context, async (client) => {
      await requireMailManage(client, context, null);
      const updated = await client.query<{ id: string }>(
        `update mail_accounts
            set status = 'disabled', updated_by = $1, updated_at = now()
          where status = 'error'
          returning id`,
        [context.userId],
      );
      affected = updated.rowCount ?? 0;
      if (affected > 0) {
        await auditInTx(client, context, {
          actorUserId: context.userId,
          departmentId: context.activeDepartmentId,
          action: "mail.accounts_bulk_disabled",
          targetType: "mail_account",
          payload: { count: affected },
        });
      }
    });

    refresh();
    return affected > 0
      ? { ok: true, message: `已停用 ${affected} 个异常邮箱` }
      : { ok: true, message: "没有需要停用的异常邮箱" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 共享邮箱：复用 resource_shares(mail_account)，被共享人永远拿不到发件凭据 */
export async function shareMailAccount(input: {
  accountId: string;
  granteeUserId: string;
  capability: string;
  validUntil?: string;
  reason?: string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId);
    const granteeUserId = text(input.granteeUserId);
    const capability = text(input.capability) as MailShareCapability;
    const reason = text(input.reason);
    const validUntil = text(input.validUntil);

    if (!accountId || !granteeUserId) {
      throw new Error("请选择共享给谁");
    }
    if (!SHARE_CAPABILITIES.has(capability)) {
      throw new Error("共享能力不正确");
    }
    if (reason.length > 200) {
      throw new Error("共享原因不超过 200 字符");
    }
    if (validUntil && Number.isNaN(new Date(validUntil).getTime())) {
      throw new Error("有效期格式不正确");
    }
    if (validUntil && new Date(validUntil).getTime() <= Date.now()) {
      throw new Error("有效期需晚于当前时间");
    }
    if (granteeUserId === context.userId) {
      throw new Error("不能共享给自己");
    }

    await withUserContext(context, async (client) => {
      const account = await loadAccount(client, accountId);
      await requireMailManage(client, context, account);

      const canGrantManage =
        context.accessLevel === "L1" || (await hasResourceManage(client, accountId));
      const isManager = context.accessLevel === "L1" || (await canManageAccount(client, accountId));
      const isOwner = account.owner_user_id === context.userId;
      if (capability === "manage" && !canGrantManage) {
        throw new Error("只有可管理该邮箱的成员才能授予「可管理」能力");
      }
      if (capability !== "manage" && !isManager && !isOwner) {
        throw new Error("只有邮箱负责人或可管理该邮箱的成员可以共享此邮箱");
      }

      const grantee = await client.query<{ name: string | null }>(
        `select u.name
           from memberships m
           join users u on u.id = m.user_id
          where m.user_id = $1
            and m.tenant_id = $2
            and m.status = 'active'
            and u.status = 'active'
          limit 1`,
        [granteeUserId, context.tenantId],
      );
      if (grantee.rowCount === 0) {
        throw new Error("被共享成员不存在或没有有效任用");
      }

      try {
        await client.query(
          `insert into resource_shares
             (tenant_id, resource_type, resource_id, grantee_user_id,
              capability, valid_from, valid_until, granted_by, reason)
           values ($1, 'mail_account', $2, $3, $4, now(), $5::timestamptz, $6, $7)`,
          [
            context.tenantId,
            accountId,
            granteeUserId,
            capability,
            validUntil || null,
            context.userId,
            reason || null,
          ],
        );
      } catch (error) {
        if ((error as { code?: string }).code === "23505") {
          throw new Error("该成员已拥有此邮箱的同能力共享");
        }
        throw error;
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: account.department_id,
        action: "mail.account_shared",
        targetType: "mail_account",
        targetId: accountId,
        payload: {
          email: account.email,
          granteeUserId,
          granteeName: grantee.rows[0]?.name ?? null,
          capability,
          validUntil: validUntil || null,
          reason,
        },
      });
    });

    refresh();
    return { ok: true, message: "共享已保存，账号密码仍加密保存，页面仅展示末 4 位" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

export async function unshareMailAccount(input: {
  accountId: string;
  shareId: string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const accountId = text(input.accountId);
    const shareId = text(input.shareId);
    if (!accountId || !shareId) {
      throw new Error("共享记录缺失");
    }

    await withUserContext(context, async (client) => {
      const account = await loadAccount(client, accountId);
      await requireMailManage(client, context, account);

      const share = await client.query<{ grantee_user_id: string; capability: string }>(
        `select grantee_user_id, capability
           from resource_shares
          where id = $1
            and tenant_id = $2
            and resource_type = 'mail_account'
            and resource_id = $3`,
        [shareId, context.tenantId, accountId],
      );
      const row = share.rows[0];
      if (!row) {
        throw new Error("共享记录不存在");
      }

      const isManager =
        context.accessLevel === "L1" || (await canManageAccount(client, accountId));
      const isOwner = account.owner_user_id === context.userId;
      if (!isManager && !(isOwner && (row.capability === "read" || row.capability === "send"))) {
        throw new Error("只有邮箱管理者或负责人可以撤销该共享");
      }

      await client.query("delete from resource_shares where id = $1 and tenant_id = $2", [
        shareId,
        context.tenantId,
      ]);

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: account.department_id,
        action: "mail.account_unshared",
        targetType: "mail_account",
        targetId: accountId,
        payload: {
          email: account.email,
          granteeUserId: row.grantee_user_id,
          capability: row.capability,
        },
      });
    });

    refresh();
    return { ok: true, message: "已撤销共享" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/* ------------------------------------------------------------------------- */
/* 邮件模板 / 签名 / 常用语                                                   */
/* ------------------------------------------------------------------------- */

const MAX_TEMPLATE_BODY = 20_000;
const MAX_SIGNATURE_LENGTH = 20_000;
const MAX_QUICK_REPLY_LENGTH = 4_000;
/** 签名图片只用于内嵌展示，2MB 足够且避免撑大外发邮件 */
const MAX_SIGNATURE_IMAGE_BYTES = 2 * 1024 * 1024;
const SIGNATURE_IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const SIGNATURE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 签名图片固定在 uploads/mail/signature/<userId>/ 下，按内容哈希命名便于替换 */
function signatureImageKey(userId: string, sha256: string, filename: string): string {
  return uploadKey({
    department: "mail",
    role: "signature",
    folder: userId,
    filename: `${sha256.slice(0, 12)}-${filename}`,
  });
}

/** 模板归属于当前部门；权限判定与黑名单一致，使用部门资源作用域 */
function departmentResource(context: UserContext) {
  const departmentId = context.activeDepartmentId;
  return { kind: "department", id: departmentId ?? undefined, departmentId };
}

/**
 * 签名与常用语是个人资产：SELF 作用域按「本人」判定。
 * 只传部门资源会让 L3（mail:account_read = SELF）永远保存失败。
 */
function personalResource(context: UserContext, kind: "mail_signature" | "mail_quick_reply", id?: string) {
  return {
    kind,
    id: id ?? context.userId,
    departmentId: context.activeDepartmentId,
    ownerUserId: context.userId,
  };
}

/** 新建或更新邮件模板（团队共用，仅 L1/L2 可写） */
export async function saveMailTemplate(input: {
  id?: string;
  name: string;
  subject: string;
  body: string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const name = text(input.name);
    if (!name || name.length > 120) {
      throw new Error("模板名称必填且不超过 120 字");
    }
    const subject = text(input.subject).slice(0, 500);
    const body = typeof input.body === "string" ? input.body.trim() : "";
    if (!body) {
      throw new Error("模板正文不能为空");
    }
    if (body.length > MAX_TEMPLATE_BODY) {
      throw new Error("模板正文过长");
    }
    const templateId = text(input.id);

    await withUserContext(context, async (client) => {
      const departmentId = context.activeDepartmentId;
      if (!departmentId) {
        throw new Error("缺少部门上下文");
      }
      await requireContextPermission(client, context, "mail:account_manage", departmentResource(context));

      if (templateId) {
        const updated = await client.query<{ department_id: string }>(
          `update mail_templates
              set name = $1, subject = $2, body = $3, updated_at = now()
            where id = $4 and tenant_id = $5
            returning department_id`,
          [name, subject, body, templateId, context.tenantId],
        );
        const row = updated.rows[0];
        if (!row) {
          throw new Error("模板不存在或无权修改");
        }
        await auditInTx(client, context, {
          actorUserId: context.userId,
          departmentId: row.department_id,
          action: "mail.template_updated",
          targetType: "mail_template",
          targetId: templateId,
          payload: { name },
        });
        return;
      }

      const inserted = await client.query<{ id: string }>(
        `insert into mail_templates (tenant_id, department_id, name, subject, body, created_by)
         values ($1, $2, $3, $4, $5, $6)
         returning id`,
        [context.tenantId, departmentId, name, subject, body, context.userId],
      );
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: "mail.template_created",
        targetType: "mail_template",
        targetId: inserted.rows[0]?.id ?? "",
        payload: { name },
      });
    });

    refresh();
    return { ok: true, message: templateId ? "模板已更新" : "模板已创建" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 删除邮件模板 */
export async function deleteMailTemplate(input: { id: string }): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const templateId = text(input.id);
    if (!templateId) {
      throw new Error("缺少模板");
    }

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "mail:account_manage", departmentResource(context));
      const deleted = await client.query<{ name: string; department_id: string }>(
        `delete from mail_templates
          where id = $1 and tenant_id = $2
          returning name, department_id`,
        [templateId, context.tenantId],
      );
      const row = deleted.rows[0];
      if (!row) {
        throw new Error("模板不存在或无权删除");
      }
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: row.department_id,
        action: "mail.template_deleted",
        targetType: "mail_template",
        targetId: templateId,
        payload: { name: row.name },
      });
    });

    refresh();
    return { ok: true, message: "模板已删除" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/**
 * 新建或更新个人签名（可绑定发件邮箱、设为该邮箱默认签名）。
 * 正文是富文本编辑器产出的 HTML，落库前统一白名单清洗；
 * 兼容旧版独立签名图：正文里没有图片时保留原图片与位置。
 */
export async function saveMailSignature(formData: FormData): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const signatureId = text(formData.get("id"));
    const name = text(formData.get("name"));
    if (!name || name.length > 60) {
      throw new Error("签名名称必填且不超过 60 字");
    }
    const rawContent = typeof formData.get("content") === "string"
      ? String(formData.get("content")).trim()
      : "";
    if (rawContent.length > MAX_SIGNATURE_LENGTH) {
      throw new Error("签名内容过长");
    }
    const content = rawContent ? sanitizeRichMailHtml(rawContent).trim() : "";
    const rawAccountId = text(formData.get("accountId"));
    if (rawAccountId && !SIGNATURE_UUID.test(rawAccountId)) {
      throw new Error("绑定的发信邮箱不合法");
    }
    const accountId = rawAccountId || null;
    const isDefault = text(formData.get("isDefault")) === "1";
    const removeImage = text(formData.get("removeImage")) === "1";
    // 公网图片地址（可选）：填了以后发信按远程图片引用，邮件里不再内嵌图片部件，
    // 收件端就不会把签名图列进附件栏
    const rawImageUrl = text(formData.get("imageUrl"));
    const imageUrl = rawImageUrl ? normalizeSignatureImageUrl(rawImageUrl) : "";
    if (rawImageUrl && !imageUrl) {
      throw new Error("图片地址必须是 http(s) 开头的完整链接，且不超过 2048 字");
    }
    // 签名图片位置：文字上方 / 下方（默认下方）
    const imagePosition = text(formData.get("imagePosition")) === "above" ? "above" : "below";

    const file = formData.get("image");
    let upload: {
      key: string;
      mime: string;
      filename: string;
      size: number;
      sha256: string;
    } | null = null;
    if (file instanceof File && file.size > 0) {
      if (file.size > MAX_SIGNATURE_IMAGE_BYTES) {
        throw new Error("签名图片不能超过 2MB");
      }
      const mime = (file.type || "").toLowerCase();
      if (!SIGNATURE_IMAGE_MIME.has(mime)) {
        throw new Error("签名图片只支持 PNG、JPG、GIF、WEBP");
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const filename = safeSignatureFilename(file.name);
      const key = signatureImageKey(context.userId, sha256, filename);
      await putMailAttachment(key, bytes);
      upload = { key, mime, filename, size: bytes.length, sha256 };
    }

    let previousKey: string | null = null;
    let savedId = signatureId;
    try {
      await withUserContext(context, async (client) => {
        await requireContextPermission(
          client,
          context,
          "mail:account_read",
          personalResource(context, "mail_signature", signatureId || undefined),
        );

        // 绑定邮箱必须是当前用户可见的邮箱，避免把签名挂到无权访问的账号上
        if (accountId) {
          const owned = await client.query<{ id: string }>(
            `select id from mail_accounts where id = $1 and tenant_id = $2`,
            [accountId, context.tenantId],
          );
          if (!owned.rows[0]) {
            throw new Error("绑定的发信邮箱不存在或无权访问");
          }
        }

        if (signatureId) {
          const existing = await client.query<{ image_storage_key: string | null }>(
            `select image_storage_key from mail_signatures
              where id = $1 and tenant_id = $2 and user_id = $3`,
            [signatureId, context.tenantId, context.userId],
          );
          if (!existing.rows[0]) {
            throw new Error("签名不存在或无权修改");
          }
          previousKey = existing.rows[0].image_storage_key ?? null;
          if (isDefault) {
            await clearSignatureDefaults(client, context, accountId, signatureId);
          }
          await client.query(
            `update mail_signatures
                set name = $1,
                    content = $2,
                    account_id = $3::uuid,
                    is_default = $4,
                    image_storage_key = coalesce($5, case when $6 then null else image_storage_key end),
                    image_mime = coalesce($7, case when $6 then null else image_mime end),
                    image_name = coalesce($8, case when $6 then null else image_name end),
                    image_size_bytes = coalesce($9, case when $6 then null else image_size_bytes end),
                    image_sha256 = coalesce($10, case when $6 then null else image_sha256 end),
                    image_url = $14,
                    image_position = $15,
                    updated_at = now()
              where id = $11 and tenant_id = $12 and user_id = $13`,
            [
              name,
              content,
              accountId,
              isDefault,
              upload?.key ?? null,
              removeImage,
              upload?.mime ?? null,
              upload?.filename ?? null,
              upload?.size ?? null,
              upload?.sha256 ?? null,
              signatureId,
              context.tenantId,
              context.userId,
              imageUrl || null,
              imagePosition,
            ],
          );
        } else {
          if (isDefault) {
            await clearSignatureDefaults(client, context, accountId, null);
          }
          const inserted = await client.query<{ id: string }>(
            `insert into mail_signatures
               (tenant_id, user_id, name, content, account_id, is_default,
                image_storage_key, image_mime, image_name, image_size_bytes, image_sha256,
                image_url, image_position, updated_at)
             values ($1, $2, $3, $4, $5::uuid, $6, $7, $8, $9, $10, $11, $12, $13, now())
             returning id`,
            [
              context.tenantId,
              context.userId,
              name,
              content,
              accountId,
              isDefault,
              upload?.key ?? null,
              upload?.mime ?? null,
              upload?.filename ?? null,
              upload?.size ?? null,
              upload?.sha256 ?? null,
              imageUrl || null,
              imagePosition,
            ],
          );
          savedId = inserted.rows[0]?.id ?? "";
        }

        // 文本与图片至少保留一项，避免出现完全空白的签名
        const filled = await client.query<{ has_image: boolean; has_text: boolean }>(
          `select (image_storage_key is not null or image_url is not null) as has_image,
                  (length(btrim(content)) > 0) as has_text
             from mail_signatures
            where id = $1 and tenant_id = $2 and user_id = $3`,
          [savedId, context.tenantId, context.userId],
        );
        if (!filled.rows[0]?.has_image && !filled.rows[0]?.has_text) {
          throw new Error("签名内容不能为空");
        }

        await auditInTx(client, context, {
          actorUserId: context.userId,
          departmentId: context.activeDepartmentId,
          action: "mail.signature_saved",
          targetType: "mail_signature",
          targetId: savedId,
          payload: {
            name,
            accountId,
            isDefault,
            hasImage: Boolean(upload) || Boolean(imageUrl) || /<img\b/i.test(content),
          },
        });
      });
    } catch (error) {
      if (upload) {
        await deleteObject(upload.key).catch(() => undefined);
      }
      throw error;
    }

    if (previousKey && previousKey !== upload?.key) {
      await deleteObject(previousKey).catch(() => undefined);
    }

    refresh();
    return { ok: true, message: signatureId ? "签名已更新" : "签名已创建" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 同一作用域（本人 + 同一绑定邮箱）只保留一个默认签名 */
async function clearSignatureDefaults(
  client: PoolClient,
  context: UserContext,
  accountId: string | null,
  exceptId: string | null,
): Promise<void> {
  await client.query(
    `update mail_signatures
        set is_default = false
      where tenant_id = $1 and user_id = $2 and is_default
        and (($3::uuid is null and account_id is null) or account_id = $3::uuid)
        and ($4::uuid is null or id <> $4::uuid)`,
    [context.tenantId, context.userId, accountId, exceptId],
  );
}

/** 删除签名：先删记录再清理图片文件 */
export async function deleteMailSignature(input: { id: string }): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const signatureId = text(input.id);
    if (!signatureId || !SIGNATURE_UUID.test(signatureId)) {
      throw new Error("缺少签名");
    }

    let imageKey: string | null = null;
    await withUserContext(context, async (client) => {
      await requireContextPermission(
        client,
        context,
        "mail:account_read",
        personalResource(context, "mail_signature", signatureId),
      );
      const deleted = await client.query<{ name: string; image_storage_key: string | null }>(
        `delete from mail_signatures
          where id = $1 and tenant_id = $2 and user_id = $3
          returning name, image_storage_key`,
        [signatureId, context.tenantId, context.userId],
      );
      const row = deleted.rows[0];
      if (!row) {
        throw new Error("签名不存在或无权删除");
      }
      imageKey = row.image_storage_key;
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "mail.signature_deleted",
        targetType: "mail_signature",
        targetId: signatureId,
        payload: { name: row.name },
      });
    });

    if (imageKey) {
      await deleteObject(imageKey).catch(() => undefined);
    }

    refresh();
    return { ok: true, message: "签名已删除" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 文件名只保留安全字符并限制长度，扩展名用于浏览器识别 */
function safeSignatureFilename(name: string): string {
  const cleaned = name
    .replace(/[\\/]/g, "_")
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/^[-.]+/, "")
    .slice(0, 120);
  return cleaned || "signature";
}

/** 新建或更新个人常用语 */
export async function saveMailQuickReply(input: {
  id?: string;
  title: string;
  content: string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const title = text(input.title);
    if (!title || title.length > 60) {
      throw new Error("常用语标题必填且不超过 60 字");
    }
    const content = typeof input.content === "string" ? input.content.trim() : "";
    if (!content) {
      throw new Error("常用语内容不能为空");
    }
    if (content.length > MAX_QUICK_REPLY_LENGTH) {
      throw new Error("常用语内容过长");
    }
    const quickReplyId = text(input.id);

    await withUserContext(context, async (client) => {
      await requireContextPermission(
        client,
        context,
        "mail:account_read",
        personalResource(context, "mail_quick_reply", quickReplyId || undefined),
      );
      let savedId = quickReplyId;
      if (quickReplyId) {
        const updated = await client.query(
          `update mail_quick_replies
              set title = $1, content = $2
            where id = $3 and tenant_id = $4 and user_id = $5`,
          [title, content, quickReplyId, context.tenantId, context.userId],
        );
        if ((updated.rowCount ?? 0) === 0) {
          throw new Error("常用语不存在或无权修改");
        }
      } else {
        // 审计的 target_id 是 uuid 列，必须用真实主键而不是标题
        const inserted = await client.query<{ id: string }>(
          `insert into mail_quick_replies (tenant_id, user_id, title, content)
           values ($1, $2, $3, $4)
           returning id`,
          [context.tenantId, context.userId, title, content],
        );
        savedId = inserted.rows[0]?.id ?? "";
      }
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "mail.quick_reply_saved",
        targetType: "mail_quick_reply",
        targetId: savedId,
        payload: { title, updated: Boolean(quickReplyId) },
      });
    });

    refresh();
    return { ok: true, message: quickReplyId ? "常用语已更新" : "常用语已添加" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 删除个人常用语 */
export async function deleteMailQuickReply(input: { id: string }): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const quickReplyId = text(input.id);
    if (!quickReplyId) {
      throw new Error("缺少常用语");
    }

    await withUserContext(context, async (client) => {
      await requireContextPermission(
        client,
        context,
        "mail:account_read",
        personalResource(context, "mail_quick_reply", quickReplyId),
      );
      const deleted = await client.query<{ title: string }>(
        `delete from mail_quick_replies
          where id = $1 and tenant_id = $2 and user_id = $3
          returning title`,
        [quickReplyId, context.tenantId, context.userId],
      );
      if (!deleted.rows[0]) {
        throw new Error("常用语不存在或无权删除");
      }
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "mail.quick_reply_deleted",
        targetType: "mail_quick_reply",
        targetId: quickReplyId,
        payload: { title: deleted.rows[0].title },
      });
    });

    refresh();
    return { ok: true, message: "常用语已删除" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/* ------------------------------------------------------------------------- */
/* 退信抑制                                                                  */
/* ------------------------------------------------------------------------- */

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 手动把邮箱加入抑制名单（自动硬退信由收信同步写入） */
export async function addMailSuppression(input: {
  email: string;
  note?: string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const email = text(input.email).toLowerCase();
    if (!email || email.length > 320 || !EMAIL_PATTERN.test(email)) {
      throw new Error("邮箱格式不正确");
    }
    const note = text(input.note).slice(0, 200) || null;
    const departmentId = context.activeDepartmentId;
    if (!departmentId) {
      throw new Error("当前账号没有有效任用，无法维护抑制名单");
    }

    let insertedId = "";
    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "mail:suppression_manage", departmentResource(context));
      const inserted = await client.query<{ id: string }>(
        `insert into mail_suppressions (tenant_id, department_id, email, reason, note, created_by)
         values ($1, $2, $3, 'manual', $4, $5)
         on conflict (tenant_id, email) do nothing
         returning id`,
        [context.tenantId, departmentId, email, note, context.userId],
      );
      insertedId = inserted.rows[0]?.id ?? "";
      if (insertedId) {
        await auditInTx(client, context, {
          actorUserId: context.userId,
          departmentId,
          action: "mail.suppression_added",
          targetType: "mail_suppression",
          targetId: insertedId,
          payload: { email },
        });
      }
    });

    if (!insertedId) {
      return { ok: false, message: "该邮箱已在退信抑制名单中" };
    }
    refresh();
    return { ok: true, message: `已抑制 ${email}，之后发信会自动拦截` };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 手动解除抑制：确认地址恢复可用后再移除 */
export async function removeMailSuppression(input: { id: string }): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(input.id);
    if (!id || !SIGNATURE_UUID.test(id)) {
      throw new Error("抑制记录参数不正确");
    }

    let removedEmail = "";
    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "mail:suppression_manage", departmentResource(context));
      const deleted = await client.query<{ email: string }>(
        `delete from mail_suppressions
          where id = $1 and tenant_id = $2
          returning email`,
        [id, context.tenantId],
      );
      removedEmail = deleted.rows[0]?.email ?? "";
      if (!removedEmail) {
        throw new Error("抑制记录不存在或无权删除");
      }
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "mail.suppression_removed",
        targetType: "mail_suppression",
        targetId: id,
        payload: { email: removedEmail },
      });
    });

    refresh();
    return { ok: true, message: `已解除抑制 ${removedEmail}` };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

function csvCell(value: string): string {
  // 防公式注入：以 = + - @ 或制表符/回车开头的单元格会被表格软件当公式执行
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** 导出退信抑制冷数据 CSV；受 mail:archive_export 保护 */
export async function exportMailSuppressionsCsv(): Promise<
  { ok: true; message: string; filename: string; csv: string } | { ok: false; message: string }
> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const rows = await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "mail:archive_export");
      const result = await client.query<{
        email: string;
        reason: string;
        note: string | null;
        source_email: string | null;
        created_at: Date;
      }>(
        `select s.email, s.reason, s.note, a.email as source_email, s.created_at
           from mail_suppressions s
           left join mail_accounts a on a.id = s.source_account_id
          where s.tenant_id = $1
          order by s.created_at desc`,
        [context.tenantId],
      );
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "mail.suppressions_exported",
        targetType: "mail_suppression",
        payload: { count: result.rowCount ?? 0 },
      });
      return result.rows;
    });

    const header = ["邮箱", "原因", "备注", "来源邮箱", "加入时间(UTC)"];
    const lines = rows.map((row) =>
      [
        row.email,
        row.reason === "hard_bounce" ? "硬退信" : "手动",
        row.note ?? "",
        row.source_email ?? "",
        row.created_at.toISOString().slice(0, 19).replace("T", " "),
      ]
        .map(csvCell)
        .join(","),
    );
    const csv = `\uFEFF${[header.map(csvCell).join(","), ...lines].join("\r\n")}`;
    const stamp = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .format(new Date())
      .replace(/-/g, "");
    return {
      ok: true,
      message: `已导出 ${rows.length} 条退信抑制记录`,
      filename: `mail-suppressions-${stamp}.csv`,
      csv,
    };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/* ------------------------------------------------------------------------- */
/* 自动回复                                                                  */
/* ------------------------------------------------------------------------- */

const AUTO_REPLY_MODES = new Set(["off_hours", "always", "date_range"]);
const CLOCK_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

function parseClock(value: unknown, field: string): string {
  const clock = text(value);
  if (!CLOCK_PATTERN.test(clock)) {
    throw new Error(`${field}格式不正确，应为 HH:mm`);
  }
  return clock;
}

function parseMoment(value: unknown, field: string): string {
  const raw = text(value);
  if (!raw || Number.isNaN(new Date(raw).getTime())) {
    throw new Error(`${field}格式不正确`);
  }
  return new Date(raw).toISOString();
}

/**
 * 保存某个发件邮箱的自动回复配置。
 * 默认关闭；开启后按时间段回复首次来信，去重与防循环由后台任务负责。
 */
export async function saveMailAutoReply(input: {
  accountId: string;
  enabled: boolean;
  scheduleMode: string;
  workStart: string;
  workEnd: string;
  rangeStart?: string;
  rangeEnd?: string;
  subject: string;
  body: string;
  includeSignature: boolean;
  cooldownHours: number | string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId);
    if (!accountId || !SIGNATURE_UUID.test(accountId)) {
      throw new Error("请选择发信邮箱");
    }
    const scheduleMode = text(input.scheduleMode) || "off_hours";
    if (!AUTO_REPLY_MODES.has(scheduleMode)) {
      throw new Error("生效时间段不正确");
    }
    const workStart = parseClock(input.workStart, "工作时间开始");
    const workEnd = parseClock(input.workEnd, "工作时间结束");
    const subject = text(input.subject).slice(0, 500) || "已收到您的邮件";
    const body = typeof input.body === "string" ? input.body.trim() : "";
    if (body.length > MAX_TEMPLATE_BODY) {
      throw new Error("自动回复正文过长");
    }
    if (input.enabled && !body) {
      throw new Error("启用自动回复前请填写回复正文");
    }
    const cooldown = Math.trunc(Number(input.cooldownHours));
    if (!Number.isInteger(cooldown) || cooldown < 1 || cooldown > 720) {
      throw new Error("同一发件人冷却时间必须是 1 到 720 小时");
    }

    let rangeStart: string | null = null;
    let rangeEnd: string | null = null;
    if (scheduleMode === "date_range") {
      rangeStart = parseMoment(input.rangeStart, "生效开始时间");
      rangeEnd = parseMoment(input.rangeEnd, "生效结束时间");
      if (new Date(rangeEnd).getTime() <= new Date(rangeStart).getTime()) {
        throw new Error("生效结束时间必须晚于开始时间");
      }
    }

    await withUserContext(context, async (client) => {
      const account = await loadAccount(client, accountId);
      await requireMailManage(client, context, account);

      await client.query(
        `insert into mail_auto_replies
           (tenant_id, department_id, account_id, enabled, schedule_mode,
            work_start, work_end, range_start, range_end, subject, body,
            include_signature, cooldown_hours, updated_at)
         values ($1, $2, $3, $4, $5, $6::time, $7::time, $8::timestamptz, $9::timestamptz,
                 $10, $11, $12, $13, now())
         on conflict (account_id) do update
           set enabled = excluded.enabled,
               schedule_mode = excluded.schedule_mode,
               work_start = excluded.work_start,
               work_end = excluded.work_end,
               range_start = excluded.range_start,
               range_end = excluded.range_end,
               subject = excluded.subject,
               body = excluded.body,
               include_signature = excluded.include_signature,
               cooldown_hours = excluded.cooldown_hours,
               updated_at = now()`,
        [
          context.tenantId,
          account.department_id,
          accountId,
          Boolean(input.enabled),
          scheduleMode,
          workStart,
          workEnd,
          rangeStart,
          rangeEnd,
          subject,
          body,
          Boolean(input.includeSignature),
          cooldown,
        ],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: account.department_id,
        action: "mail.auto_reply_saved",
        targetType: "mail_auto_reply",
        targetId: accountId,
        payload: {
          accountEmail: account.email,
          enabled: Boolean(input.enabled),
          scheduleMode,
          workStart,
          workEnd,
          rangeStart,
          rangeEnd,
          cooldownHours: cooldown,
          includeSignature: Boolean(input.includeSignature),
        },
      });
    });

    refresh();
    return {
      ok: true,
      message: input.enabled ? "自动回复已开启" : "自动回复配置已保存（当前关闭）",
    };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}
