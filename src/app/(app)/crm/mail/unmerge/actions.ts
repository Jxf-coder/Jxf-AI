"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { resolveContextPermissions } from "@/lib/permissions/server";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** 单次撤销最多处理的邮件数，避免误操作一次清空整个邮箱 */
const MAX_MESSAGES = 5000;

export interface UnmergePreview {
  address: string;
  messages: number;
  interactions: number;
  distributions: number;
  reset: number;
  /** 当前数据模型不存在内部抄送派生邮件，固定 0 并在结果里说明 */
  ccDerived: number;
  notes: string[];
}

type ActionResult<T> = { ok: true; data: T } | { ok: false; message: string };

function normalizeAddress(raw: string): string {
  const value = raw.trim().toLowerCase();
  if (!value) {
    throw new Error("请填写邮件地址");
  }
  if (value.length > 320 || !EMAIL_PATTERN.test(value)) {
    throw new Error("邮件地址格式不正确");
  }
  return value;
}

/**
 * 与地址相关的邮件：发件人、收件人、抄送、密送任一命中，
 * 且当前用户对该邮箱有管理权限（L1 / 邮箱负责人 / 本部门 L2 / manage 共享）。
 */
const MATCH_SQL = `
  m.tenant_id = $1
  and app.can_manage_mail_account(m.account_id)
  and (
    lower(coalesce(m.from_addr, '')) = $2
    or exists (select 1 from unnest(coalesce(m.to_addrs, '{}'::text[])) as a where lower(a) = $2)
    or exists (select 1 from unnest(coalesce(m.cc_addrs, '{}'::text[])) as a where lower(a) = $2)
    or exists (select 1 from unnest(coalesce(m.bcc_addrs, '{}'::text[])) as a where lower(a) = $2)
  )
`;

async function requireMailContext() {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);
  const allowed = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    return permissions.grants.has("mail:account_read") || permissions.grants.has("mail:account_manage");
  });
  if (!allowed) {
    throw new Error("当前账号没有邮件权限");
  }
  return context;
}

/** 撤销前预览：只统计当前用户有权管理的范围 */
export async function previewMailUnmerge(input: { address: string }): Promise<ActionResult<UnmergePreview>> {
  try {
    const address = normalizeAddress(input.address);
    const context = await requireMailContext();

    const data = await withUserContext(context, async (client) => {
      const counts = await client.query<{
        messages: number;
        distributions: number;
        reset: number;
      }>(
        `select count(*)::int as messages,
                count(*) filter (where m.distributed_to is not null)::int as distributions,
                count(*) filter (
                  where m.crm_account_id is not null or m.crm_contact_id is not null
                     or m.claimed_at is not null or m.claimed_by is not null
                )::int as reset
           from mail_messages m
          where ${MATCH_SQL}`,
        [context.tenantId, address],
      );

      const interactions = await client.query<{ interactions: number }>(
        `select count(*)::int as interactions
           from crm_interactions i
          where i.tenant_id = $1
            and i.mail_message_id is not null
            and i.mail_message_id in (
              select m.id from mail_messages m where ${MATCH_SQL}
            )`,
        [context.tenantId, address],
      );

      return {
        messages: counts.rows[0]?.messages ?? 0,
        distributions: counts.rows[0]?.distributions ?? 0,
        reset: counts.rows[0]?.reset ?? 0,
        interactions: interactions.rows[0]?.interactions ?? 0,
      };
    });

    return {
      ok: true,
      data: {
        address,
        ...data,
        ccDerived: 0,
        notes: ["当前数据模型没有内部抄送派生邮件，第 3 项固定为 0 条，不做任何删除。"],
      },
    };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 执行撤销：删联系记录 → 清除分发关系 → 恢复陌生状态，全部在单事务内 */
export async function executeMailUnmerge(input: {
  address: string;
}): Promise<ActionResult<UnmergePreview & { skippedCc: number }>> {
  try {
    const address = normalizeAddress(input.address);
    const context = await requireMailContext();

    const result = await withUserContext(context, async (client) => {
      // 撤销会清理客户联系记录，必须有客户写权限（L1/L2 本部门/L3 本人）
      const permissions = await resolveContextPermissions(client, context);
      if (!permissions.grants.has("crm:write")) {
        throw new Error("当前账号没有客户联系记录写权限，无法撤销归并");
      }

      const idsResult = await client.query<{ id: string }>(
        `select m.id
           from mail_messages m
          where ${MATCH_SQL}
          order by m.created_at desc
          limit $3`,
        [context.tenantId, address, MAX_MESSAGES],
      );
      const ids = idsResult.rows.map((row) => row.id);
      if (ids.length === 0) {
        throw new Error("该邮件地址没有可撤销的归并记录");
      }

      let interactions = 0;
      let distributions = 0;
      let reset = 0;

      if (ids.length > 0) {
        // 先删联系记录：crm_interactions 依赖 mail_message_id，先解绑后无法再定位
        const deleted = await client.query(
          `delete from crm_interactions
            where tenant_id = $1 and mail_message_id = any($2::uuid[])
            returning id`,
          [context.tenantId, ids],
        );
        interactions = deleted.rowCount ?? 0;

        // 解除分管/分发关系（邮件分发三列）
        const clearedDistribution = await client.query(
          `update mail_messages
              set distributed_to = null, distributed_at = null, distributed_by = null
            where tenant_id = $1 and id = any($2::uuid[]) and distributed_to is not null`,
          [context.tenantId, ids],
        );
        distributions = clearedDistribution.rowCount ?? 0;

        // 恢复为陌生/未归并：清空 CRM 关联与认领信息，folder 与正文保持不变
        const clearedClaim = await client.query(
          `update mail_messages
              set crm_account_id = null, crm_contact_id = null,
                  claimed_at = null, claimed_by = null
            where tenant_id = $1 and id = any($2::uuid[])
              and (crm_account_id is not null or crm_contact_id is not null
                   or claimed_at is not null or claimed_by is not null)`,
          [context.tenantId, ids],
        );
        reset = clearedClaim.rowCount ?? 0;
      }

      // audit_events.target_id 是 uuid，邮箱地址只能放 payload，否则插入会类型失败
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "mail.unmerged",
        targetType: "mail_address",
        payload: {
          address,
          result: "success",
          messages: ids.length,
          interactions,
          distributions,
          reset,
          ccDerived: 0,
        },
      });

      return { messages: ids.length, interactions, distributions, reset };
    });

    revalidatePath("/crm/mail");
    revalidatePath("/crm/mail/unmerge");
    return {
      ok: true,
      data: {
        address,
        ...result,
        ccDerived: 0,
        skippedCc: 0,
        notes: [
          "已按当前权限范围完成撤销；未命中或无权限的数据保持不变。",
          "当前数据模型没有内部抄送派生邮件，第 3 项跳过 0 条。",
        ],
      },
    };
  } catch (error) {
    log("warn", "mail_unmerge_failed", { error: errorMessage(error) });
    return { ok: false, message: toPermissionMessage(error) };
  }
}
