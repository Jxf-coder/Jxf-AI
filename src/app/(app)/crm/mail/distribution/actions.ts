"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext, type UserContext } from "@/lib/db/user-context";
import { rotationMemberPattern, rotationSkipPattern } from "@/lib/mail/distribution";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission, resolveContextPermissions } from "@/lib/permissions/server";

type ActionResult = { ok: true; message: string } | { ok: false; message: string };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODES = new Set(["auto", "manual", "assign", "keyword"]);

interface DistributionAccount {
  id: string;
  department_id: string;
  owner_user_id: string | null;
  email: string;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function refresh(): void {
  revalidatePath("/crm/mail/distribution");
}

async function loadAccount(
  client: PoolClient,
  context: UserContext,
  accountId: string,
): Promise<DistributionAccount> {
  const { rows } = await client.query<DistributionAccount>(
    `select id, department_id, owner_user_id, email
       from mail_accounts
      where id = $1 and tenant_id = $2`,
    [accountId, context.tenantId],
  );
  const row = rows[0];
  if (!row) {
    throw new Error("邮箱账号不存在或你无权访问");
  }
  return row;
}

async function requireDistribution(client: PoolClient, context: UserContext, account: DistributionAccount) {
  const resource = {
    kind: "mail_account" as const,
    id: account.id,
    departmentId: account.department_id,
    ownerUserId: account.owner_user_id,
  };
  // 页面准入同时接受 mail:distribute 与 mail:account_manage，
  // 写操作保持同一口径，避免账号管理者「能进能点、保存必失败」。
  const permissions = await resolveContextPermissions(client, context);
  if (permissions.grants.has("mail:distribute") || !permissions.grants.has("mail:account_manage")) {
    await requireContextPermission(client, context, "mail:distribute", resource);
    return;
  }
  await requireContextPermission(client, context, "mail:account_manage", resource);
}

/** 分派对象必须是本租户的在职成员，避免把邮件分给离职或外部人员 */
async function requireAssignee(client: PoolClient, context: UserContext, userId: string): Promise<void> {
  const { rows } = await client.query<{ id: string }>(
    `select u.id
       from users u
       join memberships m on m.user_id = u.id
      where u.id = $1
        and u.status = 'active'
        and m.tenant_id = $2
        and m.status = 'active'
      limit 1`,
    [userId, context.tenantId],
  );
  if (!rows[0]) {
    throw new Error("分派对象不是本租户的在职成员");
  }
}

/** 保存某个邮箱的分发模式（自动 / 手动 / 指定人员 / 关键字） */
export async function saveDistributionRule(input: {
  accountId: string;
  mode: string;
  assigneeUserId?: string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId);
    if (!UUID_PATTERN.test(accountId)) {
      throw new Error("请选择发件邮箱");
    }
    const mode = text(input.mode) || "manual";
    if (!MODES.has(mode)) {
      throw new Error("分发模式不正确");
    }
    const assigneeUserId = text(input.assigneeUserId);
    if (mode === "assign") {
      if (!UUID_PATTERN.test(assigneeUserId)) {
        throw new Error("按指定人员分发时必须选择分派对象");
      }
    }

    await withUserContext(context, async (client) => {
      const account = await loadAccount(client, context, accountId);
      await requireDistribution(client, context, account);
      if (mode === "assign") {
        await requireAssignee(client, context, assigneeUserId);
      }

      await client.query(
        `insert into mail_distribution_rules
           (account_id, tenant_id, department_id, mode, assignee_user_id, updated_by, updated_at)
         values ($1, $2, $3, $4, $5::uuid, $6, now())
         on conflict (account_id) do update
           set mode = excluded.mode,
               assignee_user_id = excluded.assignee_user_id,
               department_id = excluded.department_id,
               updated_by = excluded.updated_by,
               updated_at = now()`,
        [
          accountId,
          context.tenantId,
          account.department_id,
          mode,
          mode === "assign" ? assigneeUserId : null,
          context.userId,
        ],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: account.department_id,
        action: "mail.distribution_rule_saved",
        targetType: "mail_account",
        targetId: accountId,
        payload: {
          accountEmail: account.email,
          mode,
          assigneeUserId: mode === "assign" ? assigneeUserId : null,
        },
      });
    });

