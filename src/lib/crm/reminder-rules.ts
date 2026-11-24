/**
 * 提醒规则目录：三条规则的定义与默认阈值。
 *
 * 数据库 reminder_rules 只保存部门级覆盖；没有覆盖时用这里的默认值。
 * 阈值统一以「分钟」落库，界面按 unit 在小时 / 天之间换算。
 */

export type ReminderSeverity = "normal" | "high" | "critical";
export type ReminderThresholdUnit = "hours" | "days";

export interface ReminderRuleDefinition {
  key: string;
  label: string;
  description: string;
  severity: ReminderSeverity;
  /** 默认阈值，单位由 unit 决定 */
  threshold: number;
  unit: ReminderThresholdUnit;
  min: number;
  max: number;
  /** 阈值含义，用于界面文案 */
  thresholdLabel: string;
}

export interface ReminderRuleConfig extends ReminderRuleDefinition {
  enabled: boolean;
  configured: boolean;
}

export const REMINDER_RULES: ReminderRuleDefinition[] = [
  {
    key: "mail.no_reply",
    label: "入站邮件未回复",
    description: "客户邮件超过阈值仍未回复时，提醒该客户的负责人。",
    severity: "normal",
    threshold: 24,
    unit: "hours",
    min: 1,
    max: 168,
    thresholdLabel: "未回复超过",
  },
  {
    key: "contract.receivable_due",
    label: "合同收款到期",
    description: "应收到期前提前提醒，逾期后再次提醒合同业务员。",
    severity: "high",
    threshold: 3,
    unit: "days",
    min: 0,
    max: 30,
    thresholdLabel: "到期前",
  },
  {
    key: "crm.next_follow_due",
    label: "计划跟进到期",
    description: "联系记录的计划跟进时间到期后，提醒该记录的负责人。",
    severity: "normal",
    threshold: 0,
    unit: "days",
    min: 0,
    max: 30,
    thresholdLabel: "到期后",
  },
];

export function reminderRuleByKey(key: string): ReminderRuleDefinition | undefined {
  return REMINDER_RULES.find((rule) => rule.key === key);
}

export function normalizeSeverity(value: unknown): ReminderSeverity {
  return value === "high" || value === "critical" ? value : "normal";
}

/** 界面阈值 → 数据库分钟 */
export function thresholdToMinutes(rule: ReminderRuleDefinition, threshold: number): number {
  return rule.unit === "hours" ? threshold * 60 : threshold * 1440;
}

/** 数据库分钟 → 界面阈值 */
export function thresholdFromMinutes(rule: ReminderRuleDefinition, minutes: number): number {
  return rule.unit === "hours" ? Math.round(minutes / 60) : Math.round(minutes / 1440);
}
