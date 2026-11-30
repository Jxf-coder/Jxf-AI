/** 提醒中心的服务端与客户端共享类型与展示口径 */

import { REMINDER_RULES } from "@/lib/crm/reminder-rules";

export interface ReminderRow {
  id: string;
  ruleKey: string;
  ruleLabel: string;
  targetType: string;
  summary: string;
  severity: string;
  status: string;
  dueAt: string;
  assigneeName: string;
  createdAt: string;
  href: string;
  escalationLevel: number;
  escalationStopped: boolean;
}

/** 由规则目录派生，避免新增规则后筛选下拉与列表标签仍显示原始 key */
export const RULE_META: Record<string, string> = Object.fromEntries(
  REMINDER_RULES.map((rule) => [rule.key, rule.label]),
);

export const RULE_OPTIONS = REMINDER_RULES.map((rule) => ({ key: rule.key, label: rule.label }));

export const STATUS_OPTIONS = [
  { key: "open", label: "未处理" },
  { key: "acked", label: "已确认" },
  { key: "done", label: "已完成" },
  { key: "all", label: "全部" },
];

export const STATUS_META: Record<string, { label: string; tone: "ok" | "warn" | "error" | "blue" | "muted" }> = {
  open: { label: "未处理", tone: "warn" },
  snoozed: { label: "稍后提醒", tone: "muted" },
  acked: { label: "已确认", tone: "blue" },
  done: { label: "已完成", tone: "ok" },
};

export const SEVERITY_META: Record<string, { label: string; tone: "ok" | "warn" | "error" | "blue" | "muted" }> = {
  normal: { label: "普通", tone: "muted" },
  high: { label: "重要", tone: "warn" },
  critical: { label: "红线", tone: "error" },
};
