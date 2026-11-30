/** 个人工作台可见组件清单：服务端与客户端共用，存储于 user_ui_prefs */

export const WORKBENCH_PAGE_KEY = "workbench.prefs";

export interface WorkbenchMyAccounts {
  total: number;
  privateCount: number;
  keyCount: number;
  newThisMonth: number;
  poolAvailable: number;
}

export interface WorkbenchTodo {
  contractApprovals: number | null;
  claimRequests: number | null;
  reminders: number | null;
  overdueReceivables: number | null;
  unrepliedMails: number | null;
}

/** 红线告警：未处理且 severity=critical、或已升级到 L1 的提醒 */
export interface WorkbenchRedlineItem {
  id: string;
  ruleLabel: string;
  summary: string;
  dueAt: string | null;
  severity: string;
}

export interface WorkbenchRedline {
  total: number;
  items: WorkbenchRedlineItem[];
}

export interface WorkbenchFollowUp {
  id: string;
  accountId: string;
  accountName: string;
  subject: string;
  channel: string;
  nextFollowAt: string;
}

export interface WorkbenchTeam {
  members: number;
  accounts: number;
  monthContracts: number;
  monthAmount: string;
}

/** 近一年的按日成交聚合，供前端按时间范围再聚合为按天/按月趋势 */
export interface WorkbenchTrendPoint {
  day: string;
  orders: number;
  amountCny: string;
}

/** 我的客户按等级分布（编码已映射成显示名称） */
export interface WorkbenchGradeBucket {
  label: string;
  total: number;
}

export const WORKBENCH_WIDGETS: { key: string; label: string; desc: string }[] = [
  { key: "quick", label: "快捷入口", desc: "常用页面与新建动作的快捷跳转" },
  {
    key: "redline",
    label: "红线告警",
    desc: "未处理且严重级别为 critical、或已升级到 L1 的提醒（仅 L1 可见）",
  },
  { key: "myAccounts", label: "我的客户", desc: "私海客户、重点客户与本月新增" },
  { key: "todo", label: "待办提醒", desc: "待审批合同、领用申请、提醒中心、逾期应收与未回复邮件" },
  { key: "followUps", label: "今日跟进", desc: "计划跟进时间已到或今天到期的联系记录" },
  { key: "team", label: "团队概览", desc: "可见范围内的成员、客户与本年月度成交" },
];

export const WORKBENCH_WIDGET_KEYS = WORKBENCH_WIDGETS.map((item) => item.key);

export type WorkbenchWidgetKey = (typeof WORKBENCH_WIDGETS)[number]["key"];

/** 缺省全开；显式空数组表示用户主动全部隐藏 */
export function parseWidgetPrefs(raw: unknown): string[] {
  const widgets = (raw as { widgets?: unknown } | null | undefined)?.widgets;
  if (!Array.isArray(widgets)) {
    return [...WORKBENCH_WIDGET_KEYS];
  }
  return widgets.filter((item): item is string => WORKBENCH_WIDGET_KEYS.includes(item as string));
}
