/**
 * 邮件同步运行态：账号级租约、待同步请求与失败退避。
 *
 * - 时间一律取数据库 now()，不依赖应用进程时钟；
 * - 租约 TTL 默认 180 秒，执行期间按 MAIL_LEASE_RENEW_SECONDS（默认 60 秒）续租；
 * - 续租失败（返回 0 行）表示租约已被他人接管，调用方必须停止推进游标；
 * - 同一邮箱同一时刻只允许一个执行者：手动同步、后台 tick 与 IDLE 共用这把锁。
 */

import type { Client, PoolClient } from "pg";

import type { UserContext } from "@/lib/db/user-context";
import { withUserContext } from "@/lib/db/user-context";

/** owner 连接与用户上下文连接都可执行租约语句 */
export type MailSyncDb = Client | PoolClient;

const DEFAULT_LEASE_TTL_SECONDS = 180;
const DEFAULT_RENEW_SECONDS = 60;
const DEFAULT_THROTTLE_SECONDS = 30;
const DEFAULT_BACKOFF_MAX_MINUTES = 60;

function intFromEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, parsed));
}

export function mailLeaseTtlSeconds(): number {
  return intFromEnv(process.env.MAIL_LEASE_TTL_SECONDS, DEFAULT_LEASE_TTL_SECONDS, 30, 3600);
}

export function mailLeaseRenewSeconds(): number {
  return intFromEnv(process.env.MAIL_LEASE_RENEW_SECONDS, DEFAULT_RENEW_SECONDS, 10, 600);
}

export function mailRequestThrottleSeconds(): number {
  return intFromEnv(process.env.MAIL_REQUEST_THROTTLE_SECONDS, DEFAULT_THROTTLE_SECONDS, 5, 3600);
}

/** 失败退避：1 / 5 / 15 / 60 分钟，封顶由 MAIL_SYNC_BACKOFF_MAX_MINUTES 控制 */
export function syncBackoffMinutes(failures: number): number {
  const schedule = [1, 5, 15, 60];
  const index = Math.min(Math.max(1, Math.floor(failures)) - 1, schedule.length - 1);
  const cap = intFromEnv(
    process.env.MAIL_SYNC_BACKOFF_MAX_MINUTES,
    DEFAULT_BACKOFF_MAX_MINUTES,
    1,
    1440,
  );
  return Math.min(schedule[index], cap);
}

/** 被领取到的邮箱：后台随后按 id 读完整配置与密文 */
export interface ClaimedMailAccount {
  id: string;
  owner_user_id: string | null;
  department_id: string;
  email: string;
}

export interface LeaseAcquireResult {
  acquired: boolean;
  /** 抢不到租约时的预计等待秒数，用于「后台同步中」提示 */
  retryAfterSeconds: number;
}

/**
 * 抢账号租约：空锁、已过期或由自己持有（token 相同）时成功。
 * 返回成功与否以及（失败时）剩余占用秒数。
 */
export async function acquireAccountLease(
  db: MailSyncDb,
  accountId: string,
  token: string,
  ttlSeconds: number = mailLeaseTtlSeconds(),
): Promise<LeaseAcquireResult> {
  const updated = await db.query(
    `update mail_accounts
        set sync_lock_owner = $1::uuid,
            sync_lock_until = now() + make_interval(secs => $2)
      where id = $3
        and status = 'active'
        and (sync_lock_until is null or sync_lock_until <= now() or sync_lock_owner = $1::uuid)`,
    [token, ttlSeconds, accountId],
  );
  if ((updated.rowCount ?? 0) > 0) {
    return { acquired: true, retryAfterSeconds: 0 };
  }

  const { rows } = await db.query<{ seconds: number | null }>(
    `select greatest(1, ceil(extract(epoch from (sync_lock_until - now()))))::int as seconds
       from mail_accounts
      where id = $1`,
    [accountId],
  );
  return { acquired: false, retryAfterSeconds: Number(rows[0]?.seconds ?? ttlSeconds) };
}

/** 续租：返回 false 表示租约已丢失，调用方必须停止写入、不推进游标 */
export async function renewAccountLease(
  db: MailSyncDb,
  accountId: string,
  token: string,
  ttlSeconds: number = mailLeaseTtlSeconds(),
): Promise<boolean> {
  const { rowCount } = await db.query(
    `update mail_accounts
        set sync_lock_until = now() + make_interval(secs => $1)
      where id = $2
        and sync_lock_owner = $3::uuid
        and sync_lock_until > now()`,
    [ttlSeconds, accountId, token],
  );
  return (rowCount ?? 0) > 0;
}

/** 释放租约：只清自己持有的那把锁 */
export async function releaseAccountLease(
  db: MailSyncDb,
  accountId: string,
  token: string,
): Promise<void> {
  await db.query(
    `update mail_accounts
        set sync_lock_owner = null,
            sync_lock_until = null
      where id = $1 and sync_lock_owner = $2::uuid`,
    [accountId, token],
  );
}

