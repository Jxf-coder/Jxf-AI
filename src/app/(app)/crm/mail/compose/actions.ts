"use server";

import { headers } from "next/headers";

import { requireSession } from "@/lib/auth/session";
import { composeAccountScopeSql } from "@/lib/crm/account-scope";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";

export interface RecipientSuggestion {
  email: string;
  name: string;
}

/** 写邮件侧边栏：搜索命中的客户候选 */
export interface ComposeAccountCandidate {
  id: string;
  code: string;
  name: string;
  /** 该客户可用的邮箱（客户档案邮箱 + 联系人邮箱，去重后最多 3 条） */
  emails: { email: string; name: string }[];
  contactCount: number;
}

/** 写邮件侧边栏：客户档案下的单个联系方式 */
export interface ComposeAccountContact {
  id: string;
  name: string;
  jobTitle: string;
  email: string;
  /** 手机 / 座机合并展示，空值为 "" */
  phone: string;
  isPrimary: boolean;
}

export interface ComposeAccountMethods {
  account: { id: string; code: string; name: string; email: string; phone: string };
  contacts: ComposeAccountContact[];
}

/**
 * 写邮件侧边栏的客户范围（严格私域）：
 * 仅「本人负责的私海客户」+「明确共享给我的客户」；
 * 公海未领用、其他同事私海未授权、已归档/已合并的客户一律不返回。
 * 该条件直接写在 SQL 里，不依赖前端隐藏。
 */

/**
 * 收件人输入联想：按姓名或邮箱在客户联系人与客户档案里查，最多 8 条。
 * 只返回邮箱与姓名，不回传其他客户信息。
 */
export async function searchMailRecipients(input: {
  keyword: string;
}): Promise<{ ok: true; items: RecipientSuggestion[] } | { ok: false; message: string }> {
  try {
    const keyword = (typeof input.keyword === "string" ? input.keyword : "").trim();
    if (keyword.length < 1) {
      return { ok: true, items: [] };
    }
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const pattern = `%${keyword.replace(/[%_]/g, "")}%`;

    const items = await withUserContext(context, async (client) => {
      const contacts = await client.query<{ email: string; name: string | null }>(
        `select distinct on (lower(c.email)) lower(c.email) as email, c.name
           from crm_contacts c
          where c.tenant_id = $1
            and c.email is not null and c.email <> ''
            and (c.name ilike $2 or c.email ilike $2)
          order by lower(c.email), c.created_at desc
          limit 6`,
        [context.tenantId, pattern],
      );
      const accounts = await client.query<{ email: string; name: string }>(
        `select distinct on (lower(a.email)) lower(a.email) as email, a.name
           from crm_accounts a
          where a.tenant_id = $1
            and a.archived_at is null
            and a.email is not null and a.email <> ''
            and (a.name ilike $2 or a.email ilike $2)
          order by lower(a.email), a.created_at desc
          limit 4`,
        [context.tenantId, pattern],
      );

      const merged: RecipientSuggestion[] = [];
      const seen = new Set<string>();
      for (const row of [...contacts.rows, ...accounts.rows]) {
        const email = (row.email ?? "").trim();
        if (!email || seen.has(email)) {
          continue;
        }
        seen.add(email);
        merged.push({ email, name: (row.name ?? "").trim() });
      }
      return merged.slice(0, 8);
    });

    return { ok: true, items };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "收件人联想失败",
    };
  }
}

/**
 * 写邮件侧边栏：按客户名称 / 邮箱 / 客户编号检索客户档案。
 *
 * L1 可检索当前租户全部在用客户（含公海与同事私海）；
 * 其他等级仅返回本人私海与共享客户，公海未领用、他人未授权私海不会出现。
 */
