/** 收信摘要解析：mail_accounts.last_sync_summary 以 jsonb 存储，历史数据或异常结构按「无摘要」处理 */
import type { MailSyncSummary } from "@/lib/mail/types";

export function toMailSyncSummary(raw: unknown): MailSyncSummary | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const value = raw as Record<string, unknown>;
  const at = typeof value.at === "string" ? value.at : "";
  if (!at || Number.isNaN(new Date(at).getTime())) {
    return null;
  }
  const count = (key: string): number => {
    const parsed = Number(value[key]);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
  };
  return {
    at,
    inserted: count("inserted"),
    skipped: count("skipped"),
    blocked: count("blocked"),
    archived: count("archived"),
    attachments: count("attachments"),
    hasMore: value.hasMore === true,
  };
}