    refresh();
    return { ok: true, message: "分发规则已保存" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 新增一条关键字分发规则 */
export async function addDistributionKeyword(input: {
  accountId: string;
  pattern: string;
  assigneeUserId: string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId);
    const pattern = text(input.pattern);
    const assigneeUserId = text(input.assigneeUserId);
    if (!UUID_PATTERN.test(accountId)) {
      throw new Error("请选择发件邮箱");
    }
    if (!pattern || pattern.length > 120) {
      throw new Error("关键字必填且不超过 120 字");
    }
    if (!UUID_PATTERN.test(assigneeUserId)) {
      throw new Error("请选择分派对象");
    }

    let createdId = "";
    await withUserContext(context, async (client) => {
      const account = await loadAccount(client, context, accountId);
      await requireDistribution(client, context, account);
      await requireAssignee(client, context, assigneeUserId);

      const inserted = await client.query<{ id: string }>(
        `insert into mail_distribution_keywords
           (tenant_id, account_id, pattern, assignee_user_id, created_by)
         values ($1, $2, $3, $4, $5)
         returning id`,
        [context.tenantId, accountId, pattern, assigneeUserId, context.userId],
      );
      createdId = inserted.rows[0]?.id ?? "";

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: account.department_id,
        action: "mail.distribution_keyword_added",
        targetType: "mail_account",
        targetId: accountId,
        payload: { accountEmail: account.email, pattern, assigneeUserId, keywordId: createdId },
      });
    });

    refresh();
    return { ok: true, message: `已添加关键字规则「${pattern}」` };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 启用/停用一条关键字规则 */
export async function toggleDistributionKeyword(input: {
  id: string;
  enabled: boolean;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(input.id);
    if (!UUID_PATTERN.test(id)) {
      throw new Error("关键字规则参数不正确");
    }

    await withUserContext(context, async (client) => {
      const rule = await client.query<{ account_id: string; pattern: string }>(
        `select account_id, pattern
           from mail_distribution_keywords
          where id = $1 and tenant_id = $2`,
        [id, context.tenantId],
      );
      const row = rule.rows[0];
      if (!row) {
        throw new Error("关键字规则不存在或你无权修改");
      }
      const account = await loadAccount(client, context, row.account_id);
      await requireDistribution(client, context, account);

      await client.query(
        `update mail_distribution_keywords
            set enabled = $1
          where id = $2 and tenant_id = $3`,
        [Boolean(input.enabled), id, context.tenantId],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: account.department_id,
        action: "mail.distribution_keyword_toggled",
        targetType: "mail_account",
        targetId: account.id,
        payload: { accountEmail: account.email, keywordId: id, pattern: row.pattern, enabled: Boolean(input.enabled) },
      });
    });

    refresh();
    return { ok: true, message: input.enabled ? "关键字规则已启用" : "关键字规则已停用" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 删除一条关键字规则 */
export async function deleteDistributionKeyword(input: { id: string }): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(input.id);
    if (!UUID_PATTERN.test(id)) {
      throw new Error("关键字规则参数不正确");
    }

    await withUserContext(context, async (client) => {
      const rule = await client.query<{ account_id: string; pattern: string }>(
        `select account_id, pattern
           from mail_distribution_keywords
          where id = $1 and tenant_id = $2`,
        [id, context.tenantId],
      );
      const row = rule.rows[0];
      if (!row) {
        throw new Error("关键字规则不存在或你无权删除");
      }
      const account = await loadAccount(client, context, row.account_id);
      await requireDistribution(client, context, account);

      await client.query("delete from mail_distribution_keywords where id = $1 and tenant_id = $2", [
        id,
        context.tenantId,
      ]);

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: account.department_id,
        action: "mail.distribution_keyword_deleted",
        targetType: "mail_account",
        targetId: account.id,
        payload: { accountEmail: account.email, keywordId: id, pattern: row.pattern },
      });
    });

