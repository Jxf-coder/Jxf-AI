"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";

import { useEffect, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";

import { ArrowLeftRight, ChevronDown, Clock, Copy, History, Mail, Paperclip, Search, Share2, SlidersHorizontal } from "lucide-react";

import { ColumnSettingsModal, type ColumnSettingItem } from "../../accounts/ColumnSettingsModal";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Drawer } from "@/components/ui/drawer";
import { CountrySelect } from "@/components/crm/CountrySelect";
import { ProductInterestPicker } from "@/components/crm/ProductInterestPicker";
import { SocialLinksEditor } from "@/components/crm/SocialLinksEditor";

import { auditActionLabel } from "@/lib/audit/labels";
import { ARCHIVE_TABS } from "@/lib/crm/archive-tabs";
import { extractEnglishName } from "@/lib/crm/outward-format";
import { splitProductInterests } from "@/lib/crm/product-interest";
import { normalizeSocialLinks, type SocialLink } from "@/lib/crm/social-links";

import { Modal } from "@/components/ui/modal";
import { Pagination } from "@/components/ui/pagination";
import { Select } from "@/components/ui/select";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { Tabs } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { useColumnResize } from "@/components/ui/use-column-resize";

import type { CustomerProductRow, ProductOption } from "./AccountProductsTab";
import type { BankAccountRow, ComplaintRow, CreditInsuranceRow } from "./credit-types";

/**
 * 子页签与重型弹层按需加载：只在对应页签/弹层真正打开时才请求对应 chunk，
 * 降低客户档案详情的首屏体积与 dev 编译负担（默认页签不再连带打包全部子页签）。
 * 子页签给出统一骨架，避免 chunk 到位前出现空白抖动。
 */
function TabSkeleton() {
  return (
    <SkeletonGroup label="正在加载客户档案内容">
      <Skeleton className="h-40 rounded-2xl border border-hairline bg-white/60" />
    </SkeletonGroup>
  );
}
const AccountProductsTab = dynamic(() => import("./AccountProductsTab").then((mod) => mod.AccountProductsTab), {
  loading: TabSkeleton,
});
const AccountBankTab = dynamic(() => import("./AccountBankTab").then((mod) => mod.AccountBankTab), {
  loading: TabSkeleton,
});
const AccountComplaintsTab = dynamic(
  () => import("./AccountComplaintsTab").then((mod) => mod.AccountComplaintsTab),
  { loading: TabSkeleton },
);
const AccountInsuranceTab = dynamic(
  () => import("./AccountInsuranceTab").then((mod) => mod.AccountInsuranceTab),
  { loading: TabSkeleton },
);
import {
  actions,
  badge,
  btnBlue,
  btnGhost,
  card,
  cardDesc,
  cardHead,
  cardSurface,
  cardTitle,
  divider,
  fieldLabel,
  formGrid,
  gradeBadge,
  headerRow,
  input,
  inputInline,
  inputInvalid,
  meta,
  pageSubtitle,
  pageTitle,
  pageWrap,
  segmented,
  segmentedActive,
  segmentedIdle,
} from "@/components/knowledge/tokens";
import { EmptyState } from "@/components/knowledge/EmptyState";
import {
  DEFAULT_RELEASE_REASON_CODE,
  DEFAULT_RELEASE_REASONS,
  type CrmDictionaryFieldOptions,
} from "@/lib/crm/dictionary";
import {
  buildMergeRows,
  defaultMergeChoice,
  type MergeAccountSnapshot,
  type MergeChoice,
  type MergeRequestView,
  type MergeRow,
} from "@/lib/crm/account-merge";
import type { DedupField, DedupWarning } from "@/lib/crm/dedup";
import type { MailAccountOption, MailMessageDetail } from "@/lib/mail/types";

import {
  checkAccountDedup,
  checkContactDedup,
  claimAccount,
  createContact,
  createInteraction,
  deleteContact,
  deleteInteraction,
  mergeAccount,
  releaseAccount,
  requestClaimAccount,
  updateAccount,
  updateContact,
  updateInteraction,
} from "../../accounts/actions";
import { deleteAccountDocument } from "./documents-actions";
import { extractInquiryFromMails } from "./inquiry-actions";
import { loadAccountInteractions, type InteractionLogRow } from "./interaction-actions";
import { loadMergePreview, searchMergeCandidates } from "./merge-actions";
import { shareAccountRead, unshareAccountRead } from "./share-actions";
import { openMailMessage } from "../../mail/actions";

export interface AccountDetail {
  id: string;
  code: string;
  name: string;
  companyName: string;
  /** 对外单据使用的英文公司名称 */
  companyNameEn: string;
  region: string;
  country: string;
  address: string;
  /** 对外单据使用的英文地址 */
  addressEn: string;
  email: string;
  phone: string;
  website: string;
  fax: string;
  postalCode: string;
  salesRegion: string;
  enterpriseType: string;
  brand: string;
  salesChannel: string;
  source: string;
  grade: string;
  customerType: string;
  mainProducts: string;
  interestedProducts: string;
  competitors: string;
  annualRevenue: string;
  employeeCount: string;
  foundedYear: string;
  marketContact: string;
  purchaseFrequency: string;
  requiredQuality: string;
  trafficContent: string;
  analysis: string;
  /** 询盘内容：新增必填，编辑页可从归档邮件提取后人工修改 */
  inquiryContent: string;
  /** 社媒链接：{ platform, url, note } 数组 */
  socialLinks: SocialLink[];
  contactStatus: string;
  dealStatus: string;
  poolStatus: string;
  ownerName: string;
  createdAt: string;
  updatedAt: string;
}

export interface ContactRow {
  id: string;
  name: string;
  jobTitle: string;
  roleType: string;
  mobile: string;
  phone: string;
  email: string;
  wechat: string;
  whatsapp: string;
  isPrimary: boolean;
}

export interface HistoryEntry {
  action: string;
  actorName: string;
  createdAt: string;
  payload: Record<string, unknown>;
}

export interface MergeCandidate {
  id: string;
  code: string;
  name: string;
}

export interface InteractionRow {
  id: string;
  purpose: string;
  direction: string;
  channel: string;
  occurredAt: string;
  nextFollowAt: string | null;
  subject: string;
  content: string;
  status: string;
  isOpportunity: boolean;
  interestedProducts: string;
  category: string;
  contactId: string;
  contactName: string;
  ownerName: string;
  /** 邮件渠道记录对应的邮件 ID；非邮件记录为空字符串 */
  mailMessageId: string;
}

export interface DocumentRow {
  id: string;
  name: string;
  mime: string;
  sizeBytes: number;
  uploaderName: string;
  createdAt: string;
}

export interface QuoteHistoryRow {
  id: string;
  code: string;
  quoteDate: string;
  validUntil: string;
  status: string;
  currency: string;
  totalAmount: string;
  revisionNo: number;
  contractCode: string;
}

export interface DealHistoryRow {
  id: string;
  code: string;
  contractDate: string;
  latestShipDate: string;
  status: string;
  executionStatus: string;
  currency: string;
  totalAmount: string;
}

export interface ShipmentHistoryRow {
  id: string;
  contractCode: string;
  invoiceNo: string;
  shipDate: string;
  transportMode: string;
  portLoading: string;
  portDestination: string;
  currency: string;
  amount: string;
}

export interface SampleHistoryRow {
  id: string;
  code: string;
  shipDate: string;
  targetType: string;
  status: string;
  courierCompany: string;
  trackingNo: string;
  receiverName: string;
  currency: string;
  sampleFee: string;
  courierFee: string;
  itemCount: number;
}

const SAMPLE_TARGET_TEXT: Record<string, string> = {
  customer: "给客户寄样",
  supplier: "给供应商寄样",
  general: "普通寄件",
};

const SAMPLE_STATUS_TEXT: Record<string, string> = {
  requested: "已登记",
  preparing: "备样中",
  shipped: "已寄出",
  received: "已签收",
  returned: "已退回",
  cancelled: "已作废",
};

const QUOTE_STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  sent: "已发送",
  accepted: "客户已确认",
  rejected: "已拒绝",
  expired: "已过期",
  converted: "已转合同",
  archived: "已归档",
};

const CONTRACT_STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  revising: "修改中",
  pending_approval: "待审批",
  approved: "已审批",
  rejected: "审批退回",
  shipping: "出货中",
  completed: "已完成",
  cancelled: "作废",
  archived: "已归档",
};

const EXECUTION_LABEL: Record<string, string> = {
  not_started: "未执行",
  partial: "部分出运",
  completed: "出运完成",
};

function moneyText(currency: string, amount: string): string {
  const parsed = Number(amount);
  if (!Number.isFinite(parsed)) {
    return `${currency} 0.00`;
  }
  return `${currency} ${parsed.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const CHANNEL_LABEL: Record<string, string> = {
  call: "电话",
  mail: "邮件",
  wechat: "微信",
  whatsapp: "WhatsApp",
  meeting: "会面",
  note: "备注",
  task: "任务",
};

const PURPOSE_OPTIONS = [
  "确认产品",
  "报价",
  "议价",
  "提供样品",
  "催客户下单",
  "确认订单",
  "确认交期",
  "确认验货",
  "催收货款",
  "售后",
  "其他",
];

const CONTACT_STATUS_LABEL: Record<string, string> = {
  untouched: "未联系",
  mailed: "已发邮件",
  wechat: "已加微信",
  replied: "已回复",
  no_reply: "未回复",
  unreachable: "联系不上",
};

const DEAL_STATUS_LABEL: Record<string, string> = {
  potential: "潜在",
  quoting: "报价中",
  negotiating: "洽谈中",
  won: "已成交",
  lost: "已丢单",
};

const POOL_LABEL: Record<string, string> = {
  private: "私海",
  public: "公海",
  key_pending: "重点候选",
  key: "重点池",
};

/** 联系记录表自己的列定义与存储键，不与客户查询 / 公共池 / 档案列表的配置互相覆盖 */
type ContactLogColumnKey =
  | "contact"
  | "subject"
  | "summary"
  | "occurredAt"
  | "purpose"
  | "direction"
  | "channel"
  | "opportunity"
  | "status"
  | "owner";

const CONTACT_LOG_COLUMNS: {
  key: ContactLogColumnKey;
  label: string;
  width: number;
  minWidth: number;
  maxWidth: number;
  required?: boolean;
}[] = [
  { key: "contact", label: "联系人", width: 110, minWidth: 80, maxWidth: 200 },
  { key: "subject", label: "跟进主题", width: 200, minWidth: 140, maxWidth: 360, required: true },
  { key: "summary", label: "备注 / 跟进摘要", width: 280, minWidth: 160, maxWidth: 560 },
  { key: "occurredAt", label: "跟进时间", width: 132, minWidth: 120, maxWidth: 260 },
  { key: "purpose", label: "目的", width: 90, minWidth: 70, maxWidth: 180 },
  { key: "direction", label: "方向", width: 64, minWidth: 56, maxWidth: 120 },
  { key: "channel", label: "方式", width: 88, minWidth: 70, maxWidth: 160 },
  { key: "opportunity", label: "商机", width: 60, minWidth: 52, maxWidth: 120 },
  { key: "status", label: "状态", width: 82, minWidth: 70, maxWidth: 140 },
  { key: "owner", label: "销售员", width: 84, minWidth: 64, maxWidth: 160 },
];

const CONTACT_LOG_COLUMN_DEFINITIONS = CONTACT_LOG_COLUMNS.map((column) => ({
  key: column.key,
  label: column.label,
  minWidth: column.minWidth,
  maxWidth: column.maxWidth,
  required: column.required,
}));

const CONTACT_LOG_COLUMN_BY_KEY = new Map(
  CONTACT_LOG_COLUMNS.map((column) => [column.key, column]),
);

/** 联系记录专属存储键 */
const CONTACT_LOG_STORAGE_KEY = "crm_contact_logs_columns_config";
/** 联系记录单页上限（服务端分页） */
const LOG_PAGE_SIZE = 30;
/** 默认可视高度展示 10 条，超过后再内部滚动 */
const LOG_VISIBLE_ROWS = 10;

/** 分页页签：页数较多时折叠为「首尾 + 当前页附近」 */
function logPageButtons(current: number, total: number): (number | "…")[] {
  if (total <= 7) {
    return Array.from({ length: total }, (_, index) => index + 1);
  }
  const picked = [...new Set([1, total, current - 1, current, current + 1])]
    .filter((page) => page >= 1 && page <= total)
    .sort((left, right) => left - right);
  const output: (number | "…")[] = [];
  let previous = 0;
  for (const page of picked) {
    if (previous && page - previous > 1) {
      output.push("…");
    }
    output.push(page);
    previous = page;
  }
  return output;
}

const LOG_DIRECTION_TABS = [
  { value: "", label: "全部" },
  { value: "out", label: "出" },
  { value: "in", label: "进" },
] as const;

const LOG_KIND_TABS = [
  { value: "all", label: "全部" },
  { value: "mail", label: "邮件" },
  { value: "other", label: "其它" },
] as const;

/** 快速录入的胶囊选项（方向 / 方式 / 状态） */
const LOG_DIRECTION_OPTIONS: { value: string; label: string }[] = [
  { value: "out", label: "出（我方发起）" },
  { value: "in", label: "进（客户发起）" },
  { value: "internal", label: "内部沟通" },
];

const LOG_CHANNEL_OPTIONS: { value: string; label: string }[] = Object.entries(CHANNEL_LABEL).map(
  ([value, label]) => ({ value, label }),
);

const LOG_STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: "followed", label: "已跟进" },
  { value: "pending", label: "待跟进" },
];

function defaultContactLogSettings(): ColumnSettingItem<ContactLogColumnKey>[] {
  return CONTACT_LOG_COLUMNS.map((column) => ({
    key: column.key,
    visible: true,
    width: column.width,
  }));
}

function clampContactLogWidth(key: ContactLogColumnKey, width: number): number {
  const column = CONTACT_LOG_COLUMN_BY_KEY.get(key);
  if (!column) {
    return width;
  }
  return Math.max(column.minWidth, Math.min(column.maxWidth, Math.round(width)));
}

/** datetime-local 需要的本地时间字符串（不能用 toISOString，会偏 8 小时） */
function localDateTimeValue(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

const ROLE_LABEL: Record<string, string> = {
  decision: "决策人",
  tech: "技术",
  purchase: "采购",
  finance: "财务",
  other: "其他",
};

const EDIT_FIELDS: { name: keyof AccountDetail; label: string; wide?: boolean }[] = [
  { name: "name", label: "客户名称 *" },
  { name: "companyName", label: "公司名称" },
  { name: "companyNameEn", label: "客户名字" },
  // 国家 / 地区统一走 customer_region 字典（可搜索），不再单列「区域」；必填
  { name: "region", label: "国家 / 地区 *" },
  { name: "salesRegion", label: "销售区域" },
  { name: "source", label: "客户来源" },
  { name: "grade", label: "客户等级 *" },
  { name: "customerType", label: "客户类型 *" },
  { name: "enterpriseType", label: "企业类型" },
  { name: "brand", label: "品牌" },
  { name: "salesChannel", label: "销售渠道" },
  { name: "mainProducts", label: "主营产品" },
  { name: "interestedProducts", label: "关注产品" },
  { name: "purchaseFrequency", label: "采购频率" },
  { name: "requiredQuality", label: "质量要求" },
  { name: "trafficContent", label: "流量内容" },
  { name: "competitors", label: "竞争对手" },
  { name: "annualRevenue", label: "年营收" },
  { name: "employeeCount", label: "员工人数" },
  { name: "foundedYear", label: "成立年份" },
  { name: "email", label: "电子邮箱 *" },
  { name: "phone", label: "电话" },
  { name: "website", label: "公司网址" },
  { name: "fax", label: "传真" },
  { name: "postalCode", label: "邮政编码" },
  { name: "marketContact", label: "市场联系人" },
  { name: "address", label: "地址", wide: true },
  { name: "addressEn", label: "英文地址", wide: true },
  { name: "analysis", label: "分析与备注", wide: true },
];

/** 表单字段 → 数据库列名，与 actions.ts 的白名单保持一致 */
const COLUMN_OF: Record<string, string> = {
  name: "name",
  companyName: "company_name",
  companyNameEn: "company_name_en",
  region: "region",
  salesRegion: "sales_region",
  source: "source",
  grade: "grade",
  customerType: "customer_type",
  enterpriseType: "enterprise_type",
  brand: "brand",
  salesChannel: "sales_channel",
  mainProducts: "main_products",
  interestedProducts: "interested_products",
  purchaseFrequency: "purchase_frequency",
  requiredQuality: "required_quality",
  trafficContent: "traffic_content",
  competitors: "competitors",
  annualRevenue: "annual_revenue",
  employeeCount: "employee_count",
  foundedYear: "founded_year",
  email: "email",
  phone: "phone",
  website: "website",
  fax: "fax",
  postalCode: "postal_code",
  marketContact: "market_contact",
  address: "address",
  addressEn: "address_en",
  analysis: "analysis",
};

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  return date.toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** 业务日期（跟进日期 / 下次跟进）只显示年月日，避免把日期输入显示成 08:00 */
function formatDateOnly(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  return date.toLocaleDateString("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Bento 模块卡片：不带纵向外边距，交给网格控制间距 */
const BENTO_CARD = `${cardSurface} p-4 sm:p-5`;
/** 阅读态字段栅格：浅灰小标签 + 深色正文，列数随宽度自适应（桌面 4 列） */
const BENTO_FIELDS = "grid grid-cols-2 gap-x-4 gap-y-4 md:grid-cols-3 xl:grid-cols-4";

function Field({ label, value, multiline = false }: { label: string; value: string; multiline?: boolean }) {
  const empty = !value;
  return (
    <div className="min-w-0">
      <p className="text-[10.5px] font-medium tracking-[0.02em] text-zinc-400">{label}</p>
      <p
        title={empty ? undefined : value}
        className={`mt-1 text-[13px] leading-relaxed ${
          empty ? "text-zinc-300" : "text-zinc-900"
        } ${multiline ? "break-words" : "truncate"}`}
      >
        {empty ? "—" : value}
      </p>
    </div>
  );
}

/** 合并弹窗的字段选择胶囊：保留主档案 / 采用被合并 / 合并拼接 */
function MergeChoiceChip({
  active,
  disabled,
  onClick,
  children,
}: {
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
        active ? "bg-apple-blue text-white" : "bg-apple-canvas text-zinc-600 hover:bg-apple-hover-tint"
      }`}
    >
      {children}
    </button>
  );
}

