/**
 * 客户档案合并：可合并字段目录与字段级选择规则。
 *
 * 前端（合并弹窗）与服务端（预览 / 提交）共用同一份字段清单，
 * 字段名与 app.crm_merge_accounts 的白名单列名完全一致，避免前后端口径漂移。
 *
 * 选择语义：
 *   target = 保留主档案（最终保留的那一侧）的值，默认项
 *   source = 采用被合并档案（合并后归档的那一侧）的值
 *   concat = 主档案 + 空行 + 被合并档案，仅长文本字段可用
 */

import type { SocialLink } from "./social-links";

export type MergeChoice = "target" | "source" | "concat";

export interface MergeFieldDef {
  /** crm_accounts 列名，同时也是 choices 的键 */
  key: string;
  label: string;
  /** 允许「合并拼接」的长文本字段 */
  concat?: boolean;
}

/** 可合并字段：不含客户名称与编码（主档案身份不允许被覆盖） */
export const MERGE_FIELDS: MergeFieldDef[] = [
  { key: "region", label: "国家 / 地区" },
  { key: "source", label: "客户来源" },
  { key: "customer_type", label: "客户类型" },
  { key: "grade", label: "客户等级" },
  { key: "company_name", label: "公司名称" },
  { key: "email", label: "电子邮箱" },
  { key: "website", label: "公司网址" },
  { key: "address", label: "地址", concat: true },
  { key: "sales_region", label: "销售区域" },
  { key: "enterprise_type", label: "企业类型" },
  { key: "brand", label: "品牌" },
  { key: "sales_channel", label: "销售渠道" },
  { key: "main_products", label: "主营产品", concat: true },
  { key: "interested_products", label: "关注产品" },
  { key: "competitors", label: "竞争对手" },
  { key: "annual_revenue", label: "年营收" },
  { key: "employee_count", label: "员工人数" },
  { key: "founded_year", label: "成立年份" },
  { key: "market_contact", label: "市场联系人" },
  { key: "purchase_frequency", label: "采购频率" },
  { key: "required_quality", label: "质量要求" },
  { key: "traffic_content", label: "流量内容" },
  { key: "fax", label: "传真" },
  { key: "postal_code", label: "邮政编码" },
  { key: "analysis", label: "分析与备注", concat: true },
  { key: "inquiry_content", label: "询盘内容", concat: true },
];

const FIELD_BY_KEY = new Map(MERGE_FIELDS.map((field) => [field.key, field]));
const CHOICES = new Set<MergeChoice>(["target", "source", "concat"]);

export interface MergeAccountSnapshot {
  id: string;
  code: string;
  name: string;
  /** 键为 MERGE_FIELDS[].key，值统一转成字符串（空值为 ""） */
  values: Record<string, string>;
  socialLinks: SocialLink[];
}

export interface MergeRow extends MergeFieldDef {
  mainValue: string;
  mergedValue: string;
  /** 双方都有值且不一致 */
  conflict: boolean;
}

/**
 * 默认选择：主档案为空、被合并档案有值时补全（避免信息丢失）；
 * 其余情况一律保留主档案，冲突字段交给业务员逐行确认。
 */
export function defaultMergeChoice(mainValue: string, mergedValue: string): MergeChoice {
  if (!mainValue.trim() && mergedValue.trim()) {
    return "source";
  }
  return "target";
}

export function buildMergeRows(
  main: MergeAccountSnapshot,
  merged: MergeAccountSnapshot,
): MergeRow[] {
  return MERGE_FIELDS.map((field) => {
    const mainValue = main.values[field.key] ?? "";
    const mergedValue = merged.values[field.key] ?? "";
    return {
      ...field,
      mainValue,
      mergedValue,
      conflict:
        mainValue.trim().length > 0 &&
        mergedValue.trim().length > 0 &&
        mainValue.trim() !== mergedValue.trim(),
    };
  });
}

/** 服务端兜底：只保留白名单字段与合法取值，未知键与非法值一律丢弃 */
export function sanitizeMergeChoices(raw: unknown): Record<string, MergeChoice> {
  if (!raw || typeof raw !== "object") {
    return {};
  }
  const result: Record<string, MergeChoice> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const field = FIELD_BY_KEY.get(key);
    if (!field || typeof value !== "string" || !CHOICES.has(value as MergeChoice)) {
      continue;
    }
    const choice = value as MergeChoice;
    if (choice === "concat" && !field.concat) {
      continue;
    }
    result[key] = choice;
  }
  return result;
}

// ---------------------------------------------------------------------------
// 合并执行结果与审计：直接合并与「申请-审批」两条路径共用
// ---------------------------------------------------------------------------

/** app.crm_merge_accounts 的返回结构（计数 + 字段选择日志） */
export interface MergeStats {
  merge_id?: string;
  source_code?: string;
  target_code?: string;
  contacts?: number;
  contact_duplicates?: number;
  interactions?: number;
  mail_messages?: number;
  customer_products?: number;
  documents?: number;
  quotes?: number;
  contracts?: number;
  samples?: number;
  sample_shipments?: number;
  complaints?: number;
  bank_accounts?: number;
  credit_insurances?: number;
  social_links?: number;
  field_choices?: Record<string, string>;
  /** 非「保留主档案」的字段明细，供修改历史逐行展示 */
  field_changes?: { field: string; from: string; to: string }[];
}

