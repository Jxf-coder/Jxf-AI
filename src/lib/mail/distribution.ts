/**
 * 邮件分发的规则读取与判定。
 *
 * 分派优先级（收信同步与邮件分发页共用）：
 * 1. 命中已有客户档案时，一律交给该客户档案**当前**的负责人，不参与轮流或指定人员覆盖；
 * 2. 未命中客户时，才进入四种模式：
 *    - manual  不自动分派；
 *    - assign  该邮箱所有来信交给固定成员；
 *    - keyword 主题或正文命中关键字时交给规则指定成员（按创建顺序取第一条）；
 *    - auto    按轮流成员顺序循环分派，可跳过被暂停的成员或整体跳过分发。
 *
 * 轮流配置复用 mail_distribution_keywords 存储，用保留前缀与真实关键字行隔离：
 *   __rr:member  一个成员一行，enabled = 未暂停，created_at = 轮流顺序
 *   __rr:skip    跳过分发开关，enabled = 是否跳过
 * 因此不需要新增表或修改 RLS；查询与界面对这些行做前缀过滤。
 */

import type { PoolClient } from "pg";

import type { MailDistributionMode } from "./types";

export type { MailDistributionMode };

const ROTATION_PREFIX = "__rr:";
const ROTATION_MEMBER = "__rr:member";
const ROTATION_SKIP = "__rr:skip";

export interface MailDistributionKeyword {
  id: string;
  pattern: string;
  assigneeUserId: string;
  enabled: boolean;
}

export interface MailRotationMember {
  userId: string;
  paused: boolean;
}

export interface MailDistributionRule {
  mode: MailDistributionMode;
  assigneeUserId: string | null;
  keywords: MailDistributionKeyword[];
  /** 轮流成员（按顺序）；未配置时为空数组 */
  rotation: MailRotationMember[];
  /** 跳过分发：开启后未命中客户的来信不再自动分派 */
  skip: boolean;
}

export function isReservedDistributionPattern(pattern: string): boolean {
  return pattern.startsWith(ROTATION_PREFIX);
}

export function rotationMemberPattern(): string {
  return ROTATION_MEMBER;
}

export function rotationSkipPattern(): string {
  return ROTATION_SKIP;
}

function normalizeMode(value: string | null | undefined): MailDistributionMode {
  return value === "auto" || value === "assign" || value === "keyword" ? value : "manual";
}

/** 读取某个邮箱的分发规则；未配置时返回 null，按手动分发处理 */
export async function loadDistributionRule(
  client: PoolClient,
  tenantId: string,
  accountId: string,
): Promise<MailDistributionRule | null> {
  const rule = await client.query<{ mode: string; assignee_user_id: string | null }>(
    `select mode, assignee_user_id
       from mail_distribution_rules
      where tenant_id = $1 and account_id = $2`,
    [tenantId, accountId],
  );
  const row = rule.rows[0];
  if (!row) {
    return null;
  }

  const keywords = await client.query<{
    id: string;
    pattern: string;
    assignee_user_id: string;
    enabled: boolean;
  }>(
    `select id, pattern, assignee_user_id, enabled
       from mail_distribution_keywords
      where tenant_id = $1 and account_id = $2
      order by created_at asc`,
    [tenantId, accountId],
  );

  const rotation: MailRotationMember[] = [];
  let skip = false;
  const realKeywords: MailDistributionKeyword[] = [];
  for (const item of keywords.rows) {
    if (item.pattern === ROTATION_MEMBER) {
      rotation.push({ userId: item.assignee_user_id, paused: !item.enabled });
      continue;
    }
    if (item.pattern === ROTATION_SKIP) {
      skip = Boolean(item.enabled);
      continue;
    }
    if (!isReservedDistributionPattern(item.pattern)) {
      realKeywords.push({
        id: item.id,
        pattern: item.pattern,
        assigneeUserId: item.assignee_user_id,
        enabled: Boolean(item.enabled),
      });
    }
  }

  return {
    mode: normalizeMode(row.mode),
    assigneeUserId: row.assignee_user_id,
    keywords: realKeywords,
    rotation,
    skip,
  };
}

/**
 * 未命中客户时的模式判定。
 * 命中客户的情况由调用方直接使用客户负责人，不进入本函数。
 */
export function resolveDistributionAssignee(input: {
  rule: MailDistributionRule | null;
  subject: string;
  body: string;
  /** 该邮箱上一封已分发的对象，用于轮流推进 */
  lastAssigneeUserId: string | null;
  mailboxOwnerUserId: string | null;
}): string | null {
  const { rule } = input;
  if (!rule || rule.mode === "manual") {
    return null;
  }
  if (rule.mode === "assign") {
    return rule.assigneeUserId;
  }
  if (rule.mode === "keyword") {
    const haystack = `${input.subject}\n${input.body}`.slice(0, 20_000).toLowerCase();
    const hit = rule.keywords.find(
      (keyword) => keyword.enabled && haystack.includes(keyword.pattern.trim().toLowerCase()),
    );
    return hit?.assigneeUserId ?? null;
  }

  // auto：整体跳过分发时不分派
  if (rule.skip) {
    return null;
  }
  const active = rule.rotation.filter((member) => !member.paused).map((member) => member.userId);
  if (active.length === 0) {
    // 未配置轮流成员时退回邮箱负责人；配置了但全部暂停则不分派
    return rule.rotation.length === 0 ? input.mailboxOwnerUserId : null;
  }
  const lastIndex = input.lastAssigneeUserId ? active.indexOf(input.lastAssigneeUserId) : -1;
  return active[(lastIndex + 1) % active.length];
}
