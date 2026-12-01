/**
 * IMAP IDLE 实时收信（P2）。
 *
 * - 每账号一条只读 IDLE 长连接，只作为「更快的新邮件触发器」；
 * - 真正落库复用与后台 tick 相同的 runClaimedAccount → syncAccountMailboxes（RLS 不变）；
 * - 选主用 mail_idle_leases（TTL 90 秒、30 秒心跳），不使用会话级 advisory lock；
 * - 连接预算按 2 条/账号计入 MAIL_IDLE_MAX_CONNECTIONS（1 条 IDLE + 同步时 1 条短拉取）；
 * - 断线 1s→2s→5s→15s→60s 退避重连；连续失败达到阈值、或服务器不支持 IDLE 时
 *   idle_state=disabled 回退 tick，并记录原因，等待人工恢复；
 * - 默认关闭，只有 MAIL_IDLE_ENABLED=1 时由 ops-runner 启动。
 */

import { createHash, randomUUID } from "node:crypto";

import { ImapFlow } from "imapflow";
import type { Client } from "pg";

import { errorMessage, log } from "@/lib/logger";
import { decryptSecret } from "@/lib/settings/crypto";

import { runClaimedAccount } from "./background-sync";
import { assertPublicMailHost } from "./security";
import { claimAccountLease, releaseAccountLease } from "./sync-lease";

const DEFAULT_MAX_CONNECTIONS = 50;
const DEFAULT_FAILURE_THRESHOLD = 3;
const DEFAULT_LEASE_TTL_SECONDS = 90;
const DEFAULT_HEARTBEAT_SECONDS = 30;
/** 账号集合对账间隔 */
const RECONCILE_INTERVAL_MS = 60_000;
/** 收到 EXISTS 后的防抖窗口 */
const EXISTS_DEBOUNCE_MS = 2_000;
/** 主动重建连接，避免长连接被服务端静默断开 */
const REBUILD_INTERVAL_MS = 25 * 60_000;
const RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 15_000, 60_000];

interface IdleAccountRow {
  id: string;
  owner_user_id: string | null;
  department_id: string;
  email: string;
  imap_host: string;
  imap_port: number;
  username: string;
  secret_enc: string | null;
  idle_state: string;
  idle_backoff_until: Date | null;
}

interface IdleAccountState {
  account: IdleAccountRow;
  fingerprint: string;
  client: ImapFlow | null;
  /** 主动关闭或停止时的标记：忽略后续 close 事件与重连 */
  cleaned: boolean;
  connecting: boolean;
  syncing: boolean;
  /** 同步期间又收到 EXISTS：本轮结束后立即补跑一次 */
  dirty: boolean;
  attempt: number;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  rebuildTimer: ReturnType<typeof setTimeout> | null;
}

export interface MailIdleManager {
  start(): Promise<void>;
  stop(): Promise<void>;
  reconcile(): Promise<void>;
}

export interface MailIdleManagerOptions {
  /** 选主租约里的实例标识，默认按进程号生成 */
  instanceId?: string;
}

function intFromEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, parsed));
}

function withJitter(ms: number): number {
  return Math.round(ms * (0.8 + Math.random() * 0.4));
}

/** 指纹只用于判断「主机/账号/凭据是否变化」，不保存也不输出密文 */
function fingerprintOf(row: IdleAccountRow): string {
  const secretHash = row.secret_enc
    ? createHash("sha256").update(row.secret_enc).digest("hex").slice(0, 32)
    : "none";
  return `${row.imap_host}:${row.imap_port}:${row.username}:${secretHash}`;
}

async function claimIdleLease(
  db: Client,
  accountId: string,
  ownerId: string,
  ttlSeconds: number,
): Promise<boolean> {
  const { rowCount } = await db.query(
    `insert into mail_idle_leases (account_id, owner_id, expires_at, updated_at)
     values ($1, $2, now() + make_interval(secs => $3), now())
     on conflict (account_id) do update
       set owner_id = excluded.owner_id,
           expires_at = excluded.expires_at,
           updated_at = now()
       where mail_idle_leases.expires_at < now()
          or mail_idle_leases.owner_id = excluded.owner_id`,
    [accountId, ownerId, ttlSeconds],
  );
  return (rowCount ?? 0) > 0;
}