export async function searchComposeAccounts(input: {
  keyword: string;
}): Promise<{ ok: true; items: ComposeAccountCandidate[] } | { ok: false; message: string }> {
  try {
    const keyword = (typeof input.keyword === "string" ? input.keyword : "").trim();
    if (keyword.length < 1) {
      return { ok: true, items: [] };
    }
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const pattern = `%${keyword.replace(/[%_\\]/g, "")}%`;

    const items = await withUserContext(context, async (client) => {
      // 同一事务连接上严格顺序 await
      const accounts = await client.query<{
        id: string;
        code: string;
        name: string;
        email: string | null;
      }>(
        `select a.id, a.code, a.name, a.email
           from crm_accounts a
          where ${composeAccountScopeSql("a", "$1", context.accessLevel)}
            and (
              a.name ilike $2
              or a.code ilike $2
              or coalesce(a.email, '') ilike $2
              or exists (
                select 1 from crm_contacts c
                 where c.account_id = a.id
                   and (c.name ilike $2 or coalesce(c.email, '') ilike $2)
              )
            )
          order by a.updated_at desc
          limit 8`,
        [context.tenantId, pattern],
      );

      const ids = accounts.rows.map((row) => row.id);
      const contactEmails = ids.length
        ? await client.query<{ account_id: string; email: string; name: string | null }>(
            `select c.account_id, lower(c.email) as email, c.name
               from crm_contacts c
              where c.account_id = any($1::uuid[])
                and c.email is not null and c.email <> ''
              order by c.is_primary desc, c.created_at asc`,
            [ids],
          )
        : { rows: [] as { account_id: string; email: string; name: string | null }[] };

      const byAccount = new Map<string, { email: string; name: string }[]>();
      for (const row of contactEmails.rows) {
        const list = byAccount.get(row.account_id) ?? [];
        if (!list.some((item) => item.email === row.email)) {
          list.push({ email: row.email, name: (row.name ?? "").trim() });
        }
        byAccount.set(row.account_id, list);
      }

      return accounts.rows.map<ComposeAccountCandidate>((row) => {
        const emails: { email: string; name: string }[] = [];
        const accountEmail = (row.email ?? "").trim().toLowerCase();
        if (accountEmail) {
          emails.push({ email: accountEmail, name: row.name });
        }
        for (const item of byAccount.get(row.id) ?? []) {
          if (!emails.some((entry) => entry.email === item.email)) {
            emails.push(item);
          }
        }
        return {
          id: row.id,
          code: row.code,
          name: row.name,
          emails: emails.slice(0, 3),
          contactCount: byAccount.get(row.id)?.length ?? 0,
        };
      });
    });

    return { ok: true, items };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "客户检索失败",
    };
  }
}

/**
 * 写邮件侧边栏：按 accountId 读取客户档案下的全部联系方式。
 *
 * 无权限（L1 之外访问公海未领用 / 他人私海未共享 / 不存在 / 已归档）时返回 data=null，
 * 前端降级为「该客户不在可操作范围」，不报错也不泄露信息。
 */
export async function loadComposeAccountMethods(input: {
  accountId: string;
}): Promise<{ ok: true; data: ComposeAccountMethods | null } | { ok: false; message: string }> {
  try {
    const accountId = (typeof input.accountId === "string" ? input.accountId : "").trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(accountId)) {
      return { ok: true, data: null };
    }
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const data = await withUserContext(context, async (client) => {
      // 同一事务连接上严格顺序 await
      const account = await client.query<{
        id: string;
        code: string;
        name: string;
        email: string | null;
        phone: string | null;
      }>(
        `select a.id, a.code, a.name, a.email, a.phone
           from crm_accounts a
          where a.id = $2
            and ${composeAccountScopeSql("a", "$1", context.accessLevel)}`,
        [context.tenantId, accountId],
      );
      const accountRow = account.rows[0];
      if (!accountRow) {
        return null;
      }

      const contacts = await client.query<{
        id: string;
        name: string;
        job_title: string | null;
        email: string | null;
        mobile: string | null;
        phone: string | null;
        is_primary: boolean;
      }>(
        `select c.id, c.name, c.job_title, c.email, c.mobile, c.phone, c.is_primary
           from crm_contacts c
          where c.account_id = $1
          order by c.is_primary desc, c.created_at asc
          limit 100`,
        [accountRow.id],
      );

      return {
        account: {
          id: accountRow.id,
          code: accountRow.code,
          name: accountRow.name,
          email: (accountRow.email ?? "").trim(),
          phone: (accountRow.phone ?? "").trim(),
        },
        contacts: contacts.rows.map((row) => ({
          id: row.id,
          name: row.name,
          jobTitle: (row.job_title ?? "").trim(),
          email: (row.email ?? "").trim().toLowerCase(),
          phone: [(row.mobile ?? "").trim(), (row.phone ?? "").trim()].filter(Boolean).join(" / "),
          isPrimary: row.is_primary,
        })),
      } satisfies ComposeAccountMethods;
    });

    return { ok: true, data };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "读取客户联系方式失败",
    };
  }
}
