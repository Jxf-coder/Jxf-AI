/**
 * 提醒规则目录：10 条规则的定义与默认阈值。
 *
 * 数据库 reminder_rules 只保存部门级覆盖；没有覆盖时用这里的默认值。
 * 时间类阈值统一以「分钟」落库，界面按 unit 在小时 / 天 / 提前天数之间换算；
 * percent 规则（群发退信率）不支持部门覆盖，避免复用分钟列造成语义污染。
 */

export type ReminderSeverity = "normal" | "high" | "critical";
export type ReminderThresholdUnit = "hours" | "days" | "percent" | "days_before";
export type ReminderChannel = "inapp" | "email" | "im";
export type ReminderTargetType =
  | "customer"
  | "mail"
  | "quote"
  | "contract"
  | "sample"
  | "receivable"
  | "interaction"
  | "campaign";

export interface ReminderRuleDefinition {
  key: string;
  label: string;
  description: string;
  severity: ReminderSeverity;
  /** 与 reminders.target_type 对齐 */
  targetType: ReminderTargetType;
  /** 默认阈值，单位由 unit 决定 */
  threshold: number;
  unit: ReminderThresholdUnit;
  min: number;
  max: number;
  /** 阈值含义，用于界面文案 */
  thresholdLabel: string;
  /** 阈值补充说明（如按客户等级分级） */
  thresholdHint?: string;
  /** 是否允许部门覆盖；percent 规则暂不支持 */
  overridable: boolean;
  /** 按客户等级的分级阈值（单位同 unit），仅 crm.no_followup 使用 */
  thresholdByGrade?: Record<"A" | "B" | "C" | "D", number>;
  /** 次级阈值（如报价到期前提醒），不参与部门覆盖 */
  secondaryThreshold?: number;
  /** 默认投递渠道（投递层接入后生效） */
  channels: ReminderChannel[];
  /** 是否强提醒（绕过订阅与免打扰） */
  strong: boolean;
}

export interface ReminderRuleConfig extends ReminderRuleDefinition {
  enabled: boolean;
  configured: boolean;
}