/**
 * 登记一次「请求同步」：页面打开或「全部邮箱」按钮使用。
 * 按账号 MAIL_REQUEST_THROTTLE_SECONDS（默认 30 秒）节流，返回 false 表示本轮被节流。
 */
export async function markSyncRequested(
  context: UserContext,
  accountId: string,
): Promise<boolean> {
  const throttleSeconds = mailRequestThrottleSeconds();
  return withUserContext(context, async (client) => {
    const { rowCount } = await client.query(
      `update mail_accounts
          set sync_requested_at = now()
        where id = $1
          and tenant_id = $2
          and status = 'active'
          and app.can_manage_mail_account(id)
          and (
            sync_requested_at is null
            or sync_requested_at < now() - make_interval(secs => $3)
          )`,
      [accountId, context.tenantId, throttleSeconds],
    );
    return (rowCount ?? 0) > 0;
  });
}

/** 原子领取「已被请求」的邮箱：`for update skip locked` 防止多个 runner 抢同一个 */
export async function claimRequestedAccounts(
  db: MailSyncDb,
  token: string,
  limit: number,
  ttlSeconds: number = mailLeaseTtlSeconds(),
): Promise<ClaimedMailAccount[]> {
  const { rows } = await db.query<ClaimedMailAccount>(
    `with candidates as (
       select a.id
         from mail_accounts a
        where a.status = 'active'
          and a.owner_user_id is not null
          and a.sync_requested_at is not null
          and (a.sync_lock_until is null or a.sync_lock_until <= now())
          and (a.sync_backoff_until is null or a.sync_backoff_until <= now())
        order by a.sync_requested_at asc
        limit $1
        for update skip locked
     )
     update mail_accounts a
        set sync_lock_owner = $2::uuid,
            sync_lock_until = now() + make_interval(secs => $3)
       from candidates c
      where a.id = c.id
      returning a.id, a.owner_user_id, a.department_id, a.email`,
    [limit, token, ttlSeconds],
  );
  return rows;
}

/**
 * 按账号 id 抢同步租约（IDLE 触发等已知账号的场景使用）。
 * 返回空数组表示租约被占用或账号不可同步。
 */
export async function claimAccountLease(
  db: MailSyncDb,
  accountId: string,
  token: string,
  ttlSeconds: number = mailLeaseTtlSeconds(),
): Promise<ClaimedMailAccount[]> {
  const { rows } = await db.query<ClaimedMailAccount>(
    `update mail_accounts
        set sync_lock_owner = $2::uuid,
            sync_lock_until = now() + make_interval(secs => $3)
      where id = $1
        and status = 'active'
        and (sync_lock_until is null or sync_lock_until <= now() or sync_lock_owner = $2::uuid)
      returning id, owner_user_id, department_id, email`,
    [accountId, token, ttlSeconds],
  );
  return rows;
}

/** 按 last_sync_at 领取到期邮箱（后台保底路径） */
export async function claimDueAccounts(
  db: MailSyncDb,
  token: string,
  limit: number,
  intervalMinutes: number,
  ttlSeconds: number = mailLeaseTtlSeconds(),
): Promise<ClaimedMailAccount[]> {
  const { rows } = await db.query<ClaimedMailAccount>(
    `with candidates as (
       select a.id
         from mail_accounts a
        where a.status = 'active'
          and a.owner_user_id is not null
          and (a.last_sync_at is null or a.last_sync_at < now() - make_interval(mins => $1))
          and (a.sync_backoff_until is null or a.sync_backoff_until <= now())
          and (a.sync_lock_until is null or a.sync_lock_until <= now())
        order by a.last_sync_at asc nulls first
        limit $2
        for update skip locked
     )
     update mail_accounts a
        set sync_lock_owner = $3::uuid,
            sync_lock_until = now() + make_interval(secs => $4)
       from candidates c
      where a.id = c.id
      returning a.id, a.owner_user_id, a.department_id, a.email`,
    [intervalMinutes, limit, token, ttlSeconds],
  );
  return rows;
}

/**
 * 同步成功后清空请求标记：同步期间登记的新请求视为已被本轮满足。
 * 只有仍持有租约时才允许清空，避免覆盖下一个执行者的请求。
 */
export async function clearSyncRequested(
  db: MailSyncDb,
  accountId: string,
  token: string,
): Promise<void> {
  await db.query(
    `update mail_accounts
        set sync_requested_at = null
      where id = $1 and sync_lock_owner = $2::uuid`,
    [accountId, token],
  );
}

/** 记录失败退避；只在仍持有租约时回写，避免覆盖新执行者的状态 */
export async function markSyncBackoff(
  db: MailSyncDb,
  accountId: string,
  token: string,
  message: string,
  minutes: number,
): Promise<void> {
  await db.query(
    `update mail_accounts
        set last_error = $1,
            sync_backoff_until = now() + make_interval(mins => $2)
      where id = $3 and sync_lock_owner = $4::uuid`,
    [message.replace(/[\r\n]+/g, " ").slice(0, 300), minutes, accountId, token],
  );
}
