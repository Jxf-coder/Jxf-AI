/**
 * M3 收口：进程重启 / 心跳超时。
 *
 * interrupted 与 failed 必须分开：前者是「被打断、可继续」，后者需要人介入。
 */

import type { Pool } from "pg";

async function closeStale(
  pool: Pool,
  reason: string,
  where: string,
  params: unknown[],
): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `select id from runs where ${where}`,
    params,
  );
  const closed: string[] = [];

  for (const row of rows) {
    const client = await pool.connect();
    try {
      await client.query("begin");
      const updated = await client.query(
        `update runs
            set status = 'interrupted',
                finished_at = now(),
                lease_until = null,
                error = coalesce(error, $2)
          where id = $1 and status = 'running'`,
        [row.id, reason],
      );
      if ((updated.rowCount ?? 0) > 0) {
        const seqRow = (
          await client.query<{ last_seq: number; department_id: string }>(
            `update runs set last_seq = last_seq + 1 where id = $1 returning last_seq, department_id`,
            [row.id],
          )
        ).rows[0];
        await client.query(
          `insert into run_events (run_id, seq, department_id, type, payload)
           values ($1, $2, $3, 'status', $4::jsonb)`,
          [row.id, Number(seqRow.last_seq), seqRow.department_id, JSON.stringify({ status: "interrupted", reason })],
        );
        // 派活执行被中断：工作项不能停在 running，交回人工处理
        await client.query(
          `update work_items
              set status = 'failed', updated_at = now()
            where current_run_id = $1 and status = 'running'`,
          [row.id],
        );
        closed.push(row.id);
      }
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  return closed;
}

/** 启动时：不属于本进程的 running 一律收口（worker 重启后原任务不会假装还在跑） */
export async function markInterruptedForOthers(
  pool: Pool,
  workerId: string,
): Promise<string[]> {
  return closeStale(
    pool,
    "worker restarted",
    `status = 'running' and (worker_id is distinct from $1)`,
    [workerId],
  );
}

/** 心跳巡检：60 秒未心跳视为失联 */
export async function sweepStaleHeartbeat(pool: Pool, seconds = 60): Promise<string[]> {
  return closeStale(
    pool,
    "heartbeat timeout",
    `status = 'running'
       and lease_until is not null
       and heartbeat_at < now() - ($1 || ' seconds')::interval`,
    [String(seconds)],
  );
}

/**
 * 排队超时收口：worker 长时间缺席时，queued 任务不能永远停在那里——
 * 前端会一直订阅事件流并锁定输入框。已请求取消的直接记为 cancelled。
 */
export async function sweepStaleQueued(pool: Pool, minutes = 10): Promise<string[]> {
  const { rows } = await pool.query<{ id: string; cancel_requested_at: Date | null }>(
    `select id, cancel_requested_at
       from runs
      where status = 'queued'
        and created_at < now() - ($1 || ' minutes')::interval
      order by created_at
      limit 50`,
    [String(minutes)],
  );

  const closed: string[] = [];
  for (const row of rows) {
    const cancelled = Boolean(row.cancel_requested_at);
    const status = cancelled ? "cancelled" : "interrupted";
    const reason = cancelled ? "user_cancelled" : "排队超时：执行服务未领取该任务";
    const client = await pool.connect();
    try {
      await client.query("begin");
      const updated = await client.query(
        `update runs
            set status = $2::run_status,
                finished_at = now(),
                lease_until = null,
                error = case when $2::text = 'interrupted' then coalesce(error, $3) else error end
          where id = $1 and status = 'queued'`,
        [row.id, status, reason],
      );
      if ((updated.rowCount ?? 0) > 0) {
        const seqRow = (
          await client.query<{ last_seq: number; department_id: string }>(
            `update runs set last_seq = last_seq + 1 where id = $1 returning last_seq, department_id`,
            [row.id],
          )
        ).rows[0];
        await client.query(
          `insert into run_events (run_id, seq, department_id, type, payload)
           values ($1, $2, $3, $4, $5::jsonb)`,
          [
            row.id,
            Number(seqRow.last_seq),
            seqRow.department_id,
            cancelled ? "cancelled" : "status",
            JSON.stringify({ status, reason }),
          ],
        );
        closed.push(row.id);
      }
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  return closed;
}