export const REMINDER_RULES: ReminderRuleDefinition[] = [
  {
    key: "crm.no_followup",
    label: "建档后未跟进",
    description: "客户建档后超过阈值仍没有任何联系记录时，提醒该客户的负责人。",
    severity: "normal",
    targetType: "customer",
    threshold: 30,
    unit: "days",
    min: 1,
    max: 90,
    thresholdLabel: "未跟进超过",
    thresholdHint: "默认按客户等级：A 3 天 / B 7 天 / C 14 天 / D 30 天；设置部门阈值后所有等级统一按该天数生效。",
    overridable: true,
    thresholdByGrade: { A: 3, B: 7, C: 14, D: 30 },
    channels: ["inapp", "im"],
    strong: false,
  },
  {
    key: "crm.silent",
    label: "客户长期沉默",
    description: "有历史联系记录、但最后一次互动后长期没有新进展时提醒负责人。",
    severity: "normal",
    targetType: "customer",
    threshold: 30,
    unit: "days",
    min: 7,
    max: 180,
    thresholdLabel: "最后互动超过",
    thresholdHint: "按自然月滚动，同一客户每月最多提醒一次。",
    overridable: true,
    channels: ["inapp", "email"],
    strong: false,
  },
  {
    key: "mail.no_reply",
    label: "入站邮件未回复",
    description: "客户邮件超过阈值仍未回复时，提醒该客户的负责人。",
    severity: "normal",
    targetType: "mail",
    threshold: 24,
    unit: "hours",
    min: 1,
    max: 168,
    thresholdLabel: "未回复超过",
    overridable: true,
    channels: ["inapp", "im"],
    strong: false,
  },
  {
    key: "quote.no_response",
    label: "报价发出无响应",
    description: "报价发出超过阈值仍无客户响应时提醒；并在有效期前 2 天再次提醒。",
    severity: "high",
    targetType: "quote",
    threshold: 7,
    unit: "days",
    min: 1,
    max: 30,
    thresholdLabel: "发出超过",
    thresholdHint: "另在报价有效期前 2 天再提醒一次。",
    overridable: true,
    secondaryThreshold: 2,
    channels: ["inapp", "email"],
    strong: false,
  },
  {
    key: "contract.receivable_due",
    label: "合同收款到期",
    description: "应收到期前提前提醒，逾期后再次提醒合同业务员。",
    severity: "high",
    targetType: "receivable",
    threshold: 3,
    unit: "days",
    min: 0,
    max: 30,
    thresholdLabel: "到期前",
    overridable: true,
    channels: ["inapp", "im"],
    strong: false,
  },
  {
    key: "crm.protection_expiring",
    label: "客户保护期即将到期",
    description: "客户保护期即将到期时提醒负责人及时跟进或续期。",
    severity: "high",
    targetType: "customer",
    threshold: 7,
    unit: "days",
    min: 1,
    max: 30,
    thresholdLabel: "剩余不足",
    overridable: true,
    channels: ["inapp"],
    strong: false,
  },
  {
    key: "sample.no_feedback",
    label: "样品寄出无反馈",
    description: "寄样后长期没有回执或跟进记录时，提醒寄样业务员。",
    severity: "normal",
    targetType: "sample",
    threshold: 14,
    unit: "days",
    min: 1,
    max: 90,
    thresholdLabel: "寄出超过",
    overridable: true,
    channels: ["inapp"],
    strong: false,
  },
  {
    key: "campaign.bounce_rate",
    label: "群发退信率超阈值",
    description: "群发任务完成或已发满 20 封后，硬退信率超过阈值时提醒任务创建人。",
    severity: "high",
    targetType: "campaign",
    threshold: 5,
    unit: "percent",
    min: 1,
    max: 50,
    thresholdLabel: "退信率超过",
    overridable: false,
    channels: ["inapp", "email"],
    strong: false,
  },
  {
    key: "crm.key_pending_timeout",
    label: "重点池候选待确认超时",
    description: "重点池候选在确认期限前 24 小时仍未确认时触发强提醒，到期自动回落公共池。",
    severity: "critical",
    targetType: "customer",
    threshold: 1,
    unit: "days_before",
    min: 0,
    max: 7,
    thresholdLabel: "到期前",
    overridable: true,
    channels: ["inapp", "email", "im"],
    strong: true,
  },
  {
    key: "crm.next_follow_due",
    label: "计划跟进到期",
    description: "联系记录的计划跟进时间到期后，提醒该记录的负责人。",
    severity: "normal",
    targetType: "interaction",
    threshold: 0,
    unit: "days",
    min: 0,
    max: 30,
    thresholdLabel: "到期后",
    overridable: true,
    channels: ["inapp"],
    strong: false,
  },
];

export function reminderRuleByKey(key: string): ReminderRuleDefinition | undefined {
  return REMINDER_RULES.find((rule) => rule.key === key);
}

/** 强提醒规则：绕过免打扰，24 小时催办、3 天升级 */
export function isStrongReminderRule(key: string): boolean {
  return REMINDER_RULES.some((rule) => rule.key === key && rule.strong);
}

export function normalizeSeverity(value: unknown): ReminderSeverity {
  return value === "high" || value === "critical" ? value : "normal";
}

/** 界面阈值 → 数据库分钟；percent 规则按原值保存（仅兼容历史行，界面不允许覆盖） */
export function thresholdToMinutes(rule: ReminderRuleDefinition, threshold: number): number {
  if (rule.unit === "hours") {
    return threshold * 60;
  }
  if (rule.unit === "days" || rule.unit === "days_before") {
    return threshold * 1440;
  }
  return threshold;
}

/** 数据库分钟 → 界面阈值 */
export function thresholdFromMinutes(rule: ReminderRuleDefinition, minutes: number): number {
  if (rule.unit === "hours") {
    return Math.round(minutes / 60);
  }
  if (rule.unit === "days" || rule.unit === "days_before") {
    return Math.round(minutes / 1440);
  }
  return minutes;
}

/** 界面单位文案 */
export function thresholdUnitLabel(rule: ReminderRuleDefinition): string {
  if (rule.unit === "hours") return "小时";
  if (rule.unit === "percent") return "%";
  if (rule.unit === "days_before") return "天（提前）";
  return "天";
}

export function isThresholdOverridable(rule: ReminderRuleDefinition): boolean {
  return rule.overridable;
}
