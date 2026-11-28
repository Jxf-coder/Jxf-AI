"use server";

import { headers } from "next/headers";

import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";

/** 联系记录单页上限 */
const PAGE_SIZE = 30;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface InteractionLogRow {
  id: string;
  purpose: string;
  direction: string;
  channel: string;
  occurredAt: string;
  nextFollowAt: string | null;
  subject: string;
  content: string;
  status: string;
  isOpportunity: boolean;
  interestedProducts: string;
  category: string;
  contactId: string;
  contactName: string;
  ownerName: string;
  mailMessageId: string;
}

export type LoadInteractionsResult =
  | { ok: true; rows: InteractionLogRow[]; total: number; page: number; pageSize: number }
  | { ok: false; message: string };

interface InteractionQueryRow {
  id: string;
  purpose: string | null;
  direction: string;
  channel: string;
  occurred_at: Date;
  next_follow_at: Date | null;
  subject: string | null;
  content: string | null;
  status: string;
  is_opportunity: boolean;
  interested_products: string | null;
  category: string | null;
  contact_id: string | null;
  contact_name: string | null;
  owner_name: string | null;
  mail_message_id: string | null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function pick(value: unknown, allowed: string[]): string {
  const normalized = text(value);
  return allowed.includes(normalized) ? normalized : "";
}

/**
 * 联系记录分页查询（服务端筛选 + 每页 30 条）。
 * 筛选与翻页共用同一契约，客户端点击页签时异步加载，不刷新整页。
 */
export async function loadAccountInteractions(input: {
  accountId: string;
  page?: number;
  direction?: string;
  kind?: string;
  purpose?: string;
  status?: string;
  opportunity?: string;
  query?: string;
}): Promise<LoadInteractionsResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId);
    if (!UUID_PATTERN.test(accountId)) {
      throw new Error("客户标识格式不正确");
    }
    const requestedPage = Math.max(1, Math.floor(Number(input.page) || 1));
    const direction = pick(input.direction, ["in", "out", "internal"]);
    const kind = pick(input.kind, ["mail", "other"]);
    const purpose = text(input.purpose).slice(0, 40);
    const status = pick(input.status, ["followed", "pending"]);
    const opportunity = pick(input.opportunity, ["yes", "no"]);
    const keyword = text(input.query).slice(0, 100);

    const data = await withUserContext(context, async (client) => {
      const account = await client.query<{
        department_id: string;
        owner_user_id: string | null;
      }>("select department_id, owner_user_id from crm_accounts where id = $1 and archived_at is null", [
        accountId,
      ]);
      const accountRow = account.rows[0];
      if (!accountRow) {
        throw new Error("客户不存在或你无权查看");
      }
      await requireContextPermission(client, context, "crm:read", {
        kind: "crm_account",
        id: accountId,
        departmentId: accountRow.department_id,
        ownerUserId: accountRow.owner_user_id,
      });

      const conditions: string[] = ["i.account_id = $1"];
      const params: unknown[] = [accountId];
      if (direction) {
        params.push(direction);
        conditions.push(`i.direction = $${params.length}`);
      }
      if (kind === "mail") {
        conditions.push("i.channel = 'mail'");
      } else if (kind === "other") {
        conditions.push("i.channel <> 'mail'");
      }
      if (purpose) {
        params.push(purpose);
        conditions.push(`i.purpose = $${params.length}`);
      }
      if (status) {
        params.push(status);
        conditions.push(`i.status = $${params.length}`);
      }
      if (opportunity) {
        conditions.push(opportunity === "yes" ? "i.is_opportunity" : "not i.is_opportunity");
      }
      if (keyword) {
        params.push(`%${keyword}%`);
        conditions.push(
          `(i.subject ilike $${params.length} or coalesce(i.content, '') ilike $${params.length} or coalesce(c.name, '') ilike $${params.length})`,
        );
      }
      const whereSql = conditions.join(" and ");

      const totalResult = await client.query<{ total: string }>(
        `select count(*)::text as total
           from crm_interactions i
           left join crm_contacts c on c.id = i.contact_id
          where ${whereSql}`,
        params,
      );
      const total = Number(totalResult.rows[0]?.total ?? 0);
      const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      const page = Math.min(requestedPage, totalPages);
      const offset = (page - 1) * PAGE_SIZE;

      const rows = await client.query<InteractionQueryRow>(
        `select i.id, i.purpose, i.direction, i.channel, i.occurred_at, i.next_follow_at,
                i.subject, i.content, i.status, i.is_opportunity, i.interested_products,
                i.category, i.contact_id, i.mail_message_id,
                c.name as contact_name, u.name as owner_name
           from crm_interactions i
           left join crm_contacts c on c.id = i.contact_id
           left join users u on u.id = i.owner_user_id
          where ${whereSql}
          order by i.occurred_at desc, i.created_at desc, i.id desc
          limit ${PAGE_SIZE} offset ${offset}`,
        params,
      );

      return { total, page, rows: rows.rows };
    });

    return {
      ok: true,
      page: data.page,
      pageSize: PAGE_SIZE,
      total: data.total,
      rows: data.rows.map((row) => ({
        id: row.id,
        purpose: row.purpose ?? "",
        direction: row.direction,
        channel: row.channel,
        occurredAt: row.occurred_at.toISOString(),
        nextFollowAt: row.next_follow_at ? row.next_follow_at.toISOString() : null,
        subject: row.subject ?? "",
        content: row.content ?? "",
        status: row.status,
        isOpportunity: Boolean(row.is_opportunity),
        interestedProducts: row.interested_products ?? "",
        category: row.category ?? "",
        contactId: row.contact_id ?? "",
        contactName: row.contact_name ?? "",
        ownerName: row.owner_name ?? "",
        mailMessageId: row.mail_message_id ?? "",
      })),
    };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}