export interface ShareMember {
  id: string;
  name: string;
  departmentName: string;
}

/** 快速录入用的胶囊选项组：点选即切换，避免下拉在窄弹窗里展开 */
function ChipGroup<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (next: T) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          aria-pressed={value === option.value}
          className={`rounded-full px-3 py-1 text-[12px] transition-colors ${
            value === option.value
              ? "bg-apple-blue-soft font-semibold text-apple-blue"
              : "bg-apple-canvas text-zinc-600 hover:text-zinc-900"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export interface AccountReadShare {
  id: string;
  granteeUserId: string;
  granteeName: string;
  validUntil: string | null;
  reason: string;
  createdAt: string;
}

export function AccountDetailClient({
  tab,
  account,
  contacts,
  history,
  historyTotal,
  historyPage,
  historyPageCount,
  interactions,
  interactionTotal,
  documents,
  quoteHistory,
  dealHistory,
  shipmentHistory,
  sampleHistory,
  complaints,
  bankAccounts,
  creditInsurances,
  canComplaintManage,
  canCreditPolicy,
  canCreditRead,
  canAuditRead,
  customerProducts,
  productOptions,
  productInterestOptions,
  canWriteProduct,
  dictOptions,
  canWrite,
  canMerge,
  canShare,
  canClaim,
  isL1,
  myLevel,
  hasPendingClaim,
  mergeCandidates,
  mergeRequests,
  shareMembers,
  shares,
  mailAccounts,
}: {
  /** 当前页签（由 URL ?tab= 决定，切换页签时服务端只取该页签的数据） */
  tab: string;
  account: AccountDetail;
  contacts: ContactRow[];
  history: HistoryEntry[];
  /** 修改历史总数与当前页码（服务端分页，单页 50 条） */
  historyTotal: number;
  historyPage: number;
  historyPageCount: number;
  interactions: InteractionRow[];
  /** 服务端分页：筛选后的总条数（用于分页页签） */
  interactionTotal: number;
  documents: DocumentRow[];
  quoteHistory: QuoteHistoryRow[];
  dealHistory: DealHistoryRow[];
  shipmentHistory: ShipmentHistoryRow[];
  sampleHistory: SampleHistoryRow[];
  complaints: ComplaintRow[];
  bankAccounts: BankAccountRow[];
  creditInsurances: CreditInsuranceRow[];
  canComplaintManage: boolean;
  canCreditPolicy: boolean;
  canCreditRead: boolean;
  /** 修改历史读取 audit_events，需要 audit:read */
  canAuditRead: boolean;
  customerProducts: CustomerProductRow[];
  productOptions: ProductOption[];
  /** 「感兴趣产品」候选：产品类别设置的类别名 */
  productInterestOptions: string[];
  canWriteProduct: boolean;
  dictOptions: CrmDictionaryFieldOptions;
  canWrite: boolean;
  canMerge: boolean;
  canShare: boolean;
  canClaim: boolean;
  isL1: boolean;
  /** 当前任用职级：决定合并是直接执行还是提交申请 */
  myLevel: "L1" | "L2" | "L3";
  hasPendingClaim: boolean;
  mergeCandidates: MergeCandidate[];
  /** 当前档案涉及的待审批合并申请 */
  mergeRequests: MergeRequestView[];
  shareMembers: ShareMember[];
  shares: AccountReadShare[];
  /** 可用于发信的邮箱（写邮件入口的数据源） */
  mailAccounts: MailAccountOption[];
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  /** 询盘内容在编辑抽屉里是受控文本域：便于「从归档邮件提取」回填，同时保留人工修改 */
  const [inquiryDraft, setInquiryDraft] = useState(account.inquiryContent);
  /** 客户名字：随客户名称自动提取英文，人工改过之后不再自动覆盖，清空后恢复自动 */
  const [editCompanyNameEn, setEditCompanyNameEn] = useState(account.companyNameEn);
  const editCompanyNameEnEdited = useRef(false);
  const [extractingInquiry, setExtractingInquiry] = useState(false);
  useEffect(() => {
    setInquiryDraft(account.inquiryContent);
  }, [account.inquiryContent]);
  const [contactOpen, setContactOpen] = useState(false);
  const [contactEditing, setContactEditing] = useState<ContactRow | null>(null);
  const [logFormOpen, setLogFormOpen] = useState(false);
  /** 编辑联系记录：为空表示新增 */
  const [editingLog, setEditingLog] = useState<InteractionLogRow | null>(null);
  const [formContactId, setFormContactId] = useState("");
  const [formChannel, setFormChannel] = useState("note");
  const [formDirection, setFormDirection] = useState("out");
  const [formPurpose, setFormPurpose] = useState("");
  const [formStatus, setFormStatus] = useState("followed");
  const [logDirection, setLogDirection] = useState("");
  const [logKind, setLogKind] = useState<"all" | "mail" | "other">("all");
  const [logPurpose, setLogPurpose] = useState("");
  const [logStatus, setLogStatus] = useState("");
  const [logOpportunity, setLogOpportunity] = useState("");
  const [logKeyword, setLogKeyword] = useState("");
  const [logQuery, setLogQuery] = useState("");
  /** 当前页联系记录（服务端分页，单页 30 条） */
  const [logRows, setLogRows] = useState<InteractionLogRow[]>(() => interactions);
  const [logTotal, setLogTotal] = useState(interactionTotal);
  const [logPage, setLogPage] = useState(1);
  const [logLoading, setLogLoading] = useState(false);
  const [pageInput, setPageInput] = useState("");
  /** 列表下方独立预览板块：单击选中后展示完整详情 */
  const [previewLog, setPreviewLog] = useState<InteractionLogRow | null>(null);
  const [previewMail, setPreviewMail] = useState<MailMessageDetail | null>(null);
  const [previewMailLoading, setPreviewMailLoading] = useState(false);
  const [logSettings, setLogSettings] =
    useState<ColumnSettingItem<ContactLogColumnKey>[]>(defaultContactLogSettings);
  const [logColumnsReady, setLogColumnsReady] = useState(false);
  const [logColumnsOpen, setLogColumnsOpen] = useState(false);
  const [deleteTargetLog, setDeleteTargetLog] = useState<InteractionLogRow | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ContactRow | null>(null);
  const [pendingDocument, setPendingDocument] = useState<DocumentRow | null>(null);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareGrantee, setShareGrantee] = useState("");
  const [shareValidUntil, setShareValidUntil] = useState("");
  const [shareReason, setShareReason] = useState("");
  const [shareError, setShareError] = useState("");
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  /** 撤销共享前的确认目标：避免误点直接断开他人只读权限 */
  const [pendingUnshare, setPendingUnshare] = useState<AccountReadShare | null>(null);
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [releaseReason, setReleaseReason] = useState("");
  /** 合并对比：被比较的候选客户（与当前档案二选一作为主档案） */
  const [mergeCandidateId, setMergeCandidateId] = useState("");
  const [mergeComparison, setMergeComparison] = useState<{
    account: MergeAccountSnapshot;
    candidate: MergeAccountSnapshot;
  } | null>(null);
  /** 互换主从：false = 当前档案是主档案，true = 当前档案是被合并档案 */
  const [mergeSwapped, setMergeSwapped] = useState(false);
  const [mergeChoices, setMergeChoices] = useState<Record<string, MergeChoice>>({});
  const [mergeLoading, setMergeLoading] = useState(false);
  const [mergeError, setMergeError] = useState("");
  const [mergeReason, setMergeReason] = useState("");
  /** 对比客户远程检索：null 表示沿用页面初始候选，数组表示服务端搜索结果 */
  const [mergeSearchResults, setMergeSearchResults] = useState<MergeCandidate[] | null>(null);
  const [mergeSearching, setMergeSearching] = useState(false);
  /** 已选中的对比客户：远程结果替换候选后仍能正确回显名称与编号 */
  const [mergeSelectedCandidate, setMergeSelectedCandidate] = useState<MergeCandidate | null>(null);
  const mergeSearchSeq = useRef(0);
  const mergeSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 卸载时清掉对比客户搜索的防抖定时器
  useEffect(
    () => () => {
      if (mergeSearchTimer.current) {
        clearTimeout(mergeSearchTimer.current);
      }
    },
    [],
  );
  /** 编辑抽屉内的保存校验提示（抽屉盖住页面级提示，需就地提示） */
  const [editError, setEditError] = useState("");
  /** 查重硬拦截：命中的字段与文案，字段标红并阻断保存 */
  const [editBlocked, setEditBlocked] = useState<{ field: DedupField; message: string } | null>(
    null,
  );
  /** 失焦早检：正在校验的字段与已校验值，避免同值重复请求 */
  const [editChecking, setEditChecking] = useState<"email" | "phone" | null>(null);
  const editCheckSeq = useRef(0);
  const editCheckedRef = useRef<Record<string, string>>({});
  /** 查重强提醒：确认后带 confirmWarnings 重新提交 */
  const [editWarning, setEditWarning] = useState<{
    fields: Record<string, string>;
    socialLinks: SocialLink[];
    warnings: DedupWarning[];
  } | null>(null);
  const [contactError, setContactError] = useState("");
  const [contactBlocked, setContactBlocked] = useState<{
    field: DedupField;
    message: string;
  } | null>(null);
  /** 联系人失焦早检：正在校验的字段与已校验值 */
  const [contactChecking, setContactChecking] = useState<DedupField | null>(null);
  const contactCheckSeq = useRef(0);
  const contactCheckedRef = useRef<Record<string, string>>({});
  const [contactWarning, setContactWarning] = useState<{
    payload: Parameters<typeof createContact>[0];
    contactId: string | null;
    warnings: DedupWarning[];
  } | null>(null);
  const [pending, startTransition] = useTransition();

  const activeTab = ARCHIVE_TABS.find((item) => item.key === tab) ?? ARCHIVE_TABS[0];

  // 合并对比：主档案（最终保留）与被合并档案（归档）随「互换主从」切换
  const mergeMain: MergeAccountSnapshot | null = mergeComparison
    ? mergeSwapped
      ? mergeComparison.candidate
      : mergeComparison.account
    : null;
  const mergeMerged: MergeAccountSnapshot | null = mergeComparison
    ? mergeSwapped
      ? mergeComparison.account
      : mergeComparison.candidate
    : null;
  const mergeRows: MergeRow[] =
    mergeMain && mergeMerged ? buildMergeRows(mergeMain, mergeMerged) : [];
  // 双方都为空的字段没有对比意义，直接不出现在表格里
  const mergeVisibleRows = mergeRows.filter(
    (row) => row.mainValue.trim().length > 0 || row.mergedValue.trim().length > 0,
  );
  const mergeConflictCount = mergeRows.filter((row) => row.conflict).length;
  const mergeAutoFilledCount = mergeRows.filter(
    (row) => defaultMergeChoice(row.mainValue, row.mergedValue) === "source",
  ).length;
  // 远程搜索结果替换候选后，把已选客户补回列表，避免触发器回退成显示 UUID
  const mergeCandidatesForSelect = (() => {
    const base = (mergeSearchResults ?? mergeCandidates).filter(
      (candidate) => candidate.id !== account.id,
    );
    if (mergeSelectedCandidate && !base.some((item) => item.id === mergeSelectedCandidate.id)) {
      return [mergeSelectedCandidate, ...base];
    }
    return base;
  })();

  /** 合并对比里把字典编码翻成中文，避免业务员看到 rg_us 这类编码 */
  function mergeValueLabel(key: string, value: string): string {
    if (!value) {
      return "";
    }
    if (key === "region") {
      return dictLabel("region", value);
    }
    if (key === "source") {
      return dictLabel("source", value);
    }
    if (key === "customer_type") {
      return dictLabel("customerType", value);
    }
    return value;
  }

  /** 合并对比里左右两栏的选中态 */
  function mergeCellClass(active: boolean): string {
    return `min-w-0 rounded-lg border px-2 py-1.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
      active
        ? "border-apple-blue bg-white shadow-[0_0_0_1px_rgba(0,113,227,0.25)]"
        : "border-black/[0.06] bg-white hover:border-black/[0.16]"
    }`;
  }

  /** 切换页签走路由：服务端只查当前页签的数据，避免一次拉完所有历史 */
  function switchTab(key: string) {
    setEditing(false);
    const href =
      key === "profile" ? `/crm/archives/${account.id}` : `/crm/archives/${account.id}?tab=${key}`;
    router.push(href, { scroll: false });
  }

  // 新记录默认带出主联系人；没有主联系人但只有一个联系人时，也直接带出
  const defaultInteractionContactId =
    contacts.find((item) => item.isPrimary)?.id ?? (contacts.length === 1 ? contacts[0].id : "");

  // 「写邮件」默认收件人：主联系人邮箱 → 第一个联系人邮箱 → 客户档案邮箱
  const primaryContactEmail =
    (contacts.find((item) => item.isPrimary) ?? contacts[0])?.email?.trim() ||
    account.email.trim();

  // 联系记录的列配置先读 localStorage 再渲染表格，避免首帧闪跳
  useEffect(() => {
    let next = defaultContactLogSettings();
    try {
      const raw = window.localStorage.getItem(CONTACT_LOG_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          order?: string[];
          visible?: Partial<Record<ContactLogColumnKey, boolean>>;
          widths?: Partial<Record<ContactLogColumnKey, number>>;
        };
        const base = new Map(next.map((item) => [item.key, item]));
        const ordered: ColumnSettingItem<ContactLogColumnKey>[] = [];
        for (const key of parsed.order ?? []) {
          const item = base.get(key as ContactLogColumnKey);
          if (item && !ordered.some((entry) => entry.key === item.key)) {
            ordered.push(item);
          }
        }
        for (const item of base.values()) {
          if (!ordered.some((entry) => entry.key === item.key)) {
            ordered.push(item);
          }
        }
        next = ordered.map((item) => ({
          key: item.key,
          visible: item.key === "subject" ? true : (parsed.visible?.[item.key] ?? true),
          width: clampContactLogWidth(item.key, parsed.widths?.[item.key] ?? item.width),
        }));
      }
    } catch {
      // 本地配置损坏时回落默认
    }
    setLogSettings(next);
    setLogColumnsReady(true);
  }, []);

  useEffect(() => {
    if (!logColumnsReady) {
      return;
    }
    try {
      window.localStorage.setItem(
        CONTACT_LOG_STORAGE_KEY,
        JSON.stringify({
          order: logSettings.map((item) => item.key),
          visible: Object.fromEntries(logSettings.map((item) => [item.key, item.visible])),
          widths: Object.fromEntries(logSettings.map((item) => [item.key, item.width])),
        }),
      );
    } catch {
      // 隐私模式下写入失败不影响使用
    }
  }, [logColumnsReady, logSettings]);

  /** 服务端分页：筛选与翻页都走同一接口，异步加载不刷新整页 */
  async function loadLogs(page: number) {
    const target = Math.max(1, Math.floor(page) || 1);
    setLogLoading(true);
    const result = await loadAccountInteractions({
      accountId: account.id,
      page: target,
      direction: logDirection,
      kind: logKind,
      purpose: logPurpose,
      status: logStatus,
      opportunity: logOpportunity,
      query: logQuery,
    });
    setLogLoading(false);
    if (!result.ok) {
      toast(result.message, "error");
      return;
    }
    setLogRows(result.rows);
    setLogTotal(result.total);
    setLogPage(result.page);
    setPageInput(String(result.page));
    // 选中的记录若已不在当前页，清空预览，避免展示过期数据
    setPreviewLog((current) =>
      current && result.rows.some((row) => row.id === current.id) ? current : null,
    );
  }

  // 页签或客户变化时，用服务端首屏数据重建联系记录列表。
  // 同一页签内的 router.refresh 不重置，避免覆盖本地筛选与分页状态。
  const serverLogIdentity = useRef("");
  useEffect(() => {
    const identity = `${account.id}|${tab}`;
    if (serverLogIdentity.current === identity) {
      return;
    }
    serverLogIdentity.current = identity;
    setLogRows(interactions);
    setLogTotal(interactionTotal);
    setLogPage(1);
    setPageInput("1");
    setPreviewLog(null);
    // interactions / interactionTotal 跟随服务端本次渲染的页签数据同步
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.id, tab, interactions, interactionTotal]);

  // 筛选条件变化回到第 1 页；首屏沿用服务端首页数据，不重复请求
  const filterSnapshot = `${logDirection}|${logKind}|${logPurpose}|${logStatus}|${logOpportunity}|${logQuery}`;
  const filterReady = useRef(false);
  useEffect(() => {
    if (!filterReady.current) {
      filterReady.current = true;
      return;
    }
    void loadLogs(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterSnapshot]);

  // 单击预览邮件：按需拉取完整邮件（不改变已读状态）
  useEffect(() => {
    if (!previewLog || previewLog.channel !== "mail" || !previewLog.mailMessageId) {
      setPreviewMail(null);
      return;
    }
    let cancelled = false;
    const messageId = previewLog.mailMessageId;
    setPreviewMailLoading(true);
    void (async () => {
      const result = await openMailMessage({ id: messageId, markRead: false });
      if (cancelled) {
        return;
      }
      setPreviewMailLoading(false);
      setPreviewMail(result.ok ? result.detail : null);
    })();
    return () => {
      cancelled = true;
      setPreviewMailLoading(false);
    };
  }, [previewLog]);

  const totalLogPages = Math.max(1, Math.ceil(logTotal / LOG_PAGE_SIZE));

  const logPurposeOptions = Array.from(
    new Set([...PURPOSE_OPTIONS, ...interactions.map((item) => item.purpose).filter(Boolean)]),
  );

  const shownLogColumns = logSettings
    .filter((item) => item.visible)
    .map((item) => ({
      ...(CONTACT_LOG_COLUMN_BY_KEY.get(item.key) ?? CONTACT_LOG_COLUMNS[1]),
      width: item.width,
    }));
  const logGridTemplate = `${shownLogColumns.map((column) => `${column.width}px`).join(" ")} minmax(84px, 1fr)`;
  const logGridMinWidth = shownLogColumns.reduce((sum, column) => sum + column.width, 0) + 120;

  const previewContact = previewLog
    ? contacts.find((contact) => contact.id === previewLog.contactId) ?? null
    : null;

  // 与「客户档案管理」列表共用同一套拖动调宽逻辑，避免维护两套实现
  const startLogResize = useColumnResize(logSettings, setLogSettings, clampContactLogWidth);

  /** 只读展示时把字典编码翻回中文，未收录的历史值原样显示 */
  function dictLabel(key: keyof CrmDictionaryFieldOptions, value: string): string {
    if (!value) {
      return "";
    }
    const hit = dictOptions[key].find((item) => item.code === value);
    return hit ? hit.label : value;
  }

  /** 硬拦截后定位到抽屉内的对应输入框 */
  function focusEditField(field: DedupField) {
    const element = document.getElementById(`account-edit-${field}`);
    element?.scrollIntoView({ block: "center", behavior: "smooth" });
    (element as HTMLElement | null)?.focus();
  }

  function clearEditBlock(field: string) {
    if (editBlocked?.field === field) {
      setEditBlocked(null);
      setEditError("");
    }
  }

  /** 失焦早检：只提前发现档案邮箱 / 电话的硬拦截，保存时仍会走完整查重 */
  function checkEditField(field: "email" | "phone", value: string, valid: boolean) {
    const trimmed = value.trim();
    const currentValue = (field === "email" ? account.email : account.phone) ?? "";
    if (
      !valid ||
      !trimmed ||
      trimmed === currentValue ||
      editCheckedRef.current[field] === trimmed
    ) {
      return;
    }
    if (field === "phone" && trimmed.replace(/[^0-9]/g, "").length < 5) {
      return;
    }
    const seq = ++editCheckSeq.current;
    setEditChecking(field);
    void (async () => {
      const result = await checkAccountDedup(
        field === "email"
          ? { accountId: account.id, email: trimmed }
          : { accountId: account.id, phone: trimmed },
      );
      if (seq !== editCheckSeq.current) {
        return;
      }
      setEditChecking(null);
      // 值在请求返回前已改掉时丢弃结果，避免旧值命中覆盖新输入
      const inputElement = document.getElementById(`account-edit-${field}`);
      if (inputElement instanceof HTMLInputElement && inputElement.value.trim() !== trimmed) {
        return;
      }
      if (!result.ok) {
        return;
      }
      editCheckedRef.current[field] = trimmed;
      if (result.block) {
        setEditBlocked({ field: result.block.field, message: result.block.message });
        setEditError(result.block.message);
      }
    })();
  }

  function submitEdit(
    fields: Record<string, string>,
    socialLinks: SocialLink[],
    confirmWarnings: boolean,
  ) {
    startTransition(async () => {
      const result = await updateAccount({
        accountId: account.id,
        fields,
        socialLinks,
        confirmWarnings,
      });
      if (result.ok) {
        toast(result.message);
        setEditError("");
        setEditBlocked(null);
        setEditing(false);
        return;
      }
      if (result.code === "dedup_warning" && result.warnings?.length) {
        setEditError("");
        setEditBlocked(null);
        setEditWarning({ fields, socialLinks, warnings: result.warnings });
        return;
      }
      setEditWarning(null);
      if (result.code === "dedup_block") {
        const field = result.field ?? "email";
        setEditBlocked({ field, message: result.message });
        setEditError(result.message);
        focusEditField(field);
        return;
      }
      setEditBlocked(null);
      setEditError(result.message);
    });
  }

  function handleSave(formData: FormData) {
    const fields: Record<string, string> = {};
    for (const field of EDIT_FIELDS) {
      const column = COLUMN_OF[String(field.name)];
      if (column) {
        fields[column] = String(formData.get(String(field.name)) ?? "");
      }
    }
    fields.contact_status = String(formData.get("contactStatus") ?? "");
    fields.deal_status = String(formData.get("dealStatus") ?? "");
    fields.inquiry_content = inquiryDraft;
    const socialLinks = normalizeSocialLinks(formData.get("socialLinks"));

    // 国家 / 地区必填：历史档案为空时允许打开编辑，但保存前必须补齐
    if (!fields.region.trim()) {
      setEditBlocked(null);
      setEditError("请选择「国家 / 地区」后再保存");
      return;
    }
    setEditError("");

    submitEdit(fields, socialLinks, false);
  }

  /** 从该客户已归档的往来邮件里提取询盘要点；已有内容时追加，不覆盖人工记录 */
  function handleExtractInquiry() {
    setExtractingInquiry(true);
    void (async () => {
      const result = await extractInquiryFromMails({ accountId: account.id });
      setExtractingInquiry(false);
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      setInquiryDraft((current) => (current.trim() ? `${current.trim()}\n\n${result.text}` : result.text));
      toast(`已从 ${result.count} 封归档邮件提取询盘要点，可继续修改后保存`);
    })();
  }

  /** 硬拦截后定位到联系人弹窗内的对应输入框 */
  function focusContactField(field: DedupField) {
    const element = document.getElementById(`contact-${field}`);
    element?.scrollIntoView({ block: "center", behavior: "smooth" });
    (element as HTMLElement | null)?.focus();
  }

  function clearContactBlock(field: string) {
    if (contactBlocked?.field === field) {
      setContactBlocked(null);
      setContactError("");
    }
  }

  /** 联系人失焦早检：邮箱 / 电话 / 手机 / WhatsApp 硬拦截，含同档案邮箱重复 */
  function checkContactField(field: DedupField, value: string, valid: boolean) {
    const trimmed = value.trim();
    if (!valid || !trimmed) {
      return;
    }
    if (field !== "email" && trimmed.replace(/[^0-9]/g, "").length < 5) {
      return;
    }
    const currentValue =
      (field === "email"
        ? contactEditing?.email
        : field === "phone"
          ? contactEditing?.phone
          : field === "mobile"
            ? contactEditing?.mobile
            : contactEditing?.whatsapp) ?? "";
    if (trimmed === currentValue) {
      return;
    }
    const cacheKey = `${contactEditing?.id ?? "new"}:${field}`;
    if (contactCheckedRef.current[cacheKey] === trimmed) {
      return;
    }
    const seq = ++contactCheckSeq.current;
    setContactChecking(field);
    void (async () => {
      const result = await checkContactDedup({
        accountId: account.id,
        contactId: contactEditing?.id,
        ...(field === "email" ? { email: trimmed } : {}),
        ...(field === "phone" ? { phone: trimmed } : {}),
        ...(field === "mobile" ? { mobile: trimmed } : {}),
        ...(field === "whatsapp" ? { whatsapp: trimmed } : {}),
      });
      if (seq !== contactCheckSeq.current) {
        return;
      }
      setContactChecking(null);
      // 值在请求返回前已改掉时丢弃结果，避免旧值命中覆盖新输入
      const inputElement = document.getElementById(`contact-${field}`);
      if (inputElement instanceof HTMLInputElement && inputElement.value.trim() !== trimmed) {
        return;
      }
      if (!result.ok) {
        return;
      }
      contactCheckedRef.current[cacheKey] = trimmed;
      if (result.block) {
        setContactBlocked({ field: result.block.field, message: result.block.message });
        setContactError(result.block.message);
      }
    })();
  }

  function submitContact(
    payload: Parameters<typeof createContact>[0],
    contactId: string | null,
    confirmWarnings: boolean,
  ) {
    startTransition(async () => {
      const result = contactId
        ? await updateContact({ ...payload, contactId, confirmWarnings })
        : await createContact({ ...payload, confirmWarnings });
      // 与「写邮件记录」保存一致：结果走全局轻提示，不在页签顶部留下占位横条
      if (!result.ok) {
        if (result.code === "dedup_warning" && result.warnings?.length) {
          setContactError("");
          setContactBlocked(null);
          setContactWarning({ payload, contactId, warnings: result.warnings });
          return;
        }
        if (result.code === "dedup_block") {
          const field = result.field ?? "email";
          setContactBlocked({ field, message: result.message });
          setContactError(result.message);
          focusContactField(field);
          return;
        }
        // 表单级错误只在弹窗底部就地提示，不再叠加 toast
        setContactError(result.message);
        return;
      }
      setContactError("");
      setContactBlocked(null);
      toast(result.message);
      setContactOpen(false);
      setContactEditing(null);
      router.refresh();
    });
  }

  function handleSaveContact(formData: FormData) {
    const payload = {
      accountId: account.id,
      name: String(formData.get("contactName") ?? ""),
      jobTitle: String(formData.get("jobTitle") ?? ""),
      roleType: String(formData.get("roleType") ?? ""),
      mobile: String(formData.get("mobile") ?? ""),
      phone: String(formData.get("phone") ?? ""),
      email: String(formData.get("contactEmail") ?? ""),
      wechat: String(formData.get("wechat") ?? ""),
      whatsapp: String(formData.get("whatsapp") ?? ""),
      isPrimary: contactEditing?.isPrimary ? true : formData.get("isPrimary") === "on",
    };
    submitContact(payload, contactEditing?.id ?? null, false);
  }

  function handleDeleteContact(contact: ContactRow) {
    startTransition(async () => {
      const result = await deleteContact({ accountId: account.id, contactId: contact.id });
      toast(result.message, result.ok ? "success" : "error");
    });
  }

  /** 打开快速录入弹窗：默认带出主联系人、当前时间 */
  function openLogForm() {
    setEditingLog(null);
    setFormContactId(defaultInteractionContactId);
    setFormChannel("note");
    setFormDirection("out");
    setFormPurpose("");
    setFormStatus("followed");
    setLogFormOpen(true);
  }

  function handleSubmitInteraction(formData: FormData) {
    startTransition(async () => {
      const payload = {
        contactId: formContactId,
        purpose: formPurpose,
        direction: formDirection,
        channel: formChannel,
        occurredAt: String(formData.get("occurredAt") ?? ""),
        nextFollowAt: String(formData.get("nextFollowAt") ?? ""),
        subject: String(formData.get("subject") ?? ""),
        content: String(formData.get("content") ?? ""),
        status: formStatus,
        isOpportunity: formData.get("isOpportunity") === "on",
        interestedProducts: String(formData.get("interestedProducts") ?? ""),
        category: String(formData.get("category") ?? ""),
      };
      const result = editingLog
        ? await updateInteraction({ accountId: account.id, interactionId: editingLog.id, ...payload })
        : await createInteraction({ accountId: account.id, ...payload });
      // 与「商品信息」新增商品一致：用轻量 toast 提示，不再占用页面空间的横条
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      toast(result.message);
      setLogFormOpen(false);
      setEditingLog(null);
      setPreviewLog(null);
      await loadLogs(logPage);
    });
  }

  /** 编辑：全员可见，每次保存都写入修改历史（服务端审计） */
  function openEditLog(item: InteractionLogRow) {
    setEditingLog(item);
    setFormContactId(item.contactId);
    setFormChannel(item.channel);
    setFormDirection(item.direction);
    setFormPurpose(item.purpose);
    setFormStatus(item.status);
    setLogFormOpen(true);
  }

  /** 写邮件统一在新标签页打开；关联客户由写邮件页按收件人/往来邮箱自动匹配 */
  function openComposeWindow(params: Record<string, string>) {
    if (mailAccounts.length === 0) {
      toast("暂无可用的发件邮箱，请先在「邮件设置」里绑定并启用邮箱。", "error");
      return;
    }
    const search = new URLSearchParams(params);
    window.open(`/crm/mail/compose?${search.toString()}`, "_blank", "noopener,noreferrer");
  }

  function openComposeForAccount() {
    // 与联系记录里的邮箱点击共用同一跳转封装；只带客户 ID，收件人由写邮件页侧边栏选择
    openComposeWindow({ accountId: account.id });
  }

  /** 回复：仅邮件记录显示，新标签页写邮件并自动引用原邮件主题与正文 */
  function replyInteraction(item: InteractionLogRow) {
    if (item.channel === "mail" && item.mailMessageId) {
      openComposeWindow({ replyTo: item.mailMessageId });
      return;
    }
    const contactEmail = contacts.find((contact) => contact.id === item.contactId)?.email || "";
    openComposeWindow({
      accountId: account.id,
      to: contactEmail || primaryContactEmail,
      subject: item.subject,
    });
  }

  async function copyText(value: string) {
    if (!value) {
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      toast(`已复制：${value}`, "info");
    } catch {
      toast("浏览器拒绝了复制操作，请手动选择复制", "error");
    }
  }

  /** 单击选中预览；双击邮件行新标签页打开完整邮件（用定时器区分单击与双击） */
  const logClickTimer = useRef<number | null>(null);
  function handleLogClick(item: InteractionLogRow) {
    if (logClickTimer.current) {
      window.clearTimeout(logClickTimer.current);
    }
    logClickTimer.current = window.setTimeout(() => {
      logClickTimer.current = null;
      setPreviewLog(item);
    }, 220);
  }

  function handleLogDoubleClick(item: InteractionLogRow) {
    if (logClickTimer.current) {
      window.clearTimeout(logClickTimer.current);
      logClickTimer.current = null;
    }
    if (item.channel === "mail" && item.mailMessageId) {
      window.open(`/crm/mail?message=${item.mailMessageId}`, "_blank", "noopener,noreferrer");
      return;
    }
    setPreviewLog(item);
  }

  /** 手动输入页码跳转：严格钳制在 1 ~ 总页数之间，阻止越界请求 */
  function jumpToLogPage(raw: string) {
    const parsed = Number(raw);
    const target = Number.isInteger(parsed) ? Math.min(totalLogPages, Math.max(1, parsed)) : 1;
    setPageInput(String(target));
    if (target !== logPage) {
      void loadLogs(target);
    }
  }

  /** 联系记录表格单元格：主题可点开抽屉，摘要单行截断并保留 title */
  function renderLogCell(item: InteractionRow, key: ContactLogColumnKey) {
    switch (key) {
      case "contact":
        return (
          <span className="block truncate text-[12px] text-zinc-600" title={item.contactName}>
            {item.contactName || "—"}
          </span>
        );
      case "subject":
        return (
          <button
            type="button"
            className="block w-full truncate text-left text-[12.5px] font-medium text-zinc-900 transition-colors hover:text-apple-blue"
            title={item.subject}
            onClick={(event) => {
              // 行点击已负责选中预览，这里阻止冒泡避免重复触发
              event.stopPropagation();
              setPreviewLog(item);
            }}
          >
            {item.subject || "（无主题）"}
          </button>
        );
      case "summary":
        return (
          <span className="block truncate text-[12px] text-zinc-500" title={item.content}>
            {item.content || "—"}
          </span>
        );
      case "occurredAt":
        return (
          <span className="block whitespace-nowrap text-[11.5px] tabular-nums text-zinc-500">
            {formatDateTime(item.occurredAt)}
          </span>
        );
      case "purpose":
        return (
          <span className="block truncate text-[12px] text-zinc-600" title={item.purpose}>
            {item.purpose || "—"}
          </span>
        );
      case "direction":
        return (
          <span
            className={badge(
              item.direction === "out" ? "blue" : item.direction === "in" ? "ok" : "muted",
            )}
          >
            {item.direction === "out" ? "出" : item.direction === "in" ? "进" : "内部"}
          </span>
        );
      case "channel":
        return (
          <span className="block truncate text-[12px] text-zinc-600">
            {CHANNEL_LABEL[item.channel] ?? item.channel}
          </span>
        );
      case "opportunity":
        return item.isOpportunity ? (
          <span className={badge("blue")}>商机</span>
        ) : (
          <span className="block text-[12px] text-zinc-300">—</span>
        );
      case "status":
        return (
          <span className={badge(item.status === "pending" ? "warn" : "muted")}>
            {item.status === "pending" ? "待跟进" : "已跟进"}
          </span>
        );
      case "owner":
        return (
          <span className="block truncate text-[12px] text-zinc-600" title={item.ownerName}>
            {item.ownerName}
          </span>
        );
      default:
        return null;
    }
  }

  /** 删除：仅 L1 可见且服务端只允许 L1 执行 */
  function confirmDeleteLog() {
    const target = deleteTargetLog;
    if (!target) {
      return;
    }
    startTransition(async () => {
      const result = await deleteInteraction({ accountId: account.id, interactionId: target.id });
      toast(result.message, result.ok ? "success" : "error");
      setDeleteTargetLog(null);
      if (result.ok) {
        setPreviewLog((current) => (current?.id === target.id ? null : current));
        await loadLogs(logPage);
      }
    });
  }

  function handleUploadDocument(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = new FormData(form).get("document");
    // 文件输入的 required 已拦截未选文件，这里只做类型收窄
    if (!(file instanceof File) || file.size === 0) {
      return;
    }
    startTransition(async () => {
      const body = new FormData();
      body.append("accountId", account.id);
      body.append("file", file);
      try {
        const response = await fetch("/api/crm/documents/upload", { method: "POST", body });
        const payload = (await response.json()) as {
          ok?: boolean;
          message?: string;
          error?: string;
        };
        const ok = response.ok && payload.ok === true;
        toast(ok ? payload.message ?? "附件已上传" : payload.error ?? "上传失败", ok ? "success" : "error");
        if (ok) {
          form.reset();
          router.refresh();
        }
      } catch {
        toast("上传失败，请稍后重试", "error");
      }
    });
  }

  function handleDeleteDocument(document: DocumentRow) {
    startTransition(async () => {
      const result = await deleteAccountDocument({
        accountId: account.id,
        documentId: document.id,
      });
      toast(result.message, result.ok ? "success" : "error");
    });
  }

  /** 打开合并弹窗：清空上一轮的对比与选择 */
  function openMergeDialog() {
    setMergeCandidateId("");
    setMergeComparison(null);
    setMergeSwapped(false);
    setMergeChoices({});
    setMergeError("");
    setMergeReason("");
    setMergeLoading(false);
    if (mergeSearchTimer.current) {
      clearTimeout(mergeSearchTimer.current);
      mergeSearchTimer.current = null;
    }
    mergeSearchSeq.current += 1;
    setMergeSearchResults(null);
    setMergeSearching(false);
    setMergeSelectedCandidate(null);
    setMergeOpen(true);
  }

  /** 对比客户远程检索：输入后防抖查服务端，不再受页面初始 100 条候选限制 */
  function handleMergeSearch(keyword: string) {
    if (mergeSearchTimer.current) {
      clearTimeout(mergeSearchTimer.current);
      mergeSearchTimer.current = null;
    }
    const query = keyword.trim();
    if (!query) {
      mergeSearchSeq.current += 1;
      setMergeSearching(false);
      setMergeSearchResults(null);
      return;
    }
    setMergeSearching(true);
    const seq = ++mergeSearchSeq.current;
    mergeSearchTimer.current = setTimeout(() => {
      void (async () => {
        const result = await searchMergeCandidates({ accountId: account.id, keyword: query });
        if (seq !== mergeSearchSeq.current) {
          return;
        }
        setMergeSearching(false);
        if (!result.ok) {
          setMergeSearchResults([]);
          setMergeError(result.message);
          return;
        }
        setMergeError("");
        setMergeSearchResults(
          result.candidates.map((candidate) => ({
            id: candidate.id,
            code: candidate.code,
            name: candidate.name,
          })),
        );
      })();
    }, 250);
  }

  /** 选择对比客户后拉取双方字段快照，并按「主档案为空则自动采用被合并档案」生成默认选择 */
  async function handleMergeCandidateChange(value: string) {
    setMergeCandidateId(value);
    setMergeSelectedCandidate(
      value ? mergeCandidatesForSelect.find((candidate) => candidate.id === value) ?? null : null,
    );
    setMergeSwapped(false);
    setMergeComparison(null);
    setMergeChoices({});
    setMergeError("");
    if (!value) {
      return;
    }
    setMergeLoading(true);
    const result = await loadMergePreview({ accountId: account.id, candidateId: value });
    setMergeLoading(false);
    if (!result.ok) {
      setMergeError(result.message);
      return;
    }
    setMergeComparison({ account: result.account, candidate: result.candidate });
    const defaults: Record<string, MergeChoice> = {};
    for (const row of buildMergeRows(result.account, result.candidate)) {
      defaults[row.key] = defaultMergeChoice(row.mainValue, row.mergedValue);
    }
    setMergeChoices(defaults);
  }

  /** 互换主从：主档案与被合并档案对调，默认选择按新方向重算 */
  function toggleMergeSwap() {
    const next = !mergeSwapped;
    if (mergeComparison) {
      const main = next ? mergeComparison.candidate : mergeComparison.account;
      const merged = next ? mergeComparison.account : mergeComparison.candidate;
      const defaults: Record<string, MergeChoice> = {};
      for (const row of buildMergeRows(main, merged)) {
        defaults[row.key] = defaultMergeChoice(row.mainValue, row.mergedValue);
      }
      setMergeChoices(defaults);
    }
    setMergeSwapped(next);
  }

  function chooseMergeValue(key: string, choice: MergeChoice) {
    setMergeChoices((current) => ({ ...current, [key]: choice }));
  }

  function handleMerge() {
    if (!mergeComparison || !mergeCandidateId || !mergeReason.trim()) {
      return;
    }
    // mergeSwapped = 当前档案是被合并档案，候选客户才是主档案
    const sourceId = mergeSwapped ? account.id : mergeCandidateId;
    const targetId = mergeSwapped ? mergeCandidateId : account.id;
    startTransition(async () => {
      const result = await mergeAccount({
        sourceId,
        targetId,
        reason: mergeReason,
        choices: mergeChoices,
      });
      // 与「商品信息」新增一致：结果走全局轻提示，不在页签顶部留下占空间的横条
      if (result.ok) {
        toast(result.message);
        setMergeOpen(false);
        if (result.pending) {
          // 已提交申请：留在当前档案，页面会显示「审批中」状态
          router.refresh();
        } else {
          router.push(`/crm/archives/${targetId}`);
          router.refresh();
        }
      } else {
        toast(result.message, "error");
      }
    });
  }

  function handleShare() {
    if (!shareGrantee) {
      setShareError("请选择共享给谁");
      return;
    }
    startTransition(async () => {
      const result = await shareAccountRead({
        accountId: account.id,
        granteeUserId: shareGrantee,
        validUntil: shareValidUntil ? new Date(shareValidUntil).toISOString() : "",
        reason: shareReason,
      });
      if (result.ok) {
        setShareNotice(result.message);
        setShareError("");
        setShareGrantee("");
        setShareValidUntil("");
        setShareReason("");
        router.refresh();
      } else {
        setShareError(result.message);
        setShareNotice(null);
      }
    });
  }

  function handleUnshare(shareId: string) {
    startTransition(async () => {
      const result = await unshareAccountRead({ accountId: account.id, shareId });
      if (result.ok) {
        setShareNotice(result.message);
        setShareError("");
        router.refresh();
      } else {
        setShareError(result.message);
        setShareNotice(null);
      }
    });
  }

  // 置公原因走字典，选项为空时回落内置默认项，与客户列表的置公逻辑保持一致
  const releaseReasons =
    dictOptions.releaseReason.length > 0 ? dictOptions.releaseReason : DEFAULT_RELEASE_REASONS;
  const defaultReleaseReason = releaseReasons.some(
    (item) => item.code === DEFAULT_RELEASE_REASON_CODE,
  )
    ? DEFAULT_RELEASE_REASON_CODE
    : (releaseReasons[0]?.code ?? "");

  function handleRelease() {
    startTransition(async () => {
      const result = await releaseAccount({ accountId: account.id, reason: releaseReason });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setReleaseOpen(false);
        // 升重点池候选后普通业务员不再可见，直接回列表，避免刷新后落到 404
        if (result.message.includes("重点池候选")) {
          router.push("/crm/archives");
        } else {
          router.refresh();
        }
      }
    });
  }

  // 公海客户走领用：L1 直接领用，L2 / L3 提交领用申请（与公共客户领用页一致）
  function handleClaimAccount() {
    startTransition(async () => {
      const result = isL1
        ? await claimAccount({ accountId: account.id })
        : await requestClaimAccount({ accountId: account.id });
      // 领用结果统一走全局轻提示，不再显示占位的绿色横条
      if (result.ok) {
        toast(result.message);
        router.refresh();
      } else {
        toast(result.message, "error");
      }
    });
  }

  return (
    <div className={pageWrap}>
      <Link href="/crm/archives" className="text-[12px] text-apple-blue transition-colors hover:underline">
        ← 返回客户列表
      </Link>

      <div className={`${headerRow} mt-3`}>
        <div className="min-w-0">
          <h1 className={`${pageTitle} break-words`}>{account.name}</h1>
          <p className={pageSubtitle}>
            {[account.code, dictLabel("region", account.country) || dictLabel("region", account.region)]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <div className={actions}>
          {account.grade ? (
            <span className={gradeBadge(dictLabel("grade", account.grade))}>
              {dictLabel("grade", account.grade)} 级
            </span>
          ) : null}
          <span className={badge(account.poolStatus === "private" ? "muted" : "warn")}>
            {POOL_LABEL[account.poolStatus] ?? account.poolStatus}
          </span>
          <span className={badge("muted")}>负责人 {account.ownerName}</span>
          {canShare ? (
            <button
              type="button"
              className={btnGhost}
              onClick={() => {
                setShareOpen(true);
                setShareError("");
                setShareNotice(null);
              }}
              disabled={pending}
            >
              <Share2 className="h-3.5 w-3.5" />
              共享
            </button>
          ) : null}
          {tab === "profile" && canWrite ? (
            <button
              type="button"
              className={btnBlue}
              onClick={() => {
                setEditing(true);
                setEditError("");
                setEditChecking(null);
                editCheckedRef.current = {};
                editCompanyNameEnEdited.current = false;
                setEditCompanyNameEn(account.companyNameEn);
              }}
              disabled={pending}
            >
              编辑档案
            </button>
          ) : null}
          {tab === "profile" && canMerge && !editing ? (
            <button
              type="button"
              className={btnGhost}
              onClick={openMergeDialog}
              disabled={pending}
            >
              合并客户
            </button>
          ) : null}
          {tab === "profile" && canWrite && account.poolStatus === "private" && !editing ? (
            <button
              type="button"
              className={btnGhost}
              onClick={() => {
                setReleaseReason(defaultReleaseReason);
                setReleaseOpen(true);
              }}
              disabled={pending}
            >
              一键置公
            </button>
          ) : null}
          {tab === "profile" && canClaim && account.poolStatus === "public" && !editing ? (
            hasPendingClaim ? (
              <button type="button" className={btnGhost} disabled>
                待审批
              </button>
            ) : (
              <button
                type="button"
                className={btnBlue}
                onClick={handleClaimAccount}
                disabled={pending}
              >
                {isL1 ? "领用" : "领用申请"}
              </button>
            )
          ) : null}
        </div>
      </div>

      <Tabs
        ariaLabel="客户档案分区"
        value={tab}
        onValueChange={switchTab}
        items={ARCHIVE_TABS.map((item) => ({ key: item.key, label: item.label, hint: item.stage }))}
      />

      {tab === "profile" ? (
        <div className="mt-4">
          {editing ? (
            <Drawer
              title="编辑档案"
              description={
                <>
                  <span className="block tabular-nums text-zinc-400">{account.code}</span>
                  <span className="block">保存后只记录有变化的字段，修改历史里能看到前后值。</span>
                </>
              }
              onClose={() => {
                setEditing(false);
                setEditError("");
                setEditBlocked(null);
              }}
              pending={pending}
              zClassName="z-drawer"
              shadowClassName="shadow-[-24px_0_60px_-24px_rgba(0,0,0,0.35)]"
              animated
              footer={
                <>
                  {editError ? (
                    <p className="mr-auto max-w-[65%] text-[12px] leading-relaxed text-rose-600">
                      {editError}
                    </p>
                  ) : null}
                  <button
                    type="button"
                    className={btnGhost}
                    onClick={() => {
                      setEditing(false);
                      setEditError("");
                      setEditBlocked(null);
                    }}
                    disabled={pending}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    form="account-edit-form"
                    className={btnBlue}
                    disabled={pending || Boolean(editBlocked)}
                  >
                    {pending ? "保存中…" : "保存"}
                  </button>
                </>
              }
            >
                <form
                  id="account-edit-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    handleSave(new FormData(event.currentTarget));
                  }}
                >
                    <div className={formGrid}>
                {EDIT_FIELDS.map((field) => {
                  const dictFieldOptions =
                    field.name === "customerType" || field.name === "source"
                      ? dictOptions[field.name]
                      : [];
                  const rawValue = account[field.name];
                  // EDIT_FIELDS 只包含文本字段；社媒链接单独渲染，这里统一收窄成字符串
                  const currentValue = typeof rawValue === "string" ? rawValue : "";
                  const editFieldInvalid =
                    editBlocked?.field === field.name &&
                    (field.name === "email" || field.name === "phone" || field.name === "name");
                  const editFieldId = `account-edit-${field.name}`;
                  const legacyOptions =
                    dictFieldOptions.length > 0 &&
                    currentValue &&
                    !dictFieldOptions.some((item) => item.code === currentValue)
                      ? [{ value: currentValue, label: `${currentValue}（历史值）` }]
                      : [];

                  if (field.name === "region") {
                    // 国家 / 地区：可搜索下拉，支持中文名、英文名与 ISO 代码检索
                    return (
                      <div key={field.name}>
                        <span className={fieldLabel}>{field.label}</span>
                        <CountrySelect
                          name="region"
                          defaultValue={currentValue}
                          variant="field"
                          className="w-full"
                          options={dictOptions.region}
                          placeholder="可搜索中英文或代码"
                          emptyOptionLabel="未指定"
                        />
                      </div>
                    );
                  }

                  if (field.name === "interestedProducts") {
                    // 多选：候选来自产品类别设置，历史文本值保留可移除
                    return (
                      <div key={field.name} className={field.wide ? "sm:col-span-2" : undefined}>
                        <ProductInterestPicker
                          name="interestedProducts"
                          defaultValue={String(currentValue ?? "")}
                          options={productInterestOptions}
                          label={field.label}
                          variant="field"
                        />
                      </div>
                    );
                  }

                  if (field.name === "companyNameEn") {
                    // 客户名字：受控输入，便于随客户名称自动提取英文后仍允许人工改写
                    return (
                      <label key={field.name} className={field.wide ? "sm:col-span-2" : undefined}>
                        <span className={fieldLabel}>{field.label}</span>
                        <input
                          id={editFieldId}
                          name="companyNameEn"
                          maxLength={200}
                          className={input}
                          placeholder="用于报价单与合同，默认自动提取客户名称中的英文"
                          value={editCompanyNameEn}
                          onChange={(event) => {
                            editCompanyNameEnEdited.current = event.target.value.trim().length > 0;
                            setEditCompanyNameEn(event.target.value);
                          }}
                        />
                      </label>
                    );
                  }

                  return (
                    <label key={field.name} className={field.wide ? "sm:col-span-2" : undefined}>
                      <span className={fieldLabel}>
                        {field.label}
                        {(field.name === "email" || field.name === "phone") &&
                        editChecking === field.name ? (
                          <span className="ml-1 font-normal text-zinc-400">校验中…</span>
                        ) : null}
                      </span>
                      {field.name === "grade" ? (
                        <Select
                          name="grade"
                          required
                          defaultValue={account.grade || ""}
                          field
                          className="w-full"
                          options={[
                            { value: "", label: "请选择" },
                            ...(dictOptions.grade.length > 0
                              ? [
                                  // 历史值不在当前字典时补一项，避免打开表单就把旧等级清空
                                  ...(account.grade &&
                                  !dictOptions.grade.some((item) => item.code === account.grade)
                                    ? [{ value: account.grade, label: account.grade }]
                                    : []),
                                  ...dictOptions.grade.map((item) => ({
                                    value: item.code,
                                    label: item.label,
                                  })),
                                ]
                              : [
                                  { value: "A", label: "A 级" },
                                  { value: "B", label: "B 级" },
                                  { value: "C", label: "C 级" },
                                  { value: "D", label: "D 级" },
                                ]),
                          ]}
                        />
                      ) : dictFieldOptions.length > 0 ? (
                        <Select
                          name={String(field.name)}
                          required={field.name === "customerType"}
                          defaultValue={currentValue}
                          field
                          className="w-full"
                          options={[
                            ...legacyOptions,
                            { value: "", label: "未指定" },
                            ...dictFieldOptions.map((item) => ({
                              value: item.code,
                              label: item.label,
                            })),
                          ]}
                        />
                      ) : (
                        <input
                          id={editFieldId}
                          name={String(field.name)}
                          type={
                            field.name === "email"
                              ? "email"
                              : field.name === "phone"
                                ? "tel"
                                : undefined
                          }
                          defaultValue={currentValue}
                          maxLength={field.name === "name" ? 120 : field.name === "phone" ? 60 : 200}
                          required={
                            field.name === "name" ||
                            field.name === "email" ||
                            field.name === "customerType"
                          }
                          className={editFieldInvalid ? `${input} ${inputInvalid}` : input}
                          aria-invalid={editFieldInvalid || undefined}
                          onInput={(event) => {
                            clearEditBlock(String(field.name));
                            editCheckedRef.current[String(field.name)] = "";
                            // 客户名字跟随客户名称自动提取英文；人工改过之后保持用户输入
                            if (field.name === "name" && !editCompanyNameEnEdited.current) {
                              setEditCompanyNameEn(extractEnglishName(event.currentTarget.value));
                            }
                          }}
                          onBlur={
                            field.name === "email" || field.name === "phone"
                              ? (event) =>
                                  checkEditField(
                                    field.name as "email" | "phone",
                                    event.currentTarget.value,
                                    event.currentTarget.checkValidity(),
                                  )
                              : undefined
                          }
                        />
                      )}
                    </label>
                  );
                })}
                <label>
                  <span className={fieldLabel}>联系状态</span>
                  <Select
                    name="contactStatus"
                    defaultValue={account.contactStatus}
                    field
                    className="w-full"
                    options={Object.entries(CONTACT_STATUS_LABEL).map(([value, label]) => ({
                      value,
                      label,
                    }))}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>成交状态</span>
                  <Select
                    name="dealStatus"
                    defaultValue={account.dealStatus}
                    field
                    className="w-full"
                    options={Object.entries(DEAL_STATUS_LABEL).map(([value, label]) => ({
                      value,
                      label,
                    }))}
                  />
                </label>
                <div className="sm:col-span-2">
                  <div className="mb-1.5 flex items-end justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
                      询盘内容
                    </span>
                    <button
                      type="button"
                      onClick={handleExtractInquiry}
                      disabled={pending || extractingInquiry}
                      className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-apple-canvas px-2.5 text-[11px] font-medium text-zinc-800 transition-colors hover:bg-apple-hover-tint disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Mail className="h-3 w-3" />
                      {extractingInquiry ? "提取中…" : "从归档邮件提取"}
                    </button>
                  </div>
                  <textarea
                    name="inquiryContent"
                    value={inquiryDraft}
                    maxLength={4000}
                    onChange={(event) => setInquiryDraft(event.target.value)}
                    className={`${input} min-h-[96px] resize-y`}
                    placeholder="客户询问的产品、规格、数量、目标价、交期等"
                  />
                  <p className={meta}>
                    提取结果是归档邮件摘要的拼接，只填入本输入框，可继续人工修改后再保存。
                  </p>
                </div>
                <div className="sm:col-span-2">
                  <SocialLinksEditor defaultValue={account.socialLinks} />
                </div>
                    </div>
                </form>
            </Drawer>
          ) : (
            <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
              <div className="flex min-w-0 flex-col gap-3">
                <section className={BENTO_CARD}>
                  <div className={cardHead}>
                    <h2 className={cardTitle}>跟进状态</h2>
                    <span className={`${meta} tabular-nums`}>建档 {formatDateTime(account.createdAt)}</span>
                  </div>
                  <dl className="divide-y divide-black/[0.04]">
                    <div className="flex items-center justify-between gap-4 py-2 first:pt-0 last:pb-0">
                      <dt className="shrink-0 text-[11px] text-zinc-400">联系状态</dt>
                      <dd className="min-w-0 truncate text-[13px] font-medium text-zinc-900">
                        {CONTACT_STATUS_LABEL[account.contactStatus] ?? account.contactStatus}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-4 py-2 first:pt-0 last:pb-0">
                      <dt className="shrink-0 text-[11px] text-zinc-400">成交状态</dt>
                      <dd className="min-w-0 truncate text-[13px] font-medium text-zinc-900">
                        {DEAL_STATUS_LABEL[account.dealStatus] ?? account.dealStatus}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-4 py-2 first:pt-0 last:pb-0">
                      <dt className="shrink-0 text-[11px] text-zinc-400">客户池</dt>
                      <dd className="min-w-0 truncate text-[13px] font-medium text-zinc-900">
                        {POOL_LABEL[account.poolStatus] ?? account.poolStatus}
                      </dd>
                    </div>
                  </dl>
                </section>

                <section className={BENTO_CARD}>
                  <div className={cardHead}>
                    <h2 className={cardTitle}>联系人</h2>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className={`${meta} shrink-0 tabular-nums`}>{contacts.length} 位</span>
                      {canWrite ? (
                        <button
                          type="button"
                          className={btnGhost}
                          onClick={() => {
                            setContactEditing(null);
                            setContactChecking(null);
                            contactCheckedRef.current = {};
                            setContactOpen(true);
                          }}
                        >
                          新增联系人
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {contacts.length === 0 ? (
                    <EmptyState>还没有联系人{canWrite ? "，点击「新增联系人」补录。" : "。"}</EmptyState>
                  ) : (
                    <ul className="min-w-0">
                      {contacts.map((contact) => (
                        <li
                          key={contact.id}
                          className="flex items-center gap-3 border-b border-black/[0.04] py-3 first:pt-0 last:border-b-0 last:pb-0"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                title={contact.name}
                                className="min-w-0 truncate text-[14px] font-semibold text-zinc-900"
                              >
                                {contact.name}
                              </span>
                              {contact.isPrimary ? (
                                <span className={`${badge("blue")} shrink-0`}>主联系人</span>
                              ) : null}
                              {contact.roleType ? (
                                <span className={`${badge("muted")} shrink-0`}>
                                  {ROLE_LABEL[contact.roleType] ?? contact.roleType}
                                </span>
                              ) : null}
                            </div>
                            <p className="mt-1 truncate text-[12px] text-zinc-500">
                              {[contact.jobTitle, contact.mobile || contact.phone, contact.email, contact.wechat]
                                .filter(Boolean)
                                .join(" · ") || "—"}
                            </p>
                          </div>
                          {canWrite ? (
                            <div className="flex shrink-0 items-center gap-3">
                              <button
                                type="button"
                                className="text-[12px] text-zinc-500 transition-colors hover:text-apple-blue hover:underline disabled:opacity-40"
                                onClick={() => {
                                  setContactEditing(contact);
                                  setContactChecking(null);
                                  contactCheckedRef.current = {};
                                  setContactOpen(true);
                                }}
                                disabled={pending}
                              >
                                编辑
                              </button>
                              {isL1 && contacts.length > 1 && !contact.isPrimary ? (
                                <button
                                  type="button"
                                  className="text-[12px] text-rose-500 transition-colors hover:underline disabled:opacity-40"
                                  onClick={() => setPendingDelete(contact)}
                                  disabled={pending}
                                >
                                  删除
                                </button>
                              ) : null}
                            </div>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>

              <div className="flex min-w-0 flex-col gap-3">
                {mergeRequests.length > 0 ? (
                  <section className="rounded-2xl border border-amber-200 bg-amber-50/60 px-4 py-2.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <Clock className="h-3.5 w-3.5 text-amber-600" />
                      <span className="text-[12.5px] font-semibold text-amber-800">
                        合并申请审批中
                      </span>
                      <span className={meta}>
                        {mergeRequests
                          .map((request) =>
                            request.isSource
                              ? `已提交合并到 ${request.targetCode}`
                              : `有来自 ${request.sourceCode} 的合并申请`,
                          )
                          .join("；")}
                        {mergeRequests.some((request) => request.canDecide) ? " · 你可以审批" : ""}
                      </span>
                      <a
                        className="ml-auto text-[11.5px] text-amber-700 transition-colors hover:underline"
                        href="/me/approvals"
                      >
                        去审批中心
                      </a>
                    </div>
                  </section>
                ) : null}
                <section className={BENTO_CARD}>
                  <div className={cardHead}>
                    <h2 className={cardTitle}>基本资料</h2>
                    <span className={meta}>更新 {formatDateTime(account.updatedAt)}</span>
                  </div>
                  <div className={BENTO_FIELDS}>
                    <Field
                      label="国家 / 地区"
                      value={dictLabel("region", account.region) || dictLabel("region", account.country)}
                    />
                    <Field label="销售区域" value={account.salesRegion} />
                    <Field label="客户来源" value={dictLabel("source", account.source)} />
                    <Field label="客户类型" value={dictLabel("customerType", account.customerType)} />
                    <Field label="企业类型" value={account.enterpriseType} />
                    <Field label="品牌" value={account.brand} />
                    <Field label="销售渠道" value={account.salesChannel} />
                    <Field label="电子邮箱" value={account.email} />
                    <Field label="电话" value={account.phone} />
                    <Field label="公司网址" value={account.website} />
                    <Field label="传真" value={account.fax} />
                    <Field label="邮政编码" value={account.postalCode} />
                    {/* 社媒链接按普通字段格展示：平台名做标签、链接做正文，自然顺延换行 */}
                    {account.socialLinks.map((link, index) => (
                      <div key={`${link.platform}-${link.url}-${index}`} className="min-w-0">
                        <p className="text-[10.5px] font-medium tracking-[0.02em] text-zinc-400">
                          {link.platform}
                        </p>
                        <a
                          href={link.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={link.note ? `${link.url}（${link.note}）` : link.url}
                          className="mt-1 block truncate text-[13px] leading-relaxed text-apple-blue hover:underline"
                        >
                          {link.url}
                        </a>
                      </div>
                    ))}
                    <div className="col-span-2 md:col-span-3 xl:col-span-4">
                      <Field label="地址" value={account.address} multiline />
                    </div>
                    <div className="col-span-2 md:col-span-3 xl:col-span-4">
                      <Field label="询盘内容" value={account.inquiryContent} multiline />
                    </div>
                  </div>
                </section>

                <section className={BENTO_CARD}>
                  <div className={cardHead}>
                    <h2 className={cardTitle}>业务画像</h2>
                  </div>
                  <div className={BENTO_FIELDS}>
                    <Field label="主营产品" value={account.mainProducts} multiline />
                    <div className="min-w-0">
                      <p className="text-[10.5px] font-medium tracking-[0.02em] text-zinc-400">
                        关注产品
                      </p>
                      {splitProductInterests(account.interestedProducts).length === 0 ? (
                        <p className="mt-1 text-[13px] text-zinc-300">—</p>
                      ) : (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {splitProductInterests(account.interestedProducts).map((item) => (
                            <span
                              key={item}
                              className="rounded-full bg-apple-canvas px-2 py-0.5 text-[11.5px] text-zinc-700"
                            >
                              {item}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    <Field label="采购频率" value={account.purchaseFrequency} />
                    <Field label="质量要求" value={account.requiredQuality} />
                    <Field label="流量内容" value={account.trafficContent} />
                    <Field label="竞争对手" value={account.competitors} />
                    <Field label="年营收" value={account.annualRevenue} />
                    <Field label="员工人数" value={account.employeeCount} />
                    <Field label="成立年份" value={account.foundedYear} />
                    <Field label="市场联系人" value={account.marketContact} />
                  </div>
                  <div className={divider} />
                  <Field label="分析与备注" value={account.analysis} multiline />
                </section>
              </div>
            </div>
          )}

          <Modal
            open={contactOpen && canWrite}
            title={contactEditing ? "编辑联系人" : "新增联系人"}
            description={
              contactEditing
                ? "修正误输入；主联系人只有一个，设为其他联系人会自动降级原主联系人"
                : "保存后立即出现在联系人列表"
            }
            onClose={() => {
              if (!pending) {
                setContactOpen(false);
                setContactEditing(null);
                setContactError("");
                setContactBlocked(null);
              }
            }}
            pending={pending}
            footer={
              <>
                {contactError ? (
                  <p className="mr-auto max-w-[65%] text-[12px] leading-relaxed text-rose-600">
                    {contactError}
                  </p>
                ) : null}
                <button
                  type="button"
                  className={btnGhost}
                  onClick={() => {
                    setContactOpen(false);
                    setContactEditing(null);
                    setContactError("");
                    setContactBlocked(null);
                  }}
                  disabled={pending}
                >
                  取消
                </button>
                <button
                  type="submit"
                  form="contact-create-form"
                  className={btnBlue}
                  disabled={pending || Boolean(contactBlocked)}
                >
                  {pending ? "保存中…" : "保存联系人"}
                </button>
              </>
            }
          >
            <form
              key={contactEditing?.id ?? "new-contact"}
              id="contact-create-form"
              className={formGrid}
              onSubmit={(event) => {
                event.preventDefault();
                handleSaveContact(new FormData(event.currentTarget));
              }}
            >
              <label>
                <span className={fieldLabel}>姓名 *</span>
                <input
                  name="contactName"
                  required
                  maxLength={60}
                  defaultValue={contactEditing?.name ?? ""}
                  className={input}
                />
              </label>
              <label>
                <span className={fieldLabel}>职位</span>
                <input
                  name="jobTitle"
                  maxLength={60}
                  defaultValue={contactEditing?.jobTitle ?? ""}
                  className={input}
                />
              </label>
              <label>
                <span className={fieldLabel}>角色</span>
                <Select
                  name="roleType"
                  defaultValue={contactEditing?.roleType ?? ""}
                  className="w-full"
                  options={[
                    { value: "", label: "未指定" },
                    ...Object.entries(ROLE_LABEL).map(([value, label]) => ({ value, label })),
                  ]}
                />
              </label>
              <label>
                <span className={fieldLabel}>
                  手机
                  {contactChecking === "mobile" ? (
                    <span className="ml-1 font-normal text-zinc-400">校验中…</span>
                  ) : null}
                </span>
                <input
                  id="contact-mobile"
                  name="mobile"
                  maxLength={40}
                  defaultValue={contactEditing?.mobile ?? ""}
                  className={contactBlocked?.field === "mobile" ? `${input} ${inputInvalid}` : input}
                  aria-invalid={contactBlocked?.field === "mobile" || undefined}
                  onInput={() => {
                    clearContactBlock("mobile");
                    contactCheckedRef.current = {};
                  }}
                  onBlur={(event) => checkContactField("mobile", event.currentTarget.value, true)}
                />
              </label>
              <label>
                <span className={fieldLabel}>
                  邮箱
                  {contactChecking === "email" ? (
                    <span className="ml-1 font-normal text-zinc-400">校验中…</span>
                  ) : null}
                </span>
                <input
                  id="contact-email"
                  name="contactEmail"
                  type="email"
                  maxLength={120}
                  defaultValue={contactEditing?.email ?? ""}
                  className={contactBlocked?.field === "email" ? `${input} ${inputInvalid}` : input}
                  aria-invalid={contactBlocked?.field === "email" || undefined}
                  onInput={() => {
                    clearContactBlock("email");
                    contactCheckedRef.current = {};
                  }}
                  onBlur={(event) =>
                    checkContactField("email", event.currentTarget.value, event.currentTarget.checkValidity())
                  }
                />
              </label>
              <label>
                <span className={fieldLabel}>
                  电话
                  {contactChecking === "phone" ? (
                    <span className="ml-1 font-normal text-zinc-400">校验中…</span>
                  ) : null}
                </span>
                <input
                  id="contact-phone"
                  name="phone"
                  maxLength={40}
                  defaultValue={contactEditing?.phone ?? ""}
                  className={contactBlocked?.field === "phone" ? `${input} ${inputInvalid}` : input}
                  aria-invalid={contactBlocked?.field === "phone" || undefined}
                  onInput={() => {
                    clearContactBlock("phone");
                    contactCheckedRef.current = {};
                  }}
                  onBlur={(event) => checkContactField("phone", event.currentTarget.value, true)}
                />
              </label>
              <label>
                <span className={fieldLabel}>微信</span>
                <input
                  name="wechat"
                  maxLength={60}
                  defaultValue={contactEditing?.wechat ?? ""}
                  className={input}
                />
              </label>
              <label>
                <span className={fieldLabel}>
                  WhatsApp
                  {contactChecking === "whatsapp" ? (
                    <span className="ml-1 font-normal text-zinc-400">校验中…</span>
                  ) : null}
                </span>
                <input
                  id="contact-whatsapp"
                  name="whatsapp"
                  maxLength={60}
                  defaultValue={contactEditing?.whatsapp ?? ""}
                  className={
                    contactBlocked?.field === "whatsapp" ? `${input} ${inputInvalid}` : input
                  }
                  aria-invalid={contactBlocked?.field === "whatsapp" || undefined}
                  onInput={() => {
                    clearContactBlock("whatsapp");
                    contactCheckedRef.current = {};
                  }}
                  onBlur={(event) => checkContactField("whatsapp", event.currentTarget.value, true)}
                />
              </label>
              <label className="flex items-start gap-2 sm:col-span-2">
                <input
                  name="isPrimary"
                  type="checkbox"
                  defaultChecked={contactEditing?.isPrimary ?? contacts.length === 0}
                  disabled={Boolean(contactEditing?.isPrimary)}
                  className="mt-0.5 h-4 w-4 rounded border-zinc-300"
                />
                <span className="text-[12px] text-zinc-600">
                  设为主联系人
                  {contactEditing?.isPrimary ? (
                    <span className="ml-1 text-zinc-400">
                      （已是主联系人；如需更换，请编辑其他联系人并勾选此项）
                    </span>
                  ) : null}
                </span>
              </label>
            </form>
          </Modal>
        </div>
      ) : null}

      {tab === "interactions" ? (
        <div className="mt-4 grid gap-4 lg:grid-cols-[264px_minmax(0,1fr)]">
          {/* 左侧：客户摘要 + 联系人，空字段不占位 */}
          <aside className="flex flex-col gap-4">
            <section className={BENTO_CARD}>
              <h2 className="text-[13px] font-semibold tracking-tight text-zinc-900">客户信息</h2>
              <dl className="mt-3 space-y-2.5">
                {[
                  { label: "客户编号", value: account.code },
                  { label: "客户名称", value: account.name },
                  {
                    label: "国家 / 地区",
                    value:
                      dictLabel("region", account.country) || dictLabel("region", account.region),
                  },
                  { label: "来源", value: dictLabel("source", account.source) },
                  { label: "客户类型", value: dictLabel("customerType", account.customerType) },
                  { label: "产品", value: account.mainProducts || account.interestedProducts },
                ]
                  .filter((item) => item.value)
                  .map((item) => (
                    <div key={item.label} className="flex gap-3 text-[12px] leading-relaxed">
                      <dt className="w-[62px] shrink-0 text-zinc-400">{item.label}</dt>
                      <dd className="min-w-0 break-words text-zinc-900">{item.value}</dd>
                    </div>
                  ))}
                {account.grade ? (
                  <div className="flex items-center gap-3 text-[12px]">
                    <dt className="w-[62px] shrink-0 text-zinc-400">等级</dt>
                    <dd>
                      <span className={gradeBadge(dictLabel("grade", account.grade))}>
                        {dictLabel("grade", account.grade)} 级
                      </span>
                    </dd>
                  </div>
                ) : null}
              </dl>
            </section>

            <section className={BENTO_CARD}>
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-[13px] font-semibold tracking-tight text-zinc-900">联系人</h2>
                <span className={`${meta} tabular-nums`}>{contacts.length} 位</span>
              </div>
              {contacts.length === 0 ? (
                <p className="mt-3 text-[12px] text-zinc-400">暂无联系人</p>
              ) : (
                <ul className="mt-2 divide-y divide-black/[0.04]">
                  {contacts.map((contact) => (
                    <li key={contact.id} className="py-2.5 first:pt-1.5 last:pb-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="truncate text-[12.5px] font-medium text-zinc-900"
                          title={contact.name}
                        >
                          {contact.name}
                        </span>
                        {contact.isPrimary ? (
                          <span className="shrink-0 rounded-full bg-apple-blue-soft px-1.5 py-0.5 text-[10px] font-medium text-apple-blue">
                            主
                          </span>
                        ) : null}
                      </div>
                      {contact.jobTitle ? (
                        <p className="mt-0.5 truncate text-[11px] text-zinc-400">{contact.jobTitle}</p>
                      ) : null}
                      {contact.email ? (
                        <div className="group mt-1 flex w-full items-center gap-1">
                          {/* 点击邮箱直接在新标签页写邮件，与「联系记录」里的邮箱入口保持一致 */}
                          <button
                            type="button"
                            onClick={() =>
                              openComposeWindow({ accountId: account.id, to: contact.email })
                            }
                            title="写邮件（新标签页）"
                            className="min-w-0 flex-1 truncate text-left text-[11.5px] text-zinc-600 transition-colors hover:text-apple-blue"
                          >
                            {contact.email}
                          </button>
                          <button
                            type="button"
                            onClick={() => void copyText(contact.email)}
                            title="复制邮箱"
                            className="shrink-0 text-zinc-400 transition-colors hover:text-apple-blue"
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                        </div>
                      ) : null}
                      {contact.mobile || contact.phone ? (
                        <p className="mt-0.5 truncate text-[11.5px] tabular-nums text-zinc-500">
                          {contact.mobile || contact.phone}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </aside>

          {/* 右侧：筛选 + 动作 + 高密度表格 + 独立预览板块 */}
          <div className="min-w-0 space-y-4">
          <section className={`min-w-0 overflow-hidden ${cardSurface}`}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-4">
              <div className={segmented}>
                {LOG_DIRECTION_TABS.map((option) => (
                  <button
                    key={option.value || "all"}
                    type="button"
                    onClick={() => setLogDirection(option.value)}
                    className={logDirection === option.value ? segmentedActive : segmentedIdle}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <div className={segmented}>
                {LOG_KIND_TABS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setLogKind(option.value)}
                    className={logKind === option.value ? segmentedActive : segmentedIdle}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <Select
                className="w-[112px]"
                value={logPurpose}
                onValueChange={setLogPurpose}
                options={[
                  { value: "", label: "目的：全部" },
                  ...logPurposeOptions.map((item) => ({ value: item, label: item })),
                ]}
              />
              <Select
                className="w-[112px]"
                value={logStatus}
                onValueChange={setLogStatus}
                options={[
                  { value: "", label: "状态：全部" },
                  { value: "followed", label: "已跟进" },
                  { value: "pending", label: "待跟进" },
                ]}
              />
              <Select
                className="w-[112px]"
                value={logOpportunity}
                onValueChange={setLogOpportunity}
                options={[
                  { value: "", label: "商机：全部" },
                  { value: "yes", label: "仅商机" },
                  { value: "no", label: "非商机" },
                ]}
              />
              <div className="ml-auto flex items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                  <input
                    value={logKeyword}
                    onChange={(event) => setLogKeyword(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        setLogQuery(logKeyword);
                      }
                    }}
                    placeholder="搜索主题 / 摘要 / 联系人"
                    className={`${inputInline} ui-search w-[212px]`}
                  />
                </div>
                <button type="button" className={btnBlue} onClick={() => setLogQuery(logKeyword)}>
                  搜索
                </button>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-black/[0.05] px-4 py-3">
              {canWrite ? (
                <button
                  type="button"
                  className={btnBlue}
                  onClick={openLogForm}
                  disabled={pending}
                >
                  写联系记录
                </button>
              ) : null}
              {canWrite ? (
                <button
                  type="button"
                  className={btnGhost}
                  onClick={openComposeForAccount}
                  disabled={pending}
                >
                  <Mail className="h-3.5 w-3.5" />
                  写邮件
                </button>
              ) : null}
              {canWrite ? (
                <Link
                  href={`/crm/mail?backfill=${account.id}`}
                  className={`${btnGhost} inline-flex items-center gap-1.5`}
                  title="到邮件中心按客户域名补拉历史邮件"
                >
                  <History className="h-3.5 w-3.5" />
                  历史邮件补拉
                </Link>
              ) : null}
              <div className="ml-auto flex flex-wrap items-center gap-2.5">
                {logTotal > LOG_PAGE_SIZE ? (
                  <>
                    <div className="flex items-center gap-1">
                      {logPageButtons(logPage, totalLogPages).map((page, index) =>
                        page === "…" ? (
                          <span key={`gap-${index}`} className="px-0.5 text-[11px] text-zinc-400">
                            …
                          </span>
                        ) : (
                          <button
                            key={page}
                            type="button"
                            disabled={logLoading}
                            onClick={() => {
                              if (page !== logPage) {
                                void loadLogs(page);
                              }
                            }}
                            className={`h-7 min-w-[26px] rounded-lg px-1.5 text-[11.5px] tabular-nums transition-colors disabled:opacity-50 ${
                              page === logPage
                                ? "bg-apple-blue text-white"
                                : "bg-apple-canvas text-zinc-600 hover:bg-apple-hover-tint"
                            }`}
                          >
                            {page}
                          </button>
                        ),
                      )}
                    </div>
                    <span className={`${meta} whitespace-nowrap tabular-nums`}>
                      共 {logTotal} 条 · {logPage}/{totalLogPages} 页
                    </span>
                    <div className="flex items-center gap-1">
                      <input
                        value={pageInput}
                        onChange={(event) => setPageInput(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            jumpToLogPage(pageInput);
                          }
                        }}
                        inputMode="numeric"
                        aria-label="跳转页码"
                        placeholder="页码"
                        className="ui-control ui-control-xs w-14 text-center tabular-nums"
                      />
                      <button
                        type="button"
                        className={btnGhost}
                        disabled={logLoading}
                        onClick={() => jumpToLogPage(pageInput)}
                      >
                        跳转
                      </button>
                    </div>
                  </>
                ) : (
                  <span className={`${meta} tabular-nums`}>共 {logTotal} 条</span>
                )}
                <button type="button" className={btnGhost} onClick={() => setLogColumnsOpen(true)}>
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  列显示
                </button>
              </div>
            </div>

            {!logColumnsReady || logLoading ? (
              <SkeletonGroup
                label="正在加载联系记录"
                className="space-y-2 border-t border-black/[0.05] px-4 py-4"
              >
                {[0, 1, 2, 3].map((row) => (
                  <Skeleton key={row} className="h-8 rounded-lg bg-apple-canvas" />
                ))}
              </SkeletonGroup>
            ) : logRows.length === 0 ? (
              <EmptyState className="m-4">
                {logTotal === 0
                  ? "还没有联系记录。点击「写联系记录」登记第一次沟通。"
                  : "没有符合筛选条件的联系记录。"}
              </EmptyState>
            ) : (
              <div className="overflow-x-auto border-t border-black/[0.05]">
                <div style={{ minWidth: logGridMinWidth }}>
                  <div
                    className="grid select-none items-center border-b border-black/[0.06] px-4 pb-2 pt-3 text-[11px] font-medium text-zinc-400"
                    style={{ gridTemplateColumns: logGridTemplate }}
                  >
                    {shownLogColumns.map((column, index) => (
                      <div
                        key={column.key}
                        className={`relative flex min-w-0 items-center pr-3 ${
                          index === 0 ? "" : "pl-3"
                        }`}
                      >
                        <span className="truncate">{column.label}</span>
                        <span
                          role="separator"
                          aria-label={`调整${column.label}列宽`}
                          title="拖动调整列宽"
                          onMouseDown={(event) => startLogResize(column.key, event)}
                          className="group absolute right-0 top-1/2 z-10 flex h-5 w-3 -translate-y-1/2 translate-x-1/2 cursor-col-resize items-center justify-center"
                        >
                          <span className="h-2.5 w-px bg-black/10 transition-colors group-hover:bg-apple-blue" />
                        </span>
                      </div>
                    ))}
                    <span className="text-right">操作</span>
                  </div>
                  {/* 超过 10 条时固定可视高度并内部滚动，默认只看到 10 条 */}
                  <div className={logRows.length > LOG_VISIBLE_ROWS ? "max-h-[420px] overflow-y-auto" : ""}>
                    <ul className="divide-y divide-black/[0.04]">
                      {logRows.map((item) => (
                        <li
                          key={item.id}
                          onClick={() => handleLogClick(item)}
                          onDoubleClick={() => handleLogDoubleClick(item)}
                          className={`grid cursor-pointer items-center px-4 py-2.5 transition-colors ${
                            previewLog?.id === item.id
                              ? "bg-apple-blue-soft/50"
                              : "hover:bg-apple-canvas/50"
                          }`}
                          style={{ gridTemplateColumns: logGridTemplate }}
                        >
                          {shownLogColumns.map((column, index) => (
                            <div
                              key={column.key}
                              className={`min-w-0 overflow-hidden pr-3 ${
                                index === 0 ? "" : "pl-3"
                              }`}
                            >
                              {renderLogCell(item, column.key)}
                            </div>
                          ))}
                          <div className="flex items-center justify-end gap-2.5">
                            <button
                              type="button"
                              className="text-[12px] text-apple-blue transition-opacity hover:underline"
                              onClick={(event) => {
                                event.stopPropagation();
                                openEditLog(item);
                              }}
                            >
                              编辑
                            </button>
                            {isL1 ? (
                              <button
                                type="button"
                                className="text-[12px] text-rose-500 transition-colors hover:underline"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setDeleteTargetLog(item);
                                }}
                              >
                                删除
                              </button>
                            ) : null}
                            {item.channel === "mail" && item.mailMessageId ? (
                              <button
                                type="button"
                                className="text-[12px] text-zinc-500 transition-colors hover:text-apple-blue hover:underline"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  replyInteraction(item);
                                }}
                              >
                                回复
                              </button>
                            ) : null}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* 列表下方独立预览板块：未选中时展示占位提示 */}
          <section className={cardSurface}>
            <div className="flex items-center justify-between gap-3 border-b border-black/[0.05] px-4 py-3">
              <div>
                <h2 className="text-[13px] font-semibold tracking-tight text-zinc-900">记录预览</h2>
                <p className="mt-0.5 text-[11px] text-zinc-400">
                  单击查看完整详情；双击邮件行可在新标签页打开完整邮件
                </p>
              </div>
              {previewLog ? (
                <button type="button" className={btnGhost} onClick={() => setPreviewLog(null)}>
                  关闭预览
                </button>
              ) : null}
            </div>

            {!previewLog ? (
              <p className="px-4 py-9 text-center text-[12px] text-zinc-400">
                在上方列表中单击任意记录，这里会展示完整内容。
              </p>
            ) : (
              <div className="px-4 py-4">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={badge(
                      previewLog.direction === "out"
                        ? "blue"
                        : previewLog.direction === "in"
                          ? "ok"
                          : "muted",
                    )}
                  >
                    {previewLog.direction === "out" ? "出" : previewLog.direction === "in" ? "进" : "内部"}
                  </span>
                  <span className={badge("muted")}>
                    {CHANNEL_LABEL[previewLog.channel] ?? previewLog.channel}
                  </span>
                  {previewLog.purpose ? <span className={badge("muted")}>{previewLog.purpose}</span> : null}
                  <span className={badge(previewLog.status === "pending" ? "warn" : "ok")}>
                    {previewLog.status === "pending" ? "待跟进" : "已跟进"}
                  </span>
                  {previewLog.isOpportunity ? <span className={badge("blue")}>商机</span> : null}
                </div>
                <h3 className="mt-2 break-words text-[14px] font-semibold tracking-tight text-zinc-900">
                  {previewLog.subject || "（无主题）"}
                </h3>

                <dl className="mt-3 grid gap-x-6 gap-y-1.5 text-[12px] sm:grid-cols-2">
                  <div className="flex gap-3">
                    <dt className="w-[62px] shrink-0 text-zinc-400">时间</dt>
                    <dd className="min-w-0 tabular-nums text-zinc-800">
                      {formatDateTime(previewLog.occurredAt)}
                    </dd>
                  </div>
                  {previewLog.channel === "mail" ? (
                    <>
                      <div className="flex gap-3">
                        <dt className="w-[62px] shrink-0 text-zinc-400">发件人</dt>
                        <dd className="min-w-0 break-words text-zinc-800">
                          {previewMail
                            ? previewMail.direction === "in"
                              ? previewMail.fromAddr || "—"
                              : previewMail.fromAddr || previewMail.accountEmail
                            : previewLog.direction === "in"
                              ? previewLog.contactName || "—"
                              : previewLog.ownerName}
                        </dd>
                      </div>
                      <div className="flex gap-3">
                        <dt className="w-[62px] shrink-0 text-zinc-400">收件人</dt>
                        <dd className="min-w-0 break-words text-zinc-800">
                          {previewMail
                            ? previewMail.toAddrs.join(", ") || "—"
                            : previewLog.direction === "in"
                              ? previewLog.ownerName
                              : previewLog.contactName || "—"}
                        </dd>
                      </div>
                      <div className="flex gap-3">
                        <dt className="w-[62px] shrink-0 text-zinc-400">抄送人</dt>
                        <dd className="min-w-0 break-words text-zinc-800">
                          {previewMail ? previewMail.ccAddrs.join(", ") || "—" : "—"}
                        </dd>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex gap-3">
                        <dt className="w-[62px] shrink-0 text-zinc-400">联系人</dt>
                        <dd className="min-w-0 break-words text-zinc-800">
                          {previewLog.contactName || (previewContact?.email ? "" : "—")}
                          {previewContact?.email ? (
                            <>
                              {previewLog.contactName ? " · " : ""}
                              <button
                                type="button"
                                className="text-apple-blue transition-colors hover:underline"
                                title="写邮件（新标签页）"
                                onClick={() =>
                                  openComposeWindow({ accountId: account.id, to: previewContact.email })
                                }
                              >
                                {previewContact.email}
                              </button>
                            </>
                          ) : null}
                        </dd>
                      </div>
                      <div className="flex gap-3">
                        <dt className="w-[62px] shrink-0 text-zinc-400">销售员</dt>
                        <dd className="min-w-0 break-words text-zinc-800">{previewLog.ownerName}</dd>
                      </div>
                    </>
                  )}
                  {previewLog.nextFollowAt ? (
                    <div className="flex gap-3">
                      <dt className="w-[62px] shrink-0 text-zinc-400">下次跟进</dt>
                      <dd className="min-w-0 tabular-nums text-apple-blue">
                        {formatDateOnly(previewLog.nextFollowAt)}
                      </dd>
                    </div>
                  ) : null}
                </dl>

                <div className="mt-4">
                  <h4 className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-zinc-400">
                    {previewLog.channel === "mail" ? "邮件正文" : "沟通内容"}
                  </h4>
                  {previewLog.channel === "mail" && previewMailLoading ? (
                    <p className="mt-2 text-[12px] text-zinc-400">正在加载邮件正文…</p>
                  ) : previewLog.channel === "mail" && previewMail ? (
                    previewMail.bodyHtml ? (
                      <div
                        className="mt-2 max-h-[360px] overflow-y-auto break-words text-[13px] leading-relaxed text-zinc-700 [&_a]:text-apple-blue [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:border-black/10 [&_blockquote]:pl-3 [&_blockquote]:text-zinc-500 [&_img]:max-w-full [&_ol]:list-decimal [&_ol]:pl-5 [&_table]:text-[12.5px] [&_ul]:list-disc [&_ul]:pl-5"
                        dangerouslySetInnerHTML={{ __html: previewMail.bodyHtml }}
                      />
                    ) : (
                      <p className="mt-2 max-h-[360px] overflow-y-auto whitespace-pre-wrap break-words text-[13px] leading-relaxed text-zinc-700">
                        {previewMail.bodyText || "（无正文）"}
                      </p>
                    )
                  ) : (
                    <p className="mt-2 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-zinc-700">
                      {previewLog.content || "（无内容）"}
                    </p>
                  )}
                </div>

                {previewMail && previewMail.attachments.length > 0 ? (
                  <div className="mt-4">
                    <h4 className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-zinc-400">
                      附件（{previewMail.attachments.length}）
                    </h4>
                    <ul className="mt-2 flex flex-wrap gap-2">
                      {previewMail.attachments.map((attachment) => (
                        <li key={attachment.id}>
                          <a
                            href={`/api/mail/attachments/${attachment.id}`}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-black/[0.06] bg-apple-canvas px-2.5 py-1.5 text-[11.5px] text-zinc-700 transition-colors hover:border-apple-blue/30 hover:text-apple-blue"
                          >
                            <Paperclip className="h-3 w-3" />
                            <span className="max-w-[220px] truncate">{attachment.filename}</span>
                            <span className="text-[10px] tabular-nums text-zinc-400">
                              {formatFileSize(attachment.sizeBytes)}
                            </span>
                          </a>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            )}
          </section>
          </div>
        </div>
      ) : null}

      {tab === "products" ? (
        <section className="mt-4">
          <AccountProductsTab
            accountId={account.id}
            items={customerProducts}
            options={productOptions}
            canWrite={canWriteProduct}
          />
        </section>
      ) : null}

      {tab === "documents" ? (
        <section className={`${card} mt-4`}>
          <div className={cardHead}>
            <h2 className={cardTitle}>相关文档</h2>
            <span className={meta}>{documents.length} 个附件 · 单个不超过 20 MB</span>
          </div>
          {canWrite ? (
            <form onSubmit={handleUploadDocument} className={`${actions} mb-4`}>
              <input type="file" name="document" required className="text-[12px] text-zinc-600" />
              <button type="submit" className={btnBlue} disabled={pending}>
                {pending ? "上传中…" : "上传附件"}
              </button>
            </form>
          ) : (
            <p className={cardDesc}>只读：需要客户写权限才能上传或删除附件。</p>
          )}
          {documents.length === 0 ? (
            <EmptyState>还没有上传文档。</EmptyState>
          ) : (
            <ul className="divide-y divide-black/[0.04]">
              {documents.map((item) => (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center gap-2 py-3 first:pt-0 last:pb-0"
                >
                  <a
                    className="link-action text-[13px]"
                    href={`/api/crm/documents/${item.id}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {item.name}
                  </a>
                  <span className={meta}>
                    {formatFileSize(item.sizeBytes)} · {item.uploaderName} ·{" "}
                    {formatDateTime(item.createdAt)}
                  </span>
                  {canWrite && isL1 ? (
                    <button
                      type="button"
                      className="ml-auto text-[12px] text-rose-500 transition-colors hover:underline disabled:opacity-40"
                      onClick={() => setPendingDocument(item)}
                      disabled={pending}
                    >
                      删除
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {tab === "quotes" ? (
        <section className={`${card} mt-4`}>
          <div className={cardHead}>
            <h2 className={cardTitle}>报价历史</h2>
            <span className={meta}>共 {quoteHistory.length} 条 · 只读，数据来自报价单</span>
          </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[12px]">
                <thead>
                  <tr className={`border-b border-black/[0.06] text-left ${meta}`}>
                    <th className="py-2 pr-3 font-medium">报价单号</th>
                    <th className="py-2 pr-3 font-medium">报价日期</th>
                    <th className="py-2 pr-3 font-medium">有效期</th>
                    <th className="py-2 pr-3 font-medium">状态</th>
                    <th className="py-2 pr-3 font-medium">版本</th>
                    <th className="py-2 pr-3 text-right font-medium">金额</th>
                    <th className="py-2 font-medium">合同号</th>
                  </tr>
                </thead>
                <tbody>
                  {quoteHistory.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-3 py-10">
                        <EmptyState>暂无可见的报价记录。</EmptyState>
                      </td>
                    </tr>
                  ) : null}
                  {quoteHistory.map((row) => (
                    <tr key={row.id} className="border-b border-black/[0.04] last:border-0">
                      <td className="py-2 pr-3">
                        <a
                          className="link-action"
                          href={`/crm/quotes?q=${encodeURIComponent(row.code)}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {row.code}
                        </a>
                      </td>
                      <td className="py-2 pr-3 tabular-nums">{row.quoteDate || "—"}</td>
                      <td className="py-2 pr-3 tabular-nums">{row.validUntil || "—"}</td>
                      <td className="py-2 pr-3">{QUOTE_STATUS_LABEL[row.status] ?? row.status}</td>
                      <td className="py-2 pr-3 tabular-nums">第 {row.revisionNo} 版</td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {moneyText(row.currency, row.totalAmount)}
                      </td>
                      <td className="py-2">{row.contractCode || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
        </section>
      ) : null}

      {tab === "deals" ? (
        <section className={`${card} mt-4`}>
          <div className={cardHead}>
            <h2 className={cardTitle}>成交历史</h2>
            <span className={meta}>共 {dealHistory.length} 条 · 只读，数据来自合同</span>
          </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[12px]">
                <thead>
                  <tr className={`border-b border-black/[0.06] text-left ${meta}`}>
                    <th className="py-2 pr-3 font-medium">合同号</th>
                    <th className="py-2 pr-3 font-medium">签约日期</th>
                    <th className="py-2 pr-3 font-medium">最迟装运</th>
                    <th className="py-2 pr-3 font-medium">合同状态</th>
                    <th className="py-2 pr-3 font-medium">执行进度</th>
                    <th className="py-2 text-right font-medium">金额</th>
                  </tr>
                </thead>
                <tbody>
                  {dealHistory.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-3 py-10">
                        <EmptyState>暂无可见的成交记录。</EmptyState>
                      </td>
                    </tr>
                  ) : null}
                  {dealHistory.map((row) => (
                    <tr key={row.id} className="border-b border-black/[0.04] last:border-0">
                      <td className="py-2 pr-3">
                        <a
                          className="link-action"
                          href={`/crm/contracts?q=${encodeURIComponent(row.code)}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {row.code}
                        </a>
                      </td>
                      <td className="py-2 pr-3 tabular-nums">{row.contractDate}</td>
                      <td className="py-2 pr-3 tabular-nums">{row.latestShipDate || "—"}</td>
                      <td className="py-2 pr-3">{CONTRACT_STATUS_LABEL[row.status] ?? row.status}</td>
                      <td className="py-2 pr-3">
                        {EXECUTION_LABEL[row.executionStatus] ?? row.executionStatus}
                      </td>
                      <td className="py-2 text-right tabular-nums">
                        {moneyText(row.currency, row.totalAmount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
        </section>
      ) : null}

      {tab === "shipments" ? (
        <section className={`${card} mt-4`}>
          <div className={cardHead}>
            <h2 className={cardTitle}>出运历史</h2>
            <span className={meta}>共 {shipmentHistory.length} 条 · 只读，数据来自出货记录</span>
          </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[12px]">
                <thead>
                  <tr className={`border-b border-black/[0.06] text-left ${meta}`}>
                    <th className="py-2 pr-3 font-medium">出货日期</th>
                    <th className="py-2 pr-3 font-medium">合同号</th>
                    <th className="py-2 pr-3 font-medium">发票号</th>
                    <th className="py-2 pr-3 font-medium">运输方式</th>
                    <th className="py-2 pr-3 font-medium">装运港 → 目的港</th>
                    <th className="py-2 text-right font-medium">出货金额</th>
                  </tr>
                </thead>
                <tbody>
                  {shipmentHistory.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-3 py-10">
                        <EmptyState>暂无可见的出运记录。</EmptyState>
                      </td>
                    </tr>
                  ) : null}
                  {shipmentHistory.map((row) => (
                    <tr key={row.id} className="border-b border-black/[0.04] last:border-0">
                      <td className="py-2 pr-3 tabular-nums">{row.shipDate}</td>
                      <td className="py-2 pr-3">
                        <a
                          className="link-action"
                          href={`/crm/contracts/shipments?contractCode=${encodeURIComponent(row.contractCode)}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {row.contractCode}
                        </a>
                      </td>
                      <td className="py-2 pr-3">{row.invoiceNo || "—"}</td>
                      <td className="py-2 pr-3">{row.transportMode || "—"}</td>
                      <td className="py-2 pr-3">
                        {[row.portLoading, row.portDestination].filter(Boolean).join(" → ") || "—"}
                      </td>
                      <td className="py-2 text-right tabular-nums">{moneyText(row.currency, row.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
        </section>
      ) : null}

      {tab === "samples" ? (
        <section className={`${card} mt-4`}>
          <div className={cardHead}>
            <h2 className={cardTitle}>寄样历史</h2>
            <span className={meta}>共 {sampleHistory.length} 条 · 只读，数据来自样品寄样单</span>
          </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[12px]">
                <thead>
                  <tr className={`border-b border-black/[0.06] text-left ${meta}`}>
                    <th className="py-2 pr-3 font-medium">寄样单号</th>
                    <th className="py-2 pr-3 font-medium">寄出日期</th>
                    <th className="py-2 pr-3 font-medium">类型</th>
                    <th className="py-2 pr-3 font-medium">收件人</th>
                    <th className="py-2 pr-3 font-medium">快递公司 / 单号</th>
                    <th className="py-2 pr-3 font-medium">状态</th>
                    <th className="py-2 pr-3 text-right font-medium">样品费</th>
                    <th className="py-2 text-right font-medium">快递费</th>
                  </tr>
                </thead>
                <tbody>
                  {sampleHistory.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-3 py-10">
                        <EmptyState>暂无可见的寄样记录。</EmptyState>
                      </td>
                    </tr>
                  ) : null}
                  {sampleHistory.map((row) => (
                    <tr key={row.id} className="border-b border-black/[0.04] last:border-0">
                      <td className="py-2 pr-3">
                        <a
                          className="link-action"
                          href={`/crm/samples?q=${encodeURIComponent(row.code)}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {row.code}
                        </a>
                        {row.itemCount > 0 ? (
                          <span className="ml-1.5 text-[11px] text-zinc-400">{row.itemCount} 项</span>
                        ) : null}
                      </td>
                      <td className="py-2 pr-3 tabular-nums">{row.shipDate || "—"}</td>
                      <td className="py-2 pr-3">{SAMPLE_TARGET_TEXT[row.targetType] ?? row.targetType}</td>
                      <td className="py-2 pr-3">{row.receiverName || "—"}</td>
                      <td className="py-2 pr-3">
                        {[row.courierCompany, row.trackingNo].filter(Boolean).join(" / ") || "—"}
                      </td>
                      <td className="py-2 pr-3">{SAMPLE_STATUS_TEXT[row.status] ?? row.status}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {moneyText(row.currency, row.sampleFee)}
                      </td>
                      <td className="py-2 text-right tabular-nums">{row.courierFee}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
        </section>
      ) : null}

      {tab === "complaints" ? (
        <AccountComplaintsTab
          accountId={account.id}
          rows={complaints}
          canWrite={canComplaintManage}
        />
      ) : null}

      {tab === "banks" ? (
        <AccountBankTab
          accountId={account.id}
          rows={bankAccounts}
          canWrite={canCreditPolicy}
          canReveal={canCreditRead}
        />
      ) : null}

      {tab === "insurance" ? (
        <AccountInsuranceTab
          accountId={account.id}
          rows={creditInsurances}
          canWrite={canCreditPolicy}
          canReveal={canCreditRead}
        />
      ) : null}

      {tab === "history" ? (
        <section className={`${card} mt-4`}>
          <div className={cardHead}>
            <h2 className={cardTitle}>修改历史</h2>
            <span className={meta}>共 {historyTotal} 条 · 每页 50 条</span>
          </div>
          {!canAuditRead ? (
            <EmptyState>当前账号没有审计查看权限，无法查看修改历史。</EmptyState>
          ) : history.length === 0 ? (
            <EmptyState>暂无可见的修改记录。</EmptyState>
          ) : (
            <ul className="divide-y divide-black/[0.04]">
              {history.map((entry, index) => {
                const changes = Array.isArray(entry.payload.changes)
                  ? (entry.payload.changes as { label?: string; from?: string; to?: string }[])
                  : [];
                return (
                  <li key={`${entry.createdAt}-${index}`} className="py-3 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-semibold text-zinc-900" title={entry.action}>
                        {auditActionLabel(entry.action)}
                      </span>
                      <span className={meta}>
                        {entry.actorName} · {formatDateTime(entry.createdAt)}
                      </span>
                    </div>
                    {changes.length > 0 ? (
                      <ul className="mt-2 flex flex-col gap-1">
                        {changes.map((change, changeIndex) => (
                          <li key={changeIndex} className="text-[12px] leading-relaxed text-zinc-600">
                            <span className="text-zinc-900">{change.label ?? "字段"}</span>：
                            <span className="text-zinc-400">{change.from || "空"}</span>
                            <span className="mx-1 text-zinc-400">→</span>
                            <span className="text-zinc-900">{change.to || "空"}</span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          {canAuditRead && historyPageCount > 1 ? (
            <Pagination
              className="mt-4"
              variant="numbered"
              page={historyPage}
              pageCount={historyPageCount}
              summary={`共 ${historyTotal} 条`}
              onPageChange={(next) => {
                router.push(`/crm/archives/${account.id}?tab=history&hpage=${next}`, {
                  scroll: false,
                });
              }}
            />
          ) : null}
        </section>
      ) : null}

      {activeTab.stage ? (
        <section className={`${card} mt-4`}>
          <div className={cardHead}>
            <h2 className={cardTitle}>{activeTab.label}</h2>
            <span className={badge("warn")}>{activeTab.stage} 上线</span>
          </div>
          <p className={cardDesc}>
            该页签的数据源与权限已在总体方案中冻结，随 {activeTab.stage} 一并落地。当前阶段先把档案与联系人跑通。
          </p>
        </section>
      ) : null}

      <Modal
        open={shareOpen}
        title="共享客户（只读）"
        description="W1-05 · 被共享人可查看该客户档案，不能编辑"
        onClose={() => {
          if (!pending) {
            setShareOpen(false);
          }
        }}
        pending={pending}
        footer={
          <>
            {isL1 ? (
              <Link
                href="/admin/permissions?tab=scope"
                className="mr-auto text-[12px] text-apple-blue transition-colors hover:underline"
                onClick={() => setShareOpen(false)}
              >
                前往权限中心高级管理
              </Link>
            ) : null}
            <button
              type="button"
              className={btnGhost}
              onClick={() => setShareOpen(false)}
              disabled={pending}
            >
              关闭
            </button>
            <button type="button" className={btnBlue} onClick={handleShare} disabled={pending || !shareGrantee}>
              {pending ? "处理中…" : "确认共享"}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="rounded-xl bg-apple-canvas px-4 py-3">
            <p className="text-[11px] text-zinc-500">共享对象</p>
            <p className="mt-0.5 text-[13px] font-medium text-zinc-900">{account.name}</p>
            <p className="mt-0.5 text-[11px] text-zinc-500">{account.code}</p>
          </div>

          {shareError ? (
            <p className="rounded-xl bg-rose-50 px-3 py-2 text-[12px] leading-relaxed text-rose-600">
              {shareError}
            </p>
          ) : null}
          {shareNotice ? (
            <p className="rounded-xl bg-emerald-50 px-3 py-2 text-[12px] leading-relaxed text-emerald-600">
              {shareNotice}
            </p>
          ) : null}

          <div className="space-y-3">
            <label className="block">
              <span className={fieldLabel}>共享给 *</span>
              <Select
                className="w-full"
                value={shareGrantee}
                onValueChange={setShareGrantee}
                options={[
                  { value: "", label: "请选择员工" },
                  ...shareMembers.map((member) => ({
                    value: member.id,
                    label: `${member.name} · ${member.departmentName}`,
                  })),
                ]}
              />
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block">
                <span className={fieldLabel}>有效期（可选）</span>
                <input
                  type="datetime-local"
                  className={input}
                  value={shareValidUntil}
                  onChange={(event) => setShareValidUntil(event.target.value)}
                />
              </label>
              <label className="block">
                <span className={fieldLabel}>共享原因</span>
                <input
                  className={input}
                  maxLength={200}
                  value={shareReason}
                  onChange={(event) => setShareReason(event.target.value)}
                  placeholder="如：协助跟进报价"
                />
              </label>
            </div>
          </div>

          <div>
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-[12px] font-semibold text-zinc-900">已共享员工</p>
              <span className={`${meta} shrink-0 tabular-nums`}>{shares.length} 人</span>
            </div>
            {shares.length === 0 ? (
              <p className="mt-2 text-[12px] text-zinc-400">还没有共享记录。</p>
            ) : (
              <ul className="mt-2 divide-y divide-black/[0.04] rounded-xl border border-black/[0.05]">
                {shares.map((share) => (
                  <li key={share.id} className="flex items-start justify-between gap-3 px-3 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-medium text-zinc-900">
                        {share.granteeName}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] text-zinc-400">
                        {share.validUntil ? `有效期至 ${formatDateTime(share.validUntil)}` : "长期有效"}
                        {share.reason ? ` · ${share.reason}` : ""}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="shrink-0 text-[12px] text-rose-500 transition-colors hover:underline disabled:opacity-40"
                      onClick={() => setPendingUnshare(share)}
                      disabled={pending}
                    >
                      撤销
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <p className="text-[11px] leading-relaxed text-zinc-400">
            只读共享不改变客户归属；被共享人可在客户列表与档案详情中查看该客户，但不能编辑。write / manage 等高级授权请前往权限中心。
          </p>
        </div>
      </Modal>

      <ConfirmDialog
        open={pendingUnshare !== null}
        title="撤销共享"
        description={
          pendingUnshare
            ? `确认撤销对「${pendingUnshare.granteeName}」的只读共享？撤销后对方将不能再查看该客户档案。`
            : ""
        }
        confirmLabel="撤销共享"
        danger
        pending={pending}
        onConfirm={() => {
          const target = pendingUnshare;
          setPendingUnshare(null);
          if (target) {
            handleUnshare(target.id);
          }
        }}
        onCancel={() => {
          if (!pending) {
            setPendingUnshare(null);
          }
        }}
      />

      <ConfirmDialog
        open={pendingDocument !== null}
        title="删除附件"
        description={pendingDocument ? `确认删除「${pendingDocument.name}」？文件会同时从存储中移除。` : ""}
        confirmLabel="删除"
        danger
        pending={pending}
        onConfirm={() => {
          const target = pendingDocument;
          setPendingDocument(null);
          if (target) {
            handleDeleteDocument(target);
          }
        }}
        onCancel={() => {
          if (!pending) {
            setPendingDocument(null);
          }
        }}
      />

      <ColumnSettingsModal
        open={logColumnsOpen}
        columns={logSettings}
        definitions={CONTACT_LOG_COLUMN_DEFINITIONS}
        onClose={() => setLogColumnsOpen(false)}
        onConfirm={(next) => {
          setLogSettings(next);
          setLogColumnsOpen(false);
        }}
      />

      <Modal
        open={logFormOpen}
        title={editingLog ? "编辑联系记录" : "写联系记录"}
        description={editingLog ? "保存后写入修改历史（修改人、时间、变更内容）" : "默认带出主联系人与当前时间"}
        pending={pending}
        onClose={() => {
          if (!pending) {
            setLogFormOpen(false);
          }
        }}
        footer={
          <>
            <button
              type="button"
              className={btnGhost}
              disabled={pending}
              onClick={() => setLogFormOpen(false)}
            >
              取消
            </button>
            <button type="submit" form="contact-log-form" className={btnBlue} disabled={pending}>
              {pending ? "保存中…" : "保存记录"}
            </button>
          </>
        }
      >
        <form
          id="contact-log-form"
          className="space-y-3.5"
          onSubmit={(event) => {
            event.preventDefault();
            handleSubmitInteraction(new FormData(event.currentTarget));
          }}
        >
          <div className={formGrid}>
            <label className="sm:col-span-2">
              <span className={fieldLabel}>跟进主题 *</span>
              <input
                name="subject"
                required
                maxLength={120}
                defaultValue={editingLog?.subject ?? ""}
                className={input}
                placeholder="一句话说明本次沟通"
              />
            </label>
            <label>
              <span className={fieldLabel}>联系人</span>
              <Select
                className="w-full"
                value={formContactId}
                onValueChange={setFormContactId}
                options={[
                  { value: "", label: contacts.length > 0 ? "未指定" : "暂无联系人" },
                  ...contacts.map((contact) => ({
                    value: contact.id,
                    label: contact.isPrimary ? `${contact.name}（主联系人）` : contact.name,
                  })),
                ]}
              />
            </label>
            <label>
              <span className={fieldLabel}>跟进时间</span>
              <input
                name="occurredAt"
                type="datetime-local"
                defaultValue={
                  editingLog ? localDateTimeValue(new Date(editingLog.occurredAt)) : localDateTimeValue()
                }
                className={input}
              />
            </label>
          </div>

          <div>
            <span className={fieldLabel}>方向</span>
            <ChipGroup value={formDirection} options={LOG_DIRECTION_OPTIONS} onChange={setFormDirection} />
          </div>
          <div>
            <span className={fieldLabel}>沟通方式</span>
            <ChipGroup value={formChannel} options={LOG_CHANNEL_OPTIONS} onChange={setFormChannel} />
          </div>
          <div>
            <span className={fieldLabel}>目的</span>
            <ChipGroup
              value={formPurpose}
              options={[
                { value: "", label: "未指定" },
                ...PURPOSE_OPTIONS.map((item) => ({ value: item, label: item })),
              ]}
              onChange={setFormPurpose}
            />
          </div>
          <div>
            <span className={fieldLabel}>状态</span>
            <ChipGroup value={formStatus} options={LOG_STATUS_OPTIONS} onChange={setFormStatus} />
          </div>

          <div className={formGrid}>
            <label>
              <span className={fieldLabel}>下次跟进</span>
              <input
                name="nextFollowAt"
                type="date"
                defaultValue={editingLog?.nextFollowAt ? editingLog.nextFollowAt.slice(0, 10) : ""}
                className={input}
              />
            </label>
            <label>
              <span className={fieldLabel}>关注产品</span>
              <input
                name="interestedProducts"
                maxLength={120}
                defaultValue={editingLog?.interestedProducts ?? ""}
                className={input}
              />
            </label>
            <label>
              <span className={fieldLabel}>记录分类</span>
              <input name="category" maxLength={40} defaultValue={editingLog?.category ?? ""} className={input} />
            </label>
            <label className="flex items-end gap-2 pb-2.5">
              <input
                name="isOpportunity"
                type="checkbox"
                defaultChecked={editingLog?.isOpportunity ?? false}
                className="h-4 w-4 rounded border-zinc-300"
              />
              <span className="text-[12px] text-zinc-600">标记为商机</span>
            </label>
            <label className="sm:col-span-2">
              <span className={fieldLabel}>联系情况</span>
              <textarea
                name="content"
                maxLength={4000}
                defaultValue={editingLog?.content ?? ""}
                className={`${input} min-h-[120px]`}
              />
            </label>
          </div>
          <p className="text-[11px] leading-relaxed text-zinc-400">
            「待跟进」必须填写下次跟进日期，系统会按它生成提醒。
          </p>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTargetLog)}
        title="删除联系记录"
        description={`将删除「${deleteTargetLog?.subject ?? ""}」，操作不可撤销。`}
        confirmLabel="确认删除"
        danger
        pending={pending}
        onConfirm={confirmDeleteLog}
        onCancel={() => {
          if (!pending) {
            setDeleteTargetLog(null);
          }
        }}
      />

      <ConfirmDialog
        open={releaseOpen}
        title="置入公共池"
        description={`「${account.name}」将失去负责人并进入公共池，其他人可以领用。`}
        confirmLabel="确认置公"
        danger
        pending={pending}
        confirmDisabled={!releaseReason}
        onConfirm={handleRelease}
        onCancel={() => {
          if (!pending) {
            setReleaseOpen(false);
          }
        }}
      >
        <label className="mb-4 block">
          <span className={fieldLabel}>置公原因 *</span>
          <Select
            className="w-full"
            value={releaseReason}
            onValueChange={setReleaseReason}
            options={releaseReasons.map((item) => ({ value: item.code, label: item.label }))}
          />
        </label>
      </ConfirmDialog>

      <Modal
        open={mergeOpen && canMerge}
        title={myLevel === "L1" ? "合并客户" : "提交合并申请"}
        description={
          myLevel === "L1"
            ? "L1 直接执行：确认后立即合并，不可撤销"
            : myLevel === "L2"
              ? "提交后由 L1 审批，审批通过前不会改动任何档案"
              : "提交后由上级（L2 / L1）审批，审批通过前不会改动任何档案"
        }
        pending={pending}
        onClose={() => {
          if (!pending) {
            setMergeOpen(false);
          }
        }}
        footer={
          <>
            {mergeError ? (
              <p className="mr-auto max-w-[60%] text-[12px] leading-relaxed text-rose-600">{mergeError}</p>
            ) : null}
            <button
              type="button"
              className={btnGhost}
              onClick={() => setMergeOpen(false)}
              disabled={pending}
            >
              取消
            </button>
            <button
              type="button"
              className={btnBlue}
              onClick={handleMerge}
              disabled={pending || !mergeComparison || !mergeCandidateId || !mergeReason.trim()}
            >
              {pending ? "处理中…" : myLevel === "L1" ? "确认合并" : "提交合并申请"}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <label className="block">
            <span className={fieldLabel}>对比客户 *</span>
            <SearchableSelect
              className="w-full"
              ariaLabel="对比客户"
              placeholder="请选择另一个客户"
              searchPlaceholder="搜索客户名称或编号"
              emptyOptionLabel="请选择另一个客户"
              emptyText="没有匹配的客户"
              emptyOptionsText="暂无可合并的客户"
              value={mergeCandidateId}
              onValueChange={(value) => {
                void handleMergeCandidateChange(value);
              }}
              onSearchChange={handleMergeSearch}
              loading={mergeSearching}
              filterLocally={mergeSearchResults === null}
              options={mergeCandidatesForSelect.map((candidate) => ({
                value: candidate.id,
                label: `${candidate.name}（${candidate.code}）`,
                keywords: [candidate.code],
              }))}
            />
            <span className={meta}>
              选中后会读取双方档案做字段对比；此时尚未写入任何数据。
            </span>
          </label>

          {mergeLoading ? (
            <p className="rounded-2xl bg-apple-canvas px-3.5 py-3 text-[12px] text-zinc-500">
              正在读取双方档案…
            </p>
          ) : null}

          {mergeMain && mergeMerged ? (
            <>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-center">
                <div className="rounded-2xl border border-apple-blue/30 bg-apple-blue/[0.04] p-3">
                  <span className="rounded-full bg-apple-blue px-2 py-0.5 text-[10px] font-semibold text-white">
                    主档案 · 最终保留
                  </span>
                  <p className="mt-2 truncate text-[13px] font-semibold text-zinc-900" title={mergeMain.name}>
                    {mergeMain.name}
                  </p>
                  <p className="text-[11px] tabular-nums text-zinc-500">{mergeMain.code}</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-zinc-500">
                    保留编号、归属与核心 ID；字段按下方逐行选择写入。
                  </p>
                </div>
                <div className="flex items-center justify-center">
                  <button
                    type="button"
                    onClick={toggleMergeSwap}
                    disabled={pending}
                    className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-apple-canvas px-3 text-[11px] font-medium text-zinc-800 transition-colors hover:bg-apple-hover-tint disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ArrowLeftRight className="h-3.5 w-3.5" />
                    互换主从
                  </button>
                </div>
                <div className="rounded-2xl border border-black/[0.08] bg-zinc-50 p-3">
                  <span className="rounded-full bg-zinc-200 px-2 py-0.5 text-[10px] font-semibold text-zinc-700">
                    被合并档案 · 合并后归档
                  </span>
                  <p className="mt-2 truncate text-[13px] font-semibold text-zinc-900" title={mergeMerged.name}>
                    {mergeMerged.name}
                  </p>
                  <p className="text-[11px] tabular-nums text-zinc-500">{mergeMerged.code}</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-zinc-500">
                    联系人、记录与社媒链接迁移到主档案；源档案保留编码与合并记录。
                  </p>
                </div>
              </div>

              {mergeSwapped ? (
                <p className="rounded-xl bg-amber-50 px-3 py-2 text-[11.5px] leading-relaxed text-amber-700 ring-1 ring-inset ring-amber-200">
                  已互换：当前档案（{account.code}）将作为「被合并档案」归档，{mergeMain.code} 保留。
                </p>
              ) : null}

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-500">
                <span className="text-[11px] text-zinc-500">可合并字段 {mergeVisibleRows.length} 个</span>
                <span className={mergeConflictCount > 0 ? "text-amber-600" : undefined}>
                  冲突 {mergeConflictCount} 个（默认保留主档案）
                </span>
                <span className="text-emerald-600">
                  可补充 {mergeAutoFilledCount} 个（默认补充，可切换）
                </span>
              </div>

              <div className="max-h-[38vh] space-y-2 overflow-y-auto pr-1">
                {mergeVisibleRows.length === 0 ? (
                  <EmptyState>两边都没有可合并的字段，确认主从身份后可直接提交。</EmptyState>
                ) : (
                  mergeVisibleRows.map((row) => {
                    const choice = mergeChoices[row.key] ?? "target";
                    // 主档案为空、被合并档案有值：显式标出「可补充」，由操作人决定是否采用
                    const supplement = !row.mainValue.trim() && row.mergedValue.trim().length > 0;
                    return (
                      <div
                        key={row.key}
                        className={`rounded-xl border p-2.5 ${
                          row.conflict ? "border-amber-200 bg-amber-50/40" : "border-black/[0.06] bg-white"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12px] font-semibold text-zinc-800">
                            {row.label}
                            {row.concat ? (
                              <span className="ml-1.5 text-[10px] font-normal text-zinc-400">长文本</span>
                            ) : null}
                            {row.kind === "contact" ? (
                              <span className="ml-1.5 text-[10px] font-normal text-zinc-400">电话 + 邮箱</span>
                            ) : null}
                          </span>
                          {row.conflict ? (
                            <span className="shrink-0 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-700">
                              双方不一致
                            </span>
                          ) : supplement ? (
                            <span className="shrink-0 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] text-emerald-700">
                              可补充
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-1.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                          <button
                            type="button"
                            onClick={() => chooseMergeValue(row.key, "target")}
                            className={mergeCellClass(choice === "target")}
                            title={mergeValueLabel(row.key, row.mainValue)}
                          >
                            <span className="block text-[10px] text-zinc-400">主档案</span>
                            <span className="mt-0.5 line-clamp-3 whitespace-pre-wrap break-words text-[11.5px] text-zinc-800">
                              {mergeValueLabel(row.key, row.mainValue) || "—"}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => chooseMergeValue(row.key, "source")}
                            disabled={!row.mergedValue.trim()}
                            className={mergeCellClass(choice === "source")}
                            title={mergeValueLabel(row.key, row.mergedValue)}
                          >
                            <span className="block text-[10px] text-zinc-400">被合并档案</span>
                            <span className="mt-0.5 line-clamp-3 whitespace-pre-wrap break-words text-[11.5px] text-zinc-800">
                              {mergeValueLabel(row.key, row.mergedValue) || "—"}
                            </span>
                          </button>
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <MergeChoiceChip
                            active={choice === "target"}
                            onClick={() => chooseMergeValue(row.key, "target")}
                          >
                            保留主档案
                          </MergeChoiceChip>
                          <MergeChoiceChip
                            active={choice === "source"}
                            disabled={!row.mergedValue.trim()}
                            onClick={() => chooseMergeValue(row.key, "source")}
                          >
                            {supplement ? "补充到主档案" : "采用被合并"}
                          </MergeChoiceChip>
                          {row.kind === "contact" ? (
                            <MergeChoiceChip
                              active={choice === "keep_both"}
                              disabled={!row.mergedValue.trim()}
                              onClick={() => chooseMergeValue(row.key, "keep_both")}
                            >
                              两者都保留
                            </MergeChoiceChip>
                          ) : null}
                          {row.concat ? (
                            <MergeChoiceChip
                              active={choice === "concat"}
                              disabled={!row.mainValue.trim() || !row.mergedValue.trim()}
                              onClick={() => chooseMergeValue(row.key, "concat")}
                            >
                              合并拼接
                            </MergeChoiceChip>
                          ) : null}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <label className="block">
                <span className={fieldLabel}>合并原因 *</span>
                <input
                  className={input}
                  value={mergeReason}
                  onChange={(event) => setMergeReason(event.target.value)}
                  maxLength={200}
                  placeholder="如：同一集团重复建档（必填，写入合并记录与主档案修改历史）"
                />
              </label>
            </>
          ) : null}
        </div>
      </Modal>

      <ConfirmDialog
        open={pendingDelete !== null}
        title="删除联系人"
        description={pendingDelete ? `确认删除「${pendingDelete.name}」？该操作不可撤销。` : undefined}
        confirmLabel="删除"
        danger
        pending={pending}
        onConfirm={() => {
          const target = pendingDelete;
          setPendingDelete(null);
          if (target) {
            handleDeleteContact(target);
          }
        }}
        onCancel={() => {
          if (!pending) {
            setPendingDelete(null);
          }
        }}
      />

      {/* 编辑档案强提醒：确认后带 confirmWarnings 重新提交 */}
      <ConfirmDialog
        open={editWarning !== null}
        title="发现疑似重复"
        description="以下为提醒信号，确认后仍会保存；如确为同一客户，请取消并改用客户合并。"
        confirmLabel="确认继续"
        pending={pending}
        onCancel={() => setEditWarning(null)}
        onConfirm={() => {
          const pendingEdit = editWarning;
          setEditWarning(null);
          if (pendingEdit) {
            submitEdit(pendingEdit.fields, pendingEdit.socialLinks, true);
          }
        }}
      >
        {editWarning ? (
          <ul className="mt-2 space-y-1 text-[12px] leading-relaxed text-zinc-600">
            {editWarning.warnings.map((item, index) => (
              <li key={`${item.reason}-${index}`}>{item.message}</li>
            ))}
          </ul>
        ) : null}
      </ConfirmDialog>

      {/* 联系人强提醒：确认后带 confirmWarnings 重新提交 */}
      <ConfirmDialog
        open={contactWarning !== null}
        title="发现疑似重复"
        description="以下为提醒信号，确认后仍会保存联系人；如确为同一客户，请取消并改用客户合并。"
        confirmLabel="确认继续"
        pending={pending}
        onCancel={() => setContactWarning(null)}
        onConfirm={() => {
          const pendingContact = contactWarning;
          setContactWarning(null);
          if (pendingContact) {
            submitContact(pendingContact.payload, pendingContact.contactId, true);
          }
        }}
      >
        {contactWarning ? (
          <ul className="mt-2 space-y-1 text-[12px] leading-relaxed text-zinc-600">
            {contactWarning.warnings.map((item, index) => (
              <li key={`${item.reason}-${index}`}>{item.message}</li>
            ))}
          </ul>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
