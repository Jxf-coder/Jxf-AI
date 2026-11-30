/**
 * 授权写入的并发保护：同一目标（成员 / 角色模板）的保存串行化，并做基线比对。
 *
 * 流程：先对目标加事务级 advisory lock，再读取当前授权并计算签名；
 * 与调用方带来的基线签名不一致时返回 conflict，不写入任何数据。
 * 锁在事务结束时释放，保证「检查 → 写入」之间不会被第三个请求插入。
 */

import type { PoolClient } from "pg";

import { isPermissionKey } from "./catalog";
import { grantSignature } from "./grant-signature";
import { isPermissionScope } from "./scope";

interface GrantRow {
  permission_key: string;
  scope_type: string;
  effect: string;
}

export interface GuardedSaveResult {
  conflict: boolean;
  version: number;
  count: number;
}

export const GRANT_CONFLICT_MESSAGE = "该授权已被其他管理员修改，请刷新页面后重试。";

function toSignature(rows: readonly GrantRow[]): string {
  return grantSignature(
    rows
      // 与配置面板一致：忽略目录里不存在或作用域非法的历史行，避免误报冲突
      .filter((row) => isPermissionKey(row.permission_key) && isPermissionScope(row.scope_type))
      .map((row) => ({
        permissionKey: row.permission_key,
        scope: row.scope_type,
        effect: row.effect === "deny" ? "deny" : "allow",
      })),
  );
}

async function lockTarget(client: PoolClient, key: string): Promise<void> {
  await client.query("select pg_advisory_xact_lock(hashtext($1))", [key]);
}

export async function saveMemberGrantsGuarded(
  client: PoolClient,
  input: {
    tenantId: string;
    userId: string;
    departmentId: string;
    grants: readonly { permissionKey: string; scope: string; effect: string }[];
    baseSignature?: string;
  },
): Promise<GuardedSaveResult> {
  await lockTarget(client, `permission:member:${input.userId}`);

  if (typeof input.baseSignature === "string") {
    const current = await client.query<GrantRow>(
      `select permission_key, scope_type, effect
         from user_permission_grants
        where tenant_id = $1 and user_id = $2`,
      [input.tenantId, input.userId],
    );
    if (toSignature(current.rows) !== input.baseSignature) {
      return { conflict: true, version: 0, count: 0 };
    }
  }

  const saved = await client.query<{ version: string | number }>(
    "select app.save_user_permission_grants($1, $2, $3::jsonb) as version",
    [input.userId, input.departmentId, JSON.stringify(input.grants)],
  );
  return {
    conflict: false,
    version: Number(saved.rows[0]?.version ?? 0),
    count: input.grants.length,
  };
}

export async function saveTemplateGrantsGuarded(
  client: PoolClient,
  input: {
    templateId: string;
    grants: readonly { permissionKey: string; scope: string; effect: string }[];
    baseSignature?: string;
  },
): Promise<GuardedSaveResult> {
  await lockTarget(client, `permission:template:${input.templateId}`);

  if (typeof input.baseSignature === "string") {
    const current = await client.query<GrantRow>(
      `select permission_key, scope_type, effect
         from role_template_grants
        where template_id = $1`,
      [input.templateId],
    );
    if (toSignature(current.rows) !== input.baseSignature) {
      return { conflict: true, version: 0, count: 0 };
    }
  }

  const saved = await client.query<{ count: string | number }>(
    "select app.save_role_template_grants($1, $2::jsonb) as count",
    [input.templateId, JSON.stringify(input.grants)],
  );
  return {
    conflict: false,
    version: 0,
    count: Number(saved.rows[0]?.count ?? 0),
  };
}
