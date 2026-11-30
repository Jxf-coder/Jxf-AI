/** 团队提醒看板的共享类型（服务端加载与客户端轮询共用） */

export interface ReminderBoardCounts {
  open: number;
  critical: number;
  escalated: number;
  overdue: number;
}

export interface ReminderBoardRow {
  id: string;
  ruleKey: string;
  ruleLabel: string;
  summary: string;
  severity: string;
  status: string;
  assigneeName: string;
  dueAt: string;
  createdAt: string;
  /** 打开至今天数（用于展示与加权排序） */
  daysOpen: number;
  /** 加权分：升级层级 × 100 + 停留天数 × 10 + 严重度 */
  score: number;
  escalationLevel: number;
  href: string;
}

export interface ReminderBoardPerson {
  name: string;
  open: number;
  maxDays: number;
}

export interface ReminderBoardTrendPoint {
  day: string;
  created: number;
  closed: number;
}

export interface ReminderBoard {
  counts: ReminderBoardCounts;
  rows: ReminderBoardRow[];
  people: ReminderBoardPerson[];
  trend: ReminderBoardTrendPoint[];
  /** ISO 时间，供客户端显示「更新于」 */
  generatedAt: string;
}
