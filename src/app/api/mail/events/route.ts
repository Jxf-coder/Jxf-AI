import { Client } from "pg";

import { auth } from "@/auth";
import { resolveUserContext } from "@/lib/db/user-context";
import { loadEnv } from "@/lib/env";
import { errorMessage, log } from "@/lib/logger";
import { MAIL_CHANGE_CHANNEL } from "@/lib/mail/events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type MailSseEvent = { type: "mail_change" | "resync" };
type Listener = (event: MailSseEvent) => void;

interface Broker {
  listeners: Map<Listener, string>;
  client: Client | null;
  connecting: boolean;
  retryTimer: ReturnType<typeof setTimeout> | null;
  retry: number;
}

const RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 15_000, 30_000];

/** 每进程一条共享 LISTEN 连接；用 globalThis 避免开发热更新重复建连 */
const globalRef = globalThis as unknown as { __jxfMailSseBroker?: Broker };

function broker(): Broker {
  if (globalRef.__jxfMailSseBroker) {
    return globalRef.__jxfMailSseBroker;
  }
  const instance: Broker = {
    listeners: new Map(),
    client: null,
    connecting: false,
    retryTimer: null,
    retry: 0,
  };
  globalRef.__jxfMailSseBroker = instance;
  return instance;
}

function dispatch(state: Broker, tenantId: string, event: MailSseEvent): void {
  for (const [listener, tenant] of state.listeners) {
    if (tenant !== tenantId) {
      continue;
    }
    try {
      listener(event);
    } catch {
      // 单个订阅者异常不影响其它连接
    }
  }
}

function scheduleReconnect(state: Broker): void {
  if (state.retryTimer || state.listeners.size === 0) {
    return;
  }
  const delay = RETRY_DELAYS_MS[Math.min(state.retry, RETRY_DELAYS_MS.length - 1)];
  state.retry += 1;
  state.retryTimer = setTimeout(() => {
    state.retryTimer = null;
    void ensureListening(state);
  }, delay);
  state.retryTimer.unref?.();
}

async function ensureListening(state: Broker): Promise<void> {
  if (state.client || state.connecting || state.listeners.size === 0) {
    return;
  }
  state.connecting = true;
  const client = new Client({
    connectionString: loadEnv().databaseUrl,
    application_name: "jxf-mail-sse",
  });
  state.client = client;

  const teardown = (reason: string) => {
    if (state.client !== client) {
      return;
    }
    state.client = null;
    state.connecting = false;
    log("warn", "mail_sse_listen_lost", { reason });
    client.end().catch(() => undefined);
    scheduleReconnect(state);
  };

  client.on("error", (error) => teardown(errorMessage(error)));
  client.on("end", () => teardown("end"));
  client.on("notification", (message) => {
    if (message.channel !== MAIL_CHANGE_CHANNEL || !message.payload) {
      return;
    }
    try {
      const payload = JSON.parse(message.payload) as { tenantId?: unknown };
      if (typeof payload.tenantId !== "string") {
        return;
      }
      // 只广播「有变更」，不把载荷（甚至账号 id）下发到浏览器
      dispatch(state, payload.tenantId, { type: "mail_change" });
    } catch {
      // 非法载荷直接忽略
    }
  });

  try {
    await client.connect();
    await client.query(`listen "${MAIL_CHANGE_CHANNEL}"`);
    state.connecting = false;
    state.retry = 0;
    log("info", "mail_sse_listen_ready", { listeners: state.listeners.size });
    // 重连成功：让所有订阅者先补一次 pulse，覆盖断线期间的变化
    for (const [listener] of state.listeners) {
      try {
        listener({ type: "resync" });
      } catch {
        // 忽略单个订阅者异常
      }
    }
  } catch (error) {
    teardown(errorMessage(error));
  }
}

function unsubscribe(state: Broker, listener: Listener): void {
  state.listeners.delete(listener);
  if (state.listeners.size > 0) {
    return;
  }
  if (state.retryTimer) {
    clearTimeout(state.retryTimer);
    state.retryTimer = null;
  }
  const client = state.client;
  state.client = null;
  state.connecting = false;
  if (client) {
    client.end().catch(() => undefined);
  }
}

function intFromEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, parsed));
}

/**
 * 邮件变更 SSE：会话校验后只绑定租户，事件本身不带主题/正文/地址。
 *
 * - 每进程一条共享 LISTEN 连接 + 引用计数，不是每个客户端一条数据库连接；
 * - 事件按 MAIL_SSE_COALESCE_MS（默认 500ms）合并；慢客户端只收到 resync；
 * - 25 秒心跳，反代需关闭 buffering（见部署说明）。
 */
export async function GET(request: Request) {
  if (process.env.MAIL_SSE_ENABLED !== "1") {
    return new Response("SSE disabled", { status: 404 });
  }

  const session = await auth();
  if (!session?.user?.id) {
    return new Response("未登录", { status: 401 });
  }
  const context = await resolveUserContext(session.user.id);
  if (!context.accessLevel) {
    return new Response("当前账号没有有效任用", { status: 403 });
  }

  const heartbeatMs = intFromEnv(process.env.MAIL_SSE_HEARTBEAT_MS, 25_000, 5_000, 120_000);
  const coalesceMs = intFromEnv(process.env.MAIL_SSE_COALESCE_MS, 500, 100, 5_000);
  const encoder = new TextEncoder();
  const state = broker();
  let cleanup: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let flushTimer: ReturnType<typeof setTimeout> | null = null;
      let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

      const send = (text: string) => {
        if (closed) {
          return;
        }
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          close();
        }
      };

      const flush = () => {
        flushTimer = null;
        if (closed) {
          return;
        }
        // 客户端积压时只发 resync，避免事件堆积占用内存
        const backlogged = controller.desiredSize !== null && controller.desiredSize <= 0;
        send(`data: ${JSON.stringify({ type: backlogged ? "resync" : "mail_change" })}\n\n`);
      };

      const listener: Listener = () => {
        if (closed || flushTimer) {
          return;
        }
        flushTimer = setTimeout(flush, coalesceMs);
      };

      const close = () => {
        if (closed) {
          return;
        }
        closed = true;
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        unsubscribe(state, listener);
        try {
          controller.close();
        } catch {
          // 客户端已断开
        }
      };
      cleanup = close;
      request.signal.addEventListener("abort", close);

      state.listeners.set(listener, context.tenantId);
      void ensureListening(state);

      send("retry: 5000\n\n: connected\n\n");
      heartbeatTimer = setInterval(() => send(": heartbeat\n\n"), heartbeatMs);
      heartbeatTimer.unref?.();
    },
    cancel() {
      cleanup?.();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