    refresh();
    return { ok: true, message: "关键字规则已删除" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/* ------------------------------------------------------------------------- */
/* 自动分发的轮流配置                                                        */
/* ------------------------------------------------------------------------- */

const MEMBER_PATTERN = rotationMemberPattern();
const SKIP_PATTERN = rotationSkipPattern();

/** 把邮箱的轮流成员按给定顺序重写创建时间，实现轻量排序 */
async function rewriteRotationOrder(
  client: PoolClient,
  tenantId: string,
  accountId: string,
  orderedIds: string[],
): Promise<void> {
  const base = Date.now() - orderedIds.length * 1000;
  for (let index = 0; index < orderedIds.length; index += 1) {
    await client.query(
      `update mail_distribution_keywords
          set created_at = $1::timestamptz
        where id = $2 and tenant_id = $3 and account_id = $4`,
      [new Date(base + index * 1000).toISOString(), orderedIds[index], tenantId, accountId],
    );
  }
}

/** 把一个成员加入轮流名单 */
export async function addRotationMember(input: {
  accountId: string;
  userId: string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId);
    const userId = text(input.userId);
    if (!UUID_PATTERN.test(accountId)) {
      throw new Error("请选择发件邮箱");
    }
    if (!UUID_PATTERN.test(userId)) {
      throw new Error("请选择要加入轮流的成员");
    }

    await withUserContext(context, async (client) => {
      const account = await loadAccount(client, context, accountId);
      await requireDistribution(client, context, account);
      await requireAssignee(client, context, userId);

      const existing = await client.query<{ id: string }>(
        `select id from mail_distribution_keywords
          where tenant_id = $1 and account_id = $2 and pattern = $3 and assignee_user_id = $4
          limit 1`,
        [context.tenantId, accountId, MEMBER_PATTERN, userId],
      );
      if (existing.rows[0]) {
        throw new Error("该成员已在轮流名单中");
      }

      await client.query(
        `insert into mail_distribution_keywords
           (tenant_id, account_id, pattern, assignee_user_id, enabled, created_by)
         values ($1, $2, $3, $4, true, $5)`,
        [context.tenantId, accountId, MEMBER_PATTERN, userId, context.userId],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: account.department_id,
        action: "mail.distribution_rotation_member_added",
        targetType: "mail_account",
        targetId: accountId,
        payload: { accountEmail: account.email, userId },
      });
    });

    refresh();
    return { ok: true, message: "已加入轮流名单" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 暂停/恢复某个成员的轮流分发 */
export async function toggleRotationMember(input: {
  accountId: string;
  userId: string;
  paused: boolean;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId);
    const userId = text(input.userId);
    if (!UUID_PATTERN.test(accountId) || !UUID_PATTERN.test(userId)) {
      throw new Error("参数不正确");
    }

    await withUserContext(context, async (client) => {
      const account = await loadAccount(client, context, accountId);
      await requireDistribution(client, context, account);

      const updated = await client.query(
        `update mail_distribution_keywords
            set enabled = $1
          where tenant_id = $2 and account_id = $3 and pattern = $4 and assignee_user_id = $5`,
        [!input.paused, context.tenantId, accountId, MEMBER_PATTERN, userId],
      );
      if ((updated.rowCount ?? 0) === 0) {
        throw new Error("该成员不在轮流名单中");
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: account.department_id,
        action: "mail.distribution_rotation_member_toggled",
        targetType: "mail_account",
        targetId: accountId,
        payload: { accountEmail: account.email, userId, paused: Boolean(input.paused) },
      });
    });

    refresh();
    return { ok: true, message: input.paused ? "该成员已暂停轮流分发" : "该成员已恢复轮流分发" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 调整成员在轮流名单中的顺序 */
export async function moveRotationMember(input: {
  accountId: string;
  userId: string;
  direction: "up" | "down";
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId);
    const userId = text(input.userId);
    if (!UUID_PATTERN.test(accountId) || !UUID_PATTERN.test(userId)) {
      throw new Error("参数不正确");
    }

    await withUserContext(context, async (client) => {
      const account = await loadAccount(client, context, accountId);
      await requireDistribution(client, context, account);

      const rows = await client.query<{ id: string; assignee_user_id: string }>(
        `select id, assignee_user_id
           from mail_distribution_keywords
          where tenant_id = $1 and account_id = $2 and pattern = $3
          order by created_at asc`,
        [context.tenantId, accountId, MEMBER_PATTERN],
      );
      const ids = rows.rows.map((row) => row.id);
      const index = rows.rows.findIndex((row) => row.assignee_user_id === userId);
      const target = input.direction === "up" ? index - 1 : index + 1;
      if (index < 0) {
        throw new Error("该成员不在轮流名单中");
      }
      if (target < 0 || target >= ids.length) {
        throw new Error(input.direction === "up" ? "该成员已在最前" : "该成员已在最后");
      }
      [ids[index], ids[target]] = [ids[target], ids[index]];
      await rewriteRotationOrder(client, context.tenantId, accountId, ids);

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: account.department_id,
        action: "mail.distribution_rotation_reordered",
        targetType: "mail_account",
        targetId: accountId,
        payload: { accountEmail: account.email, userId, direction: input.direction },
      });
    });

    refresh();
    return { ok: true, message: "轮流顺序已调整" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 从轮流名单移除成员 */
export async function removeRotationMember(input: {
  accountId: string;
  userId: string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId);
    const userId = text(input.userId);
    if (!UUID_PATTERN.test(accountId) || !UUID_PATTERN.test(userId)) {
      throw new Error("参数不正确");
    }

    await withUserContext(context, async (client) => {
      const account = await loadAccount(client, context, accountId);
      await requireDistribution(client, context, account);

      const removed = await client.query(
        `delete from mail_distribution_keywords
          where tenant_id = $1 and account_id = $2 and pattern = $3 and assignee_user_id = $4`,
        [context.tenantId, accountId, MEMBER_PATTERN, userId],
      );
      if ((removed.rowCount ?? 0) === 0) {
        throw new Error("该成员已不在轮流名单中");
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: account.department_id,
        action: "mail.distribution_rotation_member_removed",
        targetType: "mail_account",
        targetId: accountId,
        payload: { accountEmail: account.email, userId },
      });
    });

    refresh();
    return { ok: true, message: "已从轮流名单移除" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 跳过分发：开启后未命中客户的来信不再自动分派 */
export async function setRotationSkip(input: {
  accountId: string;
  skip: boolean;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId);
    if (!UUID_PATTERN.test(accountId)) {
      throw new Error("请选择发件邮箱");
    }

    await withUserContext(context, async (client) => {
      const account = await loadAccount(client, context, accountId);
      await requireDistribution(client, context, account);

      const updated = await client.query(
        `update mail_distribution_keywords
            set enabled = $1
          where tenant_id = $2 and account_id = $3 and pattern = $4`,
        [Boolean(input.skip), context.tenantId, accountId, SKIP_PATTERN],
      );
      if ((updated.rowCount ?? 0) === 0) {
        // 复用关键字表存储开关；assignee 取当前操作人，仅用于满足非空约束
        await client.query(
          `insert into mail_distribution_keywords
             (tenant_id, account_id, pattern, assignee_user_id, enabled, created_by)
           values ($1, $2, $3, $4, $5, $4)`,
          [context.tenantId, accountId, SKIP_PATTERN, context.userId, Boolean(input.skip)],
        );
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: account.department_id,
        action: "mail.distribution_skip_toggled",
        targetType: "mail_account",
        targetId: accountId,
        payload: { accountEmail: account.email, skip: Boolean(input.skip) },
      });
    });

    refresh();
    return { ok: true, message: input.skip ? "已开启跳过分发" : "已关闭跳过分发" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 人工分发：把选中的来信分派给指定成员 */
export async function distributeMails(input: {
  messageIds: string[];
  assigneeUserId: string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const ids = Array.isArray(input.messageIds)
      ? [...new Set(input.messageIds.filter((id) => UUID_PATTERN.test(id)))].slice(0, 100)
      : [];
    if (ids.length === 0) {
      throw new Error("请选择要分发的邮件");
    }
    const assigneeUserId = text(input.assigneeUserId);
    if (!UUID_PATTERN.test(assigneeUserId)) {
      throw new Error("请选择分派对象");
    }

    let affected = 0;
    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "mail:distribute", {
        kind: "department",
        departmentId: context.activeDepartmentId ?? null,
      });
      await requireAssignee(client, context, assigneeUserId);

      const { rows } = await client.query<{ affected: number }>(
        "select app.distribute_mail_messages($1::uuid[], $2) as affected",
        [ids, assigneeUserId],
      );
      affected = rows[0]?.affected ?? 0;

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "mail.distributed",
        targetType: "mail_message",
        targetId: ids[0] ?? null,
        payload: { count: affected, requested: ids.length, assigneeUserId },
      });
    });

    refresh();
    return affected > 0
      ? { ok: true, message: `已分发 ${affected} 封邮件` }
      : { ok: false, message: "没有可分发的邮件（可能已被分派或你无权操作）" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}