async function renewIdleLease(
  db: Client,
  accountId: string,
  ownerId: string,
  ttlSeconds: number,
): Promise<boolean> {
  const { rowCount } = await db.query(
    `update mail_idle_leases
        set expires_at = now() + make_interval(secs => $1),
            updated_at = now()
      where account_id = $2 and owner_id = $3`,
    [ttlSeconds, accountId, ownerId],
  );
  return (rowCount ?? 0) > 0;
}

async function releaseIdleLease(db: Client, accountId: string, ownerId: string): Promise<void> {
  await db.query("delete from mail_idle_leases where account_id = $1 and owner_id = $2", [
    accountId,
    ownerId,
  ]);
}

export function createMailIdleManager(
  owner: Client,
  options: MailIdleManagerOptions = {},
): MailIdleManager {
  const instanceId = options.instanceId ?? `mail-idle-${process.pid}-${randomUUID().slice(0, 8)}`;
  const maxConnections = intFromEnv(
    process.env.MAIL_IDLE_MAX_CONNECTIONS,
    DEFAULT_MAX_CONNECTIONS,
    2,
    500,
  );
  // 每账号实际按 2 条连接（IDLE + 短拉取）计入预算
  const maxAccounts = Math.max(1, Math.floor(maxConnections / 2));
  const failureThreshold = intFromEnv(
    process.env.MAIL_IDLE_FAILURE_THRESHOLD,
    DEFAULT_FAILURE_THRESHOLD,
    1,
    20,
  );
  const leaseTtlSeconds = intFromEnv(
    process.env.MAIL_IDLE_LEASE_TTL_SECONDS,
    DEFAULT_LEASE_TTL_SECONDS,
    30,
    600,
  );
  const heartbeatMs =
    intFromEnv(process.env.MAIL_IDLE_HEARTBEAT_SECONDS, DEFAULT_HEARTBEAT_SECONDS, 5, 300) * 1000;

  const states = new Map<string, IdleAccountState>();
  let stopping = false;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let reconcileTimer: ReturnType<typeof setInterval> | null = null;

  function clearTimers(state: IdleAccountState): void {
    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
    }
    if (state.reconnectTimer) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
    }
    if (state.rebuildTimer) {
      clearTimeout(state.rebuildTimer);
      state.rebuildTimer = null;
    }
  }

  async function closeClient(state: IdleAccountState): Promise<void> {
    const client = state.client;
    state.client = null;
    if (!client) {
      return;
    }
    try {
      await client.logout();
    } catch {
      try {
        client.close();
      } catch {
        // 连接已关闭
      }
    }
  }

  async function removeAccount(accountId: string, releaseLease: boolean): Promise<void> {
    const state = states.get(accountId);
    if (!state) {
      return;
    }
    state.cleaned = true;
    clearTimers(state);
    states.delete(accountId);
    await closeClient(state);
    if (releaseLease) {
      await releaseIdleLease(owner, accountId, instanceId).catch((error) => {
        log("warn", "mail_idle_lease_release_failed", {
          account_id: accountId,
          error: errorMessage(error),
        });
      });
    }
  }

  async function markHealthy(state: IdleAccountState): Promise<void> {
    await owner
      .query(
        `update mail_accounts
            set idle_state = 'supported',
                idle_fail_count = 0,
                idle_backoff_until = null,
                idle_last_error = null
          where id = $1 and idle_state <> 'disabled'`,
        [state.account.id],
      )
      .catch((error) => {
        log("warn", "mail_idle_state_write_failed", {
          account_id: state.account.id,
          error: errorMessage(error),
        });
      });
  }

  /**
   * 记录失败并决定是否降级：
   * - IDLE 不受支持或连续失败达到阈值 → disabled，等待人工恢复；
   * - 其余情况标记 backoff，由本地退避定时器继续重连。
   */
  async function markFailure(state: IdleAccountState, reason: string): Promise<void> {
    const unsupported = /IDLE_UNSUPPORTED/.test(reason);
    const delayMs = withJitter(RECONNECT_DELAYS_MS[Math.min(state.attempt, RECONNECT_DELAYS_MS.length - 1)]);
    try {
      const { rows } = await owner.query<{ idle_fail_count: number; idle_state: string }>(
        `update mail_accounts
            set idle_fail_count = idle_fail_count + 1,
                idle_last_error = $1,
                idle_state = case
                               when $2::boolean or idle_fail_count + 1 >= $3 then 'disabled'
                               else 'backoff'
                             end,
                idle_backoff_until = case
                                       when $2::boolean or idle_fail_count + 1 >= $3 then null
                                       else now() + make_interval(secs => $4)
                                     end
          where id = $5
          returning idle_fail_count, idle_state`,
        [reason.replace(/[\r\n]+/g, " ").slice(0, 300), unsupported, failureThreshold, delayMs / 1000, state.account.id],
      );
      const row = rows[0];
      log("warn", "mail_idle_failure", {
        account_id: state.account.id,
        failures: row?.idle_fail_count ?? null,
        state: row?.idle_state ?? null,
        reason: reason.slice(0, 160),
      });
      if (row?.idle_state === "disabled") {
        await removeAccount(state.account.id, true);
        return;
      }
    } catch (error) {
      log("warn", "mail_idle_failure_record_failed", {
        account_id: state.account.id,
        error: errorMessage(error),
      });
    }

    state.attempt += 1;
    scheduleReconnect(state);
  }

  function scheduleReconnect(state: IdleAccountState): void {
    if (stopping || state.cleaned || state.reconnectTimer) {
      return;
    }
    const delay = withJitter(
      RECONNECT_DELAYS_MS[Math.min(state.attempt, RECONNECT_DELAYS_MS.length - 1)],
    );
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = null;
      void connect(state);
    }, delay);
  }

  function scheduleRebuild(state: IdleAccountState): void {
    if (state.rebuildTimer) {
      clearTimeout(state.rebuildTimer);
    }
    state.rebuildTimer = setTimeout(() => {
      state.rebuildTimer = null;
      void rebuild(state);
    }, REBUILD_INTERVAL_MS);
  }

  /** 25 分钟主动重建：先关旧连接，再按同一租约重连 */
  async function rebuild(state: IdleAccountState): Promise<void> {
    if (stopping || state.cleaned) {
      return;
    }
    log("info", "mail_idle_rebuild", { account_id: state.account.id });
    await closeClient(state);
    if (!state.cleaned) {
      await connect(state);
    }
  }

  function onExists(state: IdleAccountState): void {
    if (stopping || state.cleaned) {
      return;
    }
    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
    }
    state.debounceTimer = setTimeout(() => {
      state.debounceTimer = null;
      void triggerSync(state);
    }, EXISTS_DEBOUNCE_MS);
  }

  /**
   * 收到 EXISTS：2 秒防抖后抢账号租约并同步。
   * 同步进行中再收到 EXISTS 只记 dirty，结束后立即补跑一次。
   */
  async function triggerSync(state: IdleAccountState): Promise<void> {
    if (stopping || state.cleaned) {
      return;
    }
    if (state.syncing) {
      state.dirty = true;
      return;
    }
    state.syncing = true;
    const token = randomUUID();
    let claimed = false;
    try {
      const rows = await claimAccountLease(owner, state.account.id, token);
      if (rows.length === 0) {
        // 后台 tick 或手动同步正在执行，等下一轮 EXISTS
        return;
      }
      claimed = true;
      // 复用已打开 INBOX 的长连接：省掉建连（约 5s）与选箱（约 2s）往返
      const idleClient = state.client;
      const reuseClient =
        idleClient &&
        idleClient.usable &&
        idleClient.mailbox &&
        idleClient.mailbox.path === "INBOX"
          ? idleClient
          : null;
      const result = await runClaimedAccount(owner, rows[0], token, reuseClient);
      if (result.status === "synced") {
        log("info", "mail_idle_synced", {
          account_id: state.account.id,
          inbox_inserted: result.stats?.inboxInserted ?? 0,
          sent_inserted: result.stats?.sentInserted ?? 0,
          reused_connection: Boolean(reuseClient),
        });
      }
    } catch (error) {
      log("warn", "mail_idle_sync_failed", {
        account_id: state.account.id,
        error: errorMessage(error),
      });
    } finally {
      if (claimed) {
        await releaseAccountLease(owner, state.account.id, token).catch(() => undefined);
      }
      // 拉取会打断 IDLE，结束后重新挂起（auto-IDLE 之外再显式兜底一次）
      if (
        state.client &&
        state.client.usable &&
        !state.client.idling &&
        !stopping &&
        !state.cleaned
      ) {
        void state.client.idle({ whenFree: true }).catch(() => undefined);
      }
      state.syncing = false;
      if (state.dirty && !stopping && !state.cleaned) {
        state.dirty = false;
        state.debounceTimer = setTimeout(() => {
          state.debounceTimer = null;
          void triggerSync(state);
        }, 0);
      }
    }
  }

  async function connect(state: IdleAccountState): Promise<void> {
    if (stopping || state.cleaned || state.connecting || state.client) {
      return;
    }
    state.connecting = true;
    try {
      const leased = await claimIdleLease(owner, state.account.id, instanceId, leaseTtlSeconds);
      if (!leased) {
        log("info", "mail_idle_lease_busy", { account_id: state.account.id });
        await removeAccount(state.account.id, false);
        return;
      }
      if (!state.account.secret_enc) {
        throw new Error("该邮箱没有可用凭据");
      }
      const secret = decryptSecret(state.account.secret_enc);
      if (!secret) {
        throw new Error("邮箱凭据无法解密");
      }

      const host = await assertPublicMailHost(state.account.imap_host, state.account.imap_port);
      const client = new ImapFlow({
        host,
        port: state.account.imap_port,
        secure: true,
        auth: { user: state.account.username, pass: secret },
        tls: {
          rejectUnauthorized: true,
          minVersion: "TLSv1.2",
          servername: host,
        },
        logger: false,
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        // 拉取会打断 IDLE：默认 15s 才恢复自动 IDLE，会让同步期间到达的邮件延迟被感知，
        // 这里压到 1s，配合 triggerSync 结束后的显式 re-arm。
        autoIdleDelay: 1_000,
        // IDLE 空闲期间不应被短超时断开；25 分钟主动重建兜底
        socketTimeout: 10 * 60_000,
      });
      state.client = client;

      client.on("error", (error) => {
        log("warn", "mail_idle_client_error", {
          account_id: state.account.id,
          error: errorMessage(error),
        });
      });
      client.on("close", () => {
        // 主动关闭（closeClient 已把 state.client 置空）或停止时忽略
        if (state.cleaned || stopping || state.client !== client) {
          return;
        }
        log("warn", "mail_idle_disconnected", { account_id: state.account.id });
        state.client = null;
        if (state.rebuildTimer) {
          clearTimeout(state.rebuildTimer);
          state.rebuildTimer = null;
        }
        scheduleReconnect(state);
      });
      client.on("exists", () => onExists(state));

      await client.connect();
      if (!client.capabilities.has("IDLE")) {
        throw new Error("IDLE_UNSUPPORTED");
      }
      await client.mailboxOpen("INBOX", { readOnly: true });

      state.attempt = 0;
      state.connecting = false;
      await markHealthy(state);
      scheduleRebuild(state);
      log("info", "mail_idle_connected", { account_id: state.account.id });

      // 自动 IDLE 之外再显式启动一次，确保 exists 事件立即生效
      void client.idle({ whenFree: true }).catch((error) => {
        log("warn", "mail_idle_start_failed", {
          account_id: state.account.id,
          error: errorMessage(error),
        });
      });

      // 建连/重连成功后立即补齐断线窗口
      void triggerSync(state);
    } catch (error) {
      state.connecting = false;
      await closeClient(state);
      await markFailure(state, errorMessage(error));
    }
  }

  async function addAccount(row: IdleAccountRow): Promise<void> {
    const state: IdleAccountState = {
      account: row,
      fingerprint: fingerprintOf(row),
      client: null,
      cleaned: false,
      connecting: false,
      syncing: false,
      dirty: false,
      attempt: 0,
      debounceTimer: null,
      reconnectTimer: null,
      rebuildTimer: null,
    };
    states.set(row.id, state);
    await connect(state);
  }

  async function reconcile(): Promise<void> {
    if (stopping) {
      return;
    }
    try {
      const { rows } = await owner.query<IdleAccountRow>(
        `select a.id, a.owner_user_id, a.department_id, a.email, a.imap_host, a.imap_port,
                a.username, s.secret_enc, a.idle_state, a.idle_backoff_until
           from mail_accounts a
           left join mail_account_secrets s on s.account_id = a.id
          where a.status = 'active'
            and a.owner_user_id is not null
          order by a.created_at`,
      );
      const known = new Set(rows.map((row) => row.id));

      // 账号被删除/停用/降级：关闭连接并释放租约
      for (const accountId of [...states.keys()]) {
        if (!known.has(accountId)) {
          await removeAccount(accountId, true);
        }
      }

      const now = Date.now();
      for (const row of rows) {
        const state = states.get(row.id);
        if (row.idle_state === "disabled" || !row.secret_enc) {
          await removeAccount(row.id, true);
          continue;
        }
        if (state) {
          // 凭据/主机变化时重建连接
          const fingerprint = fingerprintOf(row);
          if (state.fingerprint !== fingerprint) {
            log("info", "mail_idle_reconfigure", { account_id: row.id });
            await removeAccount(row.id, true);
            if (states.size < maxAccounts) {
              await addAccount(row);
            }
          }
          continue;
        }
        const backoff = row.idle_backoff_until ? row.idle_backoff_until.getTime() : 0;
        if (backoff > now) {
          continue;
        }
        if (states.size >= maxAccounts) {
          log("warn", "mail_idle_budget_exhausted", { accounts: states.size, max: maxAccounts });
          break;
        }
        await addAccount(row);
      }
    } catch (error) {
      log("warn", "mail_idle_reconcile_failed", { error: errorMessage(error) });
    }
  }

  async function heartbeat(): Promise<void> {
    if (stopping) {
      return;
    }
    for (const [accountId, state] of [...states.entries()]) {
      if (!state.client) {
        continue;
      }
      try {
        const ok = await renewIdleLease(owner, accountId, instanceId, leaseTtlSeconds);
        if (!ok) {
          log("warn", "mail_idle_lease_lost", { account_id: accountId });
          await removeAccount(accountId, false);
        }
      } catch (error) {
        log("warn", "mail_idle_heartbeat_failed", {
          account_id: accountId,
          error: errorMessage(error),
        });
      }
    }
  }

  return {
    async start() {
      stopping = false;
      log("info", "mail_idle_started", {
        instance_id: instanceId,
        max_accounts: maxAccounts,
        failure_threshold: failureThreshold,
      });
      heartbeatTimer = setInterval(() => void heartbeat(), heartbeatMs);
      reconcileTimer = setInterval(() => void reconcile(), RECONCILE_INTERVAL_MS);
      heartbeatTimer.unref?.();
      reconcileTimer.unref?.();
      // 首次对账放到后台执行，避免连接超时阻塞 runner 启动
      void reconcile();
    },

    async reconcile() {
      await reconcile();
    },

    async stop() {
      if (stopping) {
        return;
      }
      stopping = true;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (reconcileTimer) {
        clearInterval(reconcileTimer);
        reconcileTimer = null;
      }
      const accountIds = [...states.keys()];
      await Promise.all(accountIds.map((accountId) => removeAccount(accountId, true)));
      log("info", "mail_idle_stopped", { accounts: accountIds.length });
    },
  };
}
