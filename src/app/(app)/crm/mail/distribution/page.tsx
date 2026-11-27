import { headers } from "next/headers";

import { pageSubtitle, pageTitle, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import {
  isReservedDistributionPattern,
  rotationMemberPattern,
  rotationSkipPattern,
} from "@/lib/mail/distribution";
import type {
  MailDistributionKeywordItem,
  MailDistributionMessageItem,
  MailDistributionRuleItem,
} from "@/lib/mail/types";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { MailDistributionClient } from "./MailDistributionClient";
import { EmptyState } from "@/components/knowledge/EmptyState";

export const dynamic = "force-dynamic";

/** 单页最多展示的收件箱来信数，足够覆盖近期分发操作 */
const MESSAGE_LIMIT = 200;

interface AccountQueryRow {
  id: string;
  email: string;
  display_name: string | null;
  can_manage: boolean;
}

interface RuleQueryRow {
  account_id: string;
  mode: string;
  assignee_user_id: string | null;
  assignee_name: string | null;
}

interface KeywordQueryRow {
  id: string;
  account_id: string;
  pattern: string;
  assignee_user_id: string;
  assignee_name: string | null;
  enabled: boolean;
  created_at: Date;
}

interface MemberQueryRow {
  id: string;
  name: string | null;
  department_name: string;
}

interface MessageQueryRow {
  id: string;
  account_id: string;
  account_email: string;
  from_addr: string | null;
  to_addrs: string[] | null;
  cc_addrs: string[] | null;
  subject: string | null;
  snippet: string | null;
  received_at: Date;
  is_read: boolean;
  has_attachments: boolean;
  distributed_to: string | null;
  distributed_name: string | null;
  crm_account_name: string | null;
  crm_account_code: string | null;
}

function normalizeMode(value: string): MailDistributionRuleItem["mode"] {
  return value === "auto" || value === "assign" || value === "keyword" ? value : "manual";
}

export default async function CrmMailDistributionPage() {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有有效任用，无法使用邮件分发。</EmptyState>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    const canManage = permissions.grants.has("mail:account_manage");
    const canDistribute = permissions.grants.has("mail:distribute");
    // 分发页只服务于规则配置与人工分派；仅可读邮件的成员在邮件中心即可查看来信
    if (!canManage && !canDistribute) {
      return null;
    }

    // 同一个事务连接上不能并发执行查询，这里按顺序串行读取
    const accounts = await client.query<AccountQueryRow>(
      `select a.id, a.email, a.display_name,
              app.can_manage_mail_account(a.id) as can_manage
         from mail_accounts a
        where a.tenant_id = $1
        order by a.created_at`,
      [context.tenantId],
    );

    const rules = await client.query<RuleQueryRow>(
      `select r.account_id, r.mode, r.assignee_user_id, u.name as assignee_name
         from mail_distribution_rules r
         left join users u on u.id = r.assignee_user_id
        where r.tenant_id = $1`,
      [context.tenantId],
    );

    const keywords = await client.query<KeywordQueryRow>(
      `select k.id, k.account_id, k.pattern, k.assignee_user_id,
              u.name as assignee_name, k.enabled, k.created_at
         from mail_distribution_keywords k
         left join users u on u.id = k.assignee_user_id
        where k.tenant_id = $1
        order by k.created_at`,
      [context.tenantId],
    );

    const members = canManage || canDistribute
      ? await client.query<MemberQueryRow>(
          `select u.id, u.name, d.name as department_name
             from memberships m
             join users u on u.id = m.user_id
             join departments d on d.id = m.department_id
            where m.tenant_id = $1
              and m.status = 'active'
              and u.status = 'active'
            order by d.name, u.name nulls last`,
          [context.tenantId],
        )
      : { rows: [] as MemberQueryRow[] };

    const messages = await client.query<MessageQueryRow>(
      `select m.id, m.account_id, a.email as account_email,
              m.from_addr, m.to_addrs, m.cc_addrs, m.subject,
              left(coalesce(m.body_text, ''), 200) as snippet,
              coalesce(m.received_at, m.created_at) as received_at,
              m.is_read, m.has_attachments,
              m.distributed_to, du.name as distributed_name,
              ca.name as crm_account_name, ca.code as crm_account_code
         from mail_messages m
         join mail_accounts a on a.id = m.account_id
         left join users du on du.id = m.distributed_to
         left join crm_accounts ca on ca.id = m.crm_account_id
        where m.tenant_id = $1
          and m.direction = 'in'
          and m.folder = 'inbox'
        order by coalesce(m.received_at, m.created_at) desc
        limit $2`,
      [context.tenantId, MESSAGE_LIMIT],
    );

    return {
      canManage,
      canDistribute,
      accounts: accounts.rows,
      rules: rules.rows,
      keywords: keywords.rows,
      members: members.rows,
      messages: messages.rows,
    };
  });

  if (!data) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有邮件分发权限，请联系上级管理员授予「邮件分发」权限。</EmptyState>
      </section>
    );
  }

  const accountOptions = data.accounts.map((row) => ({
    id: row.id,
    email: row.email,
    displayName: row.display_name ?? "",
    canManage: Boolean(row.can_manage),
  }));

  const ruleItems: MailDistributionRuleItem[] = data.rules.map((row) => ({
    accountId: row.account_id,
    mode: normalizeMode(row.mode),
    assigneeUserId: row.assignee_user_id ?? "",
    assigneeName: row.assignee_name?.trim() || "",
  }));

  const keywordItems: MailDistributionKeywordItem[] = data.keywords
    .filter((row) => !isReservedDistributionPattern(row.pattern))
    .map((row) => ({
      id: row.id,
      accountId: row.account_id,
      pattern: row.pattern,
      assigneeUserId: row.assignee_user_id,
      assigneeName: row.assignee_name?.trim() || "已离职成员",
      enabled: Boolean(row.enabled),
      createdAt: row.created_at.toISOString(),
    }));

  // 轮流配置复用关键字表存储，页面按保留前缀拆分出来
  const rotationMembers = data.keywords
    .filter((row) => row.pattern === rotationMemberPattern())
    .map((row) => ({
      accountId: row.account_id,
      userId: row.assignee_user_id,
      name: row.assignee_name?.trim() || "已离职成员",
      paused: !row.enabled,
    }));

  const rotationSkipAccounts = data.keywords
    .filter((row) => row.pattern === rotationSkipPattern() && row.enabled)
    .map((row) => row.account_id);

  const messageItems: MailDistributionMessageItem[] = data.messages.map((row) => ({
    id: row.id,
    accountId: row.account_id,
    accountEmail: row.account_email,
    fromAddr: row.from_addr ?? "",
    toAddrs: row.to_addrs ?? [],
    ccAddrs: row.cc_addrs ?? [],
    subject: row.subject?.trim() || "(无主题)",
    snippet: (row.snippet ?? "").replace(/\s+/g, " ").trim(),
    receivedAt: row.received_at.toISOString(),
    isRead: Boolean(row.is_read),
    hasAttachments: Boolean(row.has_attachments),
    distributedTo: row.distributed_to,
    distributedName: row.distributed_name?.trim() || "",
    crmAccountName: row.crm_account_name?.trim() || "",
    crmAccountCode: row.crm_account_code ?? "",
  }));

  return (
    <section className={pageWrap}>
      <div>
        <h1 className={pageTitle}>邮件分发</h1>
        <p className={pageSubtitle}>
          把收件箱里的来信分派给业务员；可按邮箱配置自动、指定人员或关键字规则，也可逐封手动分发。
          分发只改变「分派人」，不影响客户归属与邮件归档。
        </p>
      </div>

      <MailDistributionClient
        accounts={accountOptions}
        rules={ruleItems}
        keywords={keywordItems}
        members={data.members.map((row) => ({
          id: row.id,
          name: row.name?.trim() || "未命名成员",
          departmentName: row.department_name,
        }))}
        rotationMembers={rotationMembers}
        rotationSkipAccounts={rotationSkipAccounts}
        messages={messageItems}
        canDistribute={data.canDistribute || data.canManage}
      />
    </section>
  );
}