export interface MergeAuditChange {
  field: string;
  label: string;
  from: string;
  to: string;
}

/** 合并结果的中文摘要：同时用于操作提示与主档案修改历史 */
export function summarizeMerge(stats: MergeStats): string {
  const parts: string[] = [];
  if (stats.contacts) parts.push(`联系人 ${stats.contacts}`);
  if (stats.interactions) parts.push(`联系记录 ${stats.interactions}`);
  if (stats.mail_messages) parts.push(`归档邮件 ${stats.mail_messages}`);
  if (stats.customer_products) parts.push(`商品信息 ${stats.customer_products}`);
  if (stats.documents) parts.push(`文档 ${stats.documents}`);
  if (stats.quotes) parts.push(`报价 ${stats.quotes}`);
  if (stats.contracts) parts.push(`合同 ${stats.contracts}`);
  const shipments = (stats.samples ?? 0) + (stats.sample_shipments ?? 0);
  if (shipments) parts.push(`寄样 ${shipments}`);
  if (stats.complaints) parts.push(`投诉 ${stats.complaints}`);
  const finance = (stats.bank_accounts ?? 0) + (stats.credit_insurances ?? 0);
  if (finance) parts.push(`银行/信保 ${finance}`);
  if (stats.social_links) parts.push(`社媒链接 ${stats.social_links}`);
  const duplicateNote = stats.contact_duplicates
    ? `，去重跳过 ${stats.contact_duplicates} 位重复联系人`
    : "";
  return `已把 ${stats.source_code ?? "被合并档案"} 并入 ${stats.target_code ?? "主档案"}${
    parts.length > 0 ? `：${parts.join("、")}` : ""
  }${duplicateNote}`;
}

/** 修改历史里的变更明细：被合并档案 + 字段选择 + 原因 + 迁移统计 */
export function buildMergeChanges(stats: MergeStats, reason: string): MergeAuditChange[] {
  const labels = new Map(MERGE_FIELDS.map((field) => [field.key, field.label]));
  return [
    {
      field: "source_code",
      label: "被合并档案",
      from: stats.source_code ?? "",
      to: "已归档并并入主档案",
    },
    ...(stats.field_changes ?? []).map((change) => ({
      field: change.field,
      label: labels.get(change.field) ?? change.field,
      from: change.from,
      to: change.to,
    })),
    { field: "reason", label: "合并原因", from: "", to: reason },
    { field: "counts", label: "迁移统计", from: "", to: summarizeMerge(stats) },
  ];
}

// ---------------------------------------------------------------------------
// 合并申请：列表展示与审批预览的共享结构
// ---------------------------------------------------------------------------

/** 待迁移关联数据统计（审批预览用） */
export interface MergeTransferCounts {
  contacts: number;
  contactDuplicates: number;
  interactions: number;
  mailMessages: number;
  customerProducts: number;
  documents: number;
  quotes: number;
  contracts: number;
  samples: number;
  complaints: number;
  bankAccounts: number;
  creditInsurances: number;
  socialLinks: number;
}

export const MERGE_TRANSFER_LABELS: { key: keyof MergeTransferCounts; label: string }[] = [
  { key: "contacts", label: "联系人" },
  { key: "contactDuplicates", label: "重复联系人（不迁移）" },
  { key: "interactions", label: "联系记录" },
  { key: "mailMessages", label: "归档邮件" },
  { key: "customerProducts", label: "商品信息" },
  { key: "documents", label: "相关文档" },
  { key: "quotes", label: "报价" },
  { key: "contracts", label: "成交合同" },
  { key: "samples", label: "寄样" },
  { key: "complaints", label: "投诉" },
  { key: "bankAccounts", label: "银行账户" },
  { key: "creditInsurances", label: "中信保" },
  { key: "socialLinks", label: "社媒链接" },
];

/** 档案详情页 / 审批中心共用的合并申请视图 */
export interface MergeRequestView {
  id: string;
  sourceId: string;
  sourceCode: string;
  sourceName: string;
  targetId: string;
  targetCode: string;
  targetName: string;
  reason: string;
  requesterName: string;
  requesterLevel: string;
  createdAt: string;
  /** 当前档案是否是被合并档案（source） */
  isSource: boolean;
  /** 当前查看人是否可以审批这条申请 */
  canDecide: boolean;
}

/** 审批预览：申请信息 + 双方字段快照 + 待迁移数据统计 */
export interface MergeRequestDetail {
  id: string;
  status: string;
  reason: string;
  requesterName: string;
  requesterLevel: string;
  createdAt: string;
  source: { id: string; code: string; name: string };
  target: { id: string; code: string; name: string };
  choices: Record<string, MergeChoice>;
  /** 被合并档案快照；档案已归档/已合并或超出可见范围时为 null */
  sourceSnapshot: MergeAccountSnapshot | null;
  /** 主档案快照 */
  targetSnapshot: MergeAccountSnapshot | null;
  counts: MergeTransferCounts;
  canDecide: boolean;
  blockedReason: string;
}

