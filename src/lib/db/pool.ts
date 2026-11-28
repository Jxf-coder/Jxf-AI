import { Pool } from "pg";

import { loadEnv } from "@/lib/env";
import { errorMessage, log } from "@/lib/logger";

/**
 * 应用连接池：只能使用受限业务角色（jxf_app），禁止 owner / superuser。
 * P1 起所有业务查询必须通过事务 + SET LOCAL 注入用户身份，见 Master Plan §3.1。
 */
let pool: Pool | null = null;

/** 单进程连接池上限的默认值：与历史行为保持一致 */
const DEFAULT_POOL_MAX = 10;
/** 上限保护：避免误配把 PostgreSQL max_connections 打满 */
const MAX_POOL_MAX = 50;

/**
 * 业务连接池上限（JXF_DB_POOL_MAX，默认 10）。
 * 多人并发时按「预期并发页面渲染数 × 每次渲染占用连接数 + 余量」估算，
 * 同时受 PostgreSQL max_connections 约束（默认 100，见 pool 说明）。
 */
function readPoolMax(): number {
  const parsed = Number.parseInt(process.env.JXF_DB_POOL_MAX ?? "", 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_POOL_MAX;
  }
  return Math.min(Math.max(parsed, 2), MAX_POOL_MAX);
}

export function getPool(): Pool {
  if (pool) {
    return pool;
  }

  const env = loadEnv();
  const max = readPoolMax();
  pool = new Pool({
    connectionString: env.databaseUrl,
    application_name: "jxf-web",
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 3_000,
    // 服务端 15s 主动中止语句，客户端 30s 兜底。知识库入库与证据回归属于秒级到十几秒的
    // 重查询，原 3s 上限会在慢盘上误杀；两层超时可避免单条语句长期占住连接。
    query_timeout: 30_000,
    options: "-c statement_timeout=15000",
  });

  log("info", "db_pool_created", { max });

  pool.on("error", (error) => {
    log("error", "db_pool_error", { error: errorMessage(error) });
  });

  return pool;
}
