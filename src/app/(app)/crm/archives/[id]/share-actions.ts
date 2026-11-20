"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { toPermissionMessage } from "@/lib/permissions/guard";

type ActionResult = { ok: true; message: string } | { ok: false; message: string };

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 客户档案详情页的「只读共享」：
 * L1 或该客户当前负责人可以把客户以 read 能力共享给同租户的有效成员。
 * write / manage 仍由权限中心的 protected:permission_grant 控制。
 */
export async function shareAccountRead(input: {
  accountId: string;
  granteeUserId: string;
  validUntil?: string;
  reason?: string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId);
    const granteeUserId = text(input.granteeUserId);
    const validUntil = text(input.validUntil);
    const reason = text(input.reason);
    if (!accountId || !granteeUserId) {
      throw new Error("请选择共享给谁");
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

    await withUserContext(context, async (client) => {
      const account = await client.query<{
        name: string;
        department_id: string;
        owner_user_id: string | null;
      }>(
        `select name, department_id, owner_user_id
           from crm_accounts
          where id = $1 and archived_at is null`,
        [accountId],
      );
      const target = account.rows[0];
      if (!target) {
        throw new Error("客户不存在或你无权访问");
      }
      if (context.accessLevel !== "L1" && target.owner_user_id !== context.userId) {
        throw new Error("只有 L1 或该客户负责人可以共享此客户");
      }
      if (granteeUserId === context.userId) {
        throw new Error("不能共享给自己");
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
           values ($1, 'crm_account', $2, $3, 'read', now(), $4::timestamptz, $5, $6)`,
          [
            context.tenantId,
            accountId,
            granteeUserId,
            validUntil || null,
            context.userId,
            reason || null,
          ],
        );
      } catch (error) {
        if ((error as { code?: string }).code === "23505") {
          throw new Error("该成员已拥有此客户的只读共享");
        }
        throw error;
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: target.department_id,
        action: "permission.resource_shared",
        targetType: "crm_account",
        targetId: accountId,
        payload: {
          accountName: target.name,
          granteeUserId,
          granteeName: grantee.rows[0]?.name ?? null,
          capability: "read",
          validUntil: validUntil || null,
          reason,
          source: "crm_archive_detail",
        },
      });
    });

    revalidatePath(`/crm/archives/${accountId}`);
    return { ok: true, message: "已共享，被共享人可查看该客户档案" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 撤销详情页建立的只读共享；只允许撤销 read 能力，高级授权仍回权限中心处理 */
export async function unshareAccountRead(input: {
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
      const account = await client.query<{ department_id: string; owner_user_id: string | null }>(
        "select department_id, owner_user_id from crm_accounts where id = $1",
        [accountId],
      );
      const target = account.rows[0];
      if (!target) {
        throw new Error("客户不存在或你无权访问");
      }
      if (context.accessLevel !== "L1" && target.owner_user_id !== context.userId) {
        throw new Error("只有 L1 或该客户负责人可以撤销共享");
      }

      const share = await client.query<{ grantee_user_id: string; capability: string }>(
        `select grantee_user_id, capability
           from resource_shares
          where id = $1
            and tenant_id = $2
            and resource_type = 'crm_account'
            and resource_id = $3`,
        [shareId, context.tenantId, accountId],
      );
      const row = share.rows[0];
      if (!row) {
        throw new Error("共享记录不存在");
      }
      if (row.capability !== "read") {
        throw new Error("只能撤销只读共享，其他能力请前往权限中心");
      }

      await client.query("delete from resource_shares where id = $1 and tenant_id = $2", [
        shareId,
        context.tenantId,
      ]);

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: target.department_id,
        action: "permission.resource_unshared",
        targetType: "crm_account",
        targetId: accountId,
        payload: {
          granteeUserId: row.grantee_user_id,
          capability: row.capability,
          source: "crm_archive_detail",
        },
      });
    });

    revalidatePath(`/crm/archives/${accountId}`);
    return { ok: true, message: "已撤销共享" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}
