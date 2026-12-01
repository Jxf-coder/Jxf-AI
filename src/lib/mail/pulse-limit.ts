/**
 * pulse 轮询的会话级限流（方案 §10.6：每会话 10 秒最多 3 次）。
 *
 * 正常轮询间隔 20 秒，只有 SSE resync、页面恢复可见等瞬时场景才会连发；
 * 这里只做兜底，避免异常客户端高频请求压库。限流按登录会话的用户维度计数，
 * 同一会话下的多个标签页共享额度。
 */

const WINDOW_MS = 10_000;
const MAX_PER_WINDOW = 3;
/** 会话数上限，超过时先清理窗口内已无请求的键，避免 Map 无限增长 */
const MAX_BUCKETS = 2_000;

const buckets = new Map<string, number[]>();

/** 记录一次请求并返回是否放行；时间参数便于测试 */
export function allowPulseRequest(key: string, now = Date.now()): boolean {
  if (buckets.size > MAX_BUCKETS) {
    for (const [item, hits] of buckets) {
      if (!hits.some((at) => now - at < WINDOW_MS)) {
        buckets.delete(item);
      }
    }
  }

  const hits = (buckets.get(key) ?? []).filter((at) => now - at < WINDOW_MS);
  if (hits.length >= MAX_PER_WINDOW) {
    buckets.set(key, hits);
    return false;
  }
  hits.push(now);
  buckets.set(key, hits);
  return true;
}
