"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type FormEvent } from "react";

import { ChevronDown, Copy, History, Mail, Search, Share2, SlidersHorizontal, X } from "lucide-react";

import { ColumnSettingsModal, type ColumnSettingItem } from "../../accounts/ColumnSettingsModal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { useColumnResize } from "@/components/ui/use-column-resize";

import { AccountProductsTab, type CustomerProductRow, type ProductOption } from "./AccountProductsTab";
import { AccountBankTab } from "./AccountBankTab";
import { AccountComplaintsTab } from "./AccountComplaintsTab";
import { AccountInsuranceTab } from "./AccountInsuranceTab";
import type { BankAccountRow, ComplaintRow, CreditInsuranceRow } from "./credit-types";

import {
  actions,
  badge,
  btnBlue,
  btnGhost,
  card,
  cardDesc,
  cardHead,
  cardTitle,
  divider,
  emptyState,
  fieldLabel,
  formGrid,
  gradeBadge,
  headerRow,
  input,
  inputInline,
  meta,
  pageSubtitle,
  pageTitle,
  pageWrap,
  segmented,
  segmentedActive,
  segmentedIdle,
  subNavActive,
  subNavIdle,
  subNavScroll,
  subNavTrack,
} from "@/components/knowledge/tokens";
import {
  DEFAULT_RELEASE_REASON_CODE,
  DEFAULT_RELEASE_REASONS,
  type CrmDictionaryFieldOptions,
} from "@/lib/crm/dictionary";
import type { MailAccountOption, MailComposeLibrary, MailComposePrefill, MailCrmOption } from "@/lib/mail/types";

import { MailComposeDrawer } from "../../mail/MailComposeDrawer";

import {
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
} from "../../accounts/actions";
import { deleteAccountDocument } from "./documents-actions";
import { shareAccountRead, unshareAccountRead } from "./share-actions";

export interface AccountDetail {
  id: string;
  code: string;
  name: string;
  companyName: string;
  region: string;
  country: string;
  address: string;
  email: string;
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

const TABS: { key: string; label: string; stage?: string }[] = [
  { key: "profile", label: "档案" },
  { key: "interactions", label: "联系记录" },
  { key: "products", label: "商品信息" },
  { key: "documents", label: "相关文档" },
  { key: "quotes", label: "报价历史" },
  { key: "deals", label: "成交历史" },
  { key: "samples", label: "寄样历史" },
  { key: "shipments", label: "出运历史" },
  { key: "complaints", label: "投诉历史" },
  { key: "banks", label: "银行信息" },
  { key: "insurance", label: "中信保" },
  { key: "history", label: "修改历史" },
  { key: "chat", label: "聊天记录", stage: "W3" },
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

const ACTION_LABEL: Record<string, string> = {
  "crm.account.created": "建档",
  "crm.account.updated": "修改档案",
  "crm.account.imported": "导入建档",
  "crm.contact.created": "新增联系人",
  "crm.contact.deleted": "删除联系人",
  "crm.interaction.created": "新增联系记录",
  "crm.interaction.deleted": "删除联系记录",
  "crm.account.document_uploaded": "上传文档",
  "crm.account.document_deleted": "删除文档",
};

const EDIT_FIELDS: { name: keyof AccountDetail; label: string; wide?: boolean }[] = [
  { name: "name", label: "客户名称 *" },
  { name: "companyName", label: "公司名称" },
  { name: "region", label: "区域" },
  { name: "country", label: "国家 / 地区" },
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
  { name: "website", label: "公司网址" },
  { name: "fax", label: "传真" },
  { name: "postalCode", label: "邮政编码" },
  { name: "marketContact", label: "市场联系人" },
  { name: "address", label: "地址", wide: true },
  { name: "analysis", label: "分析与备注", wide: true },
];

/** 表单字段 → 数据库列名，与 actions.ts 的白名单保持一致 */
const COLUMN_OF: Record<string, string> = {
  name: "name",
  companyName: "company_name",
  region: "region",
  country: "country",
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
  website: "website",
  fax: "fax",
  postalCode: "postal_code",
  marketContact: "market_contact",
  address: "address",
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
const BENTO_CARD =
  "rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5";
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
  interactions,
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
  customerProducts,
  productOptions,
  canWriteProduct,
  dictOptions,
  canWrite,
  canMerge,
  canShare,
  canClaim,
  isL1,
  hasPendingClaim,
  mergeCandidates,
  shareMembers,
  shares,
  mailAccounts,
  mailCrmOptions,
  mailLibrary,
}: {
  /** 当前页签（由 URL ?tab= 决定，切换页签时服务端只取该页签的数据） */
  tab: string;
  account: AccountDetail;
  contacts: ContactRow[];
  history: HistoryEntry[];
  interactions: InteractionRow[];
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
  customerProducts: CustomerProductRow[];
  productOptions: ProductOption[];
  canWriteProduct: boolean;
  dictOptions: CrmDictionaryFieldOptions;
  canWrite: boolean;
  canMerge: boolean;
  canShare: boolean;
  canClaim: boolean;
  isL1: boolean;
  hasPendingClaim: boolean;
  mergeCandidates: MergeCandidate[];
  shareMembers: ShareMember[];
  shares: AccountReadShare[];
  /** 可用于发信的邮箱（写邮件抽屉的数据源） */
  mailAccounts: MailAccountOption[];
  /** 归档客户下拉（写邮件「关联客户」） */
  mailCrmOptions: MailCrmOption[];
  /** 模板 / 常用语 / 签名：写邮件抽屉的插入素材 */
  mailLibrary: MailComposeLibrary;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const [contactEditing, setContactEditing] = useState<ContactRow | null>(null);
  const [logFormOpen, setLogFormOpen] = useState(false);
  const [composeOpen, setComposeOpen] = useState(false);
  const [replyPrefill, setReplyPrefill] = useState<MailComposePrefill | null>(null);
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
  const [selectedLogIds, setSelectedLogIds] = useState<string[]>([]);
  const [detailLog, setDetailLog] = useState<InteractionRow | null>(null);
  const [replyDraft, setReplyDraft] = useState("");
  const [logMenu, setLogMenu] = useState<"move" | "more" | null>(null);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [logSettings, setLogSettings] =
    useState<ColumnSettingItem<ContactLogColumnKey>[]>(defaultContactLogSettings);
  const [logColumnsReady, setLogColumnsReady] = useState(false);
  const [logColumnsOpen, setLogColumnsOpen] = useState(false);
  const [pendingInteraction, setPendingInteraction] = useState<InteractionRow | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ContactRow | null>(null);
  const [pendingDocument, setPendingDocument] = useState<DocumentRow | null>(null);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareGrantee, setShareGrantee] = useState("");
  const [shareValidUntil, setShareValidUntil] = useState("");
  const [shareReason, setShareReason] = useState("");
  const [shareError, setShareError] = useState("");
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [releaseReason, setReleaseReason] = useState("");
  const [mergeTarget, setMergeTarget] = useState("");
  const [mergeReason, setMergeReason] = useState("");
  const [notice, setNotice] = useState<{ kind: "info" | "error"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  /** 编辑抽屉打开时锁定页面滚动，并支持 Esc 收起 */
  useEffect(() => {
    if (!editing) {
      return;
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !pending) {
        setEditing(false);
      }
    }
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [editing, pending]);

  const activeTab = TABS.find((item) => item.key === tab) ?? TABS[0];

  /** 切换页签走路由：服务端只查当前页签的数据，避免一次拉完所有历史 */
  function switchTab(key: string) {
    setEditing(false);
    setNotice(null);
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

  // 收件人下拉：主联系人在前，其余联系人邮箱可作为替代收件人（同邮箱只保留一条）
  const recipientEmails = new Set<string>();
  const mailRecipientOptions = contacts
    .filter((item) => {
      const email = item.email.trim();
      if (!email || recipientEmails.has(email)) {
        return false;
      }
      recipientEmails.add(email);
      return true;
    })
    .map((item) => ({
      email: item.email.trim(),
      label: `${item.name || "未命名联系人"}${item.isPrimary ? "（主联系人）" : ""} · ${item.email.trim()}`,
    }));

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

  // 筛选完全在本地完成，避免为筛选再新增后端接口
  const filteredLogs = interactions.filter((item) => {
    if (logDirection && item.direction !== logDirection) {
      return false;
    }
    if (logKind === "mail" && item.channel !== "mail") {
      return false;
    }
    if (logKind === "other" && item.channel === "mail") {
      return false;
    }
    if (logPurpose && item.purpose !== logPurpose) {
      return false;
    }
    if (logStatus && item.status !== logStatus) {
      return false;
    }
    if (logOpportunity === "yes" && !item.isOpportunity) {
      return false;
    }
    if (logOpportunity === "no" && item.isOpportunity) {
      return false;
    }
    if (logQuery) {
      const haystack = [
        item.subject,
        item.content,
        item.contactName,
        item.purpose,
        item.interestedProducts,
        item.category,
        item.ownerName,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(logQuery.toLowerCase())) {
        return false;
      }
    }
    return true;
  });

  const logPurposeOptions = Array.from(
    new Set([...PURPOSE_OPTIONS, ...interactions.map((item) => item.purpose).filter(Boolean)]),
  );

  const shownLogColumns = logSettings
    .filter((item) => item.visible)
    .map((item) => ({
      ...(CONTACT_LOG_COLUMN_BY_KEY.get(item.key) ?? CONTACT_LOG_COLUMNS[1]),
      width: item.width,
    }));
  const logGridTemplate = `28px ${shownLogColumns
    .map((column) => `${column.width}px`)
    .join(" ")} minmax(84px, 1fr)`;
  const logGridMinWidth = shownLogColumns.reduce((sum, column) => sum + column.width, 0) + 140;

  const allLogsSelected =
    filteredLogs.length > 0 && filteredLogs.every((item) => selectedLogIds.includes(item.id));

  const detailContact = detailLog
    ? contacts.find((contact) => contact.id === detailLog.contactId) ?? null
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

    startTransition(async () => {
      const result = await updateAccount({ accountId: account.id, fields });
      setNotice({ kind: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        setEditing(false);
      }
    });
  }

  function handleSaveContact(formData: FormData) {
    const payload = {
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
    const editing = contactEditing;
    startTransition(async () => {
      const result = editing
        ? await updateContact({ accountId: account.id, contactId: editing.id, ...payload })
        : await createContact({ accountId: account.id, ...payload });
      setNotice({ kind: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        setContactOpen(false);
        setContactEditing(null);
        router.refresh();
      }
    });
  }

  function handleDeleteContact(contact: ContactRow) {
    startTransition(async () => {
      const result = await deleteContact({ accountId: account.id, contactId: contact.id });
      setNotice({ kind: result.ok ? "info" : "error", text: result.message });
    });
  }

  /** 打开快速录入弹窗：默认带出主联系人、当前时间 */
  function openLogForm() {
    setFormContactId(defaultInteractionContactId);
    setFormChannel("note");
    setFormDirection("out");
    setFormPurpose("");
    setFormStatus("followed");
    setLogFormOpen(true);
    setNotice(null);
  }

  function handleAddInteraction(formData: FormData) {
    startTransition(async () => {
      const result = await createInteraction({
        accountId: account.id,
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
      });
      setNotice({ kind: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        setLogFormOpen(false);
        setDetailLog(null);
        setReplyDraft("");
        router.refresh();
      }
    });
  }

  /** 真实写信：把回复内容带进邮件抽屉，由用户确认后发出；没有任何可用邮箱时给出提示 */
  function openComposeFromReply(item: InteractionRow) {
    const content = replyDraft.trim();
    if (!content) {
      setNotice({ kind: "error", text: "请先填写回复内容" });
      return;
    }
    if (mailAccounts.length === 0) {
      setNotice({
        kind: "error",
        text: "暂无可用的发件邮箱，请先在「邮件设置」里绑定并启用邮箱；也可以改用「仅记录」。",
      });
      return;
    }
    const contactEmail = contacts.find((contact) => contact.id === item.contactId)?.email || "";
    setReplyPrefill({
      to: contactEmail || primaryContactEmail,
      subject: item.subject.startsWith("Re:") ? item.subject : `Re: ${item.subject}`,
      body: content,
      crmAccountId: account.id,
    });
    setComposeOpen(true);
  }

  /** 仅记录：不真正发信，把回复内容存成一条「出 / 邮件」联系记录 */
  function handleQuickReply(item: InteractionRow) {
    const content = replyDraft.trim();
    if (!content) {
      setNotice({ kind: "error", text: "请先填写回复内容" });
      return;
    }
    startTransition(async () => {
      const result = await createInteraction({
        accountId: account.id,
        contactId: item.contactId,
        purpose: item.purpose,
        direction: "out",
        channel: "mail",
        occurredAt: localDateTimeValue(),
        nextFollowAt: "",
        subject: item.subject.startsWith("Re:") ? item.subject : `Re: ${item.subject}`,
        content,
        status: "followed",
        isOpportunity: false,
        interestedProducts: item.interestedProducts,
        category: item.category,
      });
      setNotice({ kind: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        setDetailLog(null);
        setReplyDraft("");
        router.refresh();
      }
    });
  }

  function toggleLogSelection(id: string) {
    setSelectedLogIds((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  }

  function handleBatchDelete() {
    const ids = [...selectedLogIds];
    startTransition(async () => {
      let failed = 0;
      // 删除接口是单条契约，这里按顺序逐条调用，避免并发与服务端事务冲突
      for (const interactionId of ids) {
        const result = await deleteInteraction({ accountId: account.id, interactionId });
        if (!result.ok) {
          failed += 1;
        }
      }
      setSelectedLogIds([]);
      setBatchDeleteOpen(false);
      setNotice({
        kind: failed ? "error" : "info",
        text: failed ? `部分记录删除失败（${failed}/${ids.length}）` : `已删除 ${ids.length} 条联系记录`,
      });
      router.refresh();
    });
  }

  async function copyText(value: string) {
    if (!value) {
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      setNotice({ kind: "info", text: `已复制：${value}` });
    } catch {
      setNotice({ kind: "error", text: "浏览器拒绝了复制操作，请手动选择复制" });
    }
  }

  function toggleAllLogs() {
    if (allLogsSelected) {
      const visibleIds = new Set(filteredLogs.map((item) => item.id));
      setSelectedLogIds((current) => current.filter((id) => !visibleIds.has(id)));
      return;
    }
    setSelectedLogIds((current) =>
      Array.from(new Set([...current, ...filteredLogs.map((item) => item.id)])),
    );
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
            onClick={() => {
              setDetailLog(item);
              setReplyDraft("");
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

  function handleDeleteInteraction(item: InteractionRow) {
    startTransition(async () => {
      const result = await deleteInteraction({ accountId: account.id, interactionId: item.id });
      setNotice({ kind: result.ok ? "info" : "error", text: result.message });
    });
  }

  function handleUploadDocument(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = new FormData(form).get("document");
    if (!(file instanceof File) || file.size === 0) {
      setNotice({ kind: "error", text: "请选择要上传的文件" });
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
        setNotice({
          kind: ok ? "info" : "error",
          text: ok ? payload.message ?? "附件已上传" : payload.error ?? "上传失败",
        });
        if (ok) {
          form.reset();
          router.refresh();
        }
      } catch {
        setNotice({ kind: "error", text: "上传失败，请稍后重试" });
      }
    });
  }

  function handleDeleteDocument(document: DocumentRow) {
    startTransition(async () => {
      const result = await deleteAccountDocument({
        accountId: account.id,
        documentId: document.id,
      });
      setNotice({ kind: result.ok ? "info" : "error", text: result.message });
    });
  }

  function handleMerge() {
    startTransition(async () => {
      const result = await mergeAccount({
        sourceId: account.id,
        targetId: mergeTarget,
        reason: mergeReason,
      });
      setNotice({ kind: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        setMergeOpen(false);
        router.push(`/crm/archives/${mergeTarget}`);
        router.refresh();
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
      setNotice({ kind: result.ok ? "info" : "error", text: result.message });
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
      setNotice({ kind: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        router.refresh();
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
            {[account.code, dictLabel("country", account.country) || dictLabel("region", account.region)]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <div className={actions}>
          {account.grade ? <span className={gradeBadge(account.grade)}>{account.grade} 级</span> : null}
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
                setNotice(null);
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
                setNotice(null);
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
              onClick={() => {
                setMergeTarget("");
                setMergeReason("");
                setMergeOpen(true);
                setNotice(null);
              }}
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
                setNotice(null);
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

      <div className={subNavScroll}>
        <div className={subNavTrack} role="tablist">
          {TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={item.key === tab}
              className={item.key === tab ? subNavActive : subNavIdle}
              onClick={() => switchTab(item.key)}
            >
              {item.label}
              {item.stage ? <span className="ml-1 text-[10px] text-zinc-400">{item.stage}</span> : null}
            </button>
          ))}
        </div>
      </div>

      {notice ? (
        <p
          className={`mt-4 rounded-2xl px-4 py-3 text-[13px] ${
            notice.kind === "error" ? "bg-rose-50 text-rose-600" : "bg-emerald-50 text-emerald-600"
          }`}
        >
          {notice.text}
        </p>
      ) : null}

      {tab === "profile" ? (
        <div className="mt-4">
          {editing ? (
            <div className="fixed inset-0 z-[80]" role="dialog" aria-modal="true" aria-label="编辑档案">
              <button
                type="button"
                aria-label="关闭"
                className="absolute inset-0 animate-[fade-in_0.18s_ease] bg-zinc-900/25 backdrop-blur-[2px]"
                onClick={() => {
                  if (!pending) {
                    setEditing(false);
                  }
                }}
              />
              <aside className="absolute inset-y-0 right-0 flex w-full max-w-xl animate-sheet-in flex-col bg-white shadow-[-24px_0_60px_-24px_rgba(0,0,0,0.35)] sm:rounded-l-2xl">
                <div className="flex items-start justify-between gap-3 border-b border-black/[0.05] px-5 py-4">
                  <div className="min-w-0">
                    <h2 className="text-[15px] font-semibold tracking-tight text-zinc-900">
                      编辑档案
                      <span className="ml-1.5 text-[12px] font-normal text-zinc-400">{account.code}</span>
                    </h2>
                    <p className="mt-0.5 text-[11px] text-zinc-500">
                      保存后只记录有变化的字段，修改历史里能看到前后值。
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="关闭"
                    onClick={() => {
                      if (!pending) {
                        setEditing(false);
                      }
                    }}
                    className="-mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-apple-canvas hover:text-zinc-700"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <form
                  className="flex min-h-0 flex-1 flex-col"
                  onSubmit={(event) => {
                    event.preventDefault();
                    handleSave(new FormData(event.currentTarget));
                  }}
                >
                  <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
                    <div className={formGrid}>
                {EDIT_FIELDS.map((field) => {
                  const dictFieldOptions =
                    field.name === "customerType" ||
                    field.name === "source" ||
                    field.name === "region" ||
                    field.name === "country"
                      ? dictOptions[field.name]
                      : [];
                  const currentValue = account[field.name];
                  const legacyOptions =
                    dictFieldOptions.length > 0 &&
                    currentValue &&
                    !dictFieldOptions.some((item) => item.code === currentValue)
                      ? [{ value: currentValue, label: `${currentValue}（历史值）` }]
                      : [];

                  return (
                    <label key={field.name} className={field.wide ? "sm:col-span-2" : undefined}>
                      <span className={fieldLabel}>{field.label}</span>
                      {field.name === "grade" ? (
                        <Select
                          name="grade"
                          required
                          defaultValue={account.grade || ""}
                          className="w-full"
                          options={[
                            { value: "", label: "请选择" },
                            { value: "A", label: "A 级" },
                            { value: "B", label: "B 级" },
                            { value: "C", label: "C 级" },
                            { value: "D", label: "D 级" },
                          ]}
                        />
                      ) : dictFieldOptions.length > 0 ? (
                        <Select
                          name={String(field.name)}
                          required={field.name === "customerType"}
                          defaultValue={currentValue}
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
                          name={String(field.name)}
                          type={field.name === "email" ? "email" : undefined}
                          defaultValue={currentValue}
                          maxLength={field.name === "name" ? 120 : 200}
                          required={
                            field.name === "name" ||
                            field.name === "email" ||
                            field.name === "customerType"
                          }
                          className={input}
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
                    className="w-full"
                    options={Object.entries(DEAL_STATUS_LABEL).map(([value, label]) => ({
                      value,
                      label,
                    }))}
                  />
                </label>
                    </div>
                  </div>
                  <div className="flex items-center justify-end gap-2.5 border-t border-black/[0.05] px-5 py-3.5">
                    <button type="button" className={btnGhost} onClick={() => setEditing(false)} disabled={pending}>
                      取消
                    </button>
                    <button type="submit" className={btnBlue} disabled={pending}>
                      {pending ? "保存中…" : "保存"}
                    </button>
                  </div>
                </form>
              </aside>
            </div>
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
                            setContactOpen(true);
                          }}
                        >
                          新增联系人
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {contacts.length === 0 ? (
                    <p className={emptyState}>还没有联系人{canWrite ? "，点击「新增联系人」补录。" : "。"}</p>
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
                                  setContactOpen(true);
                                }}
                                disabled={pending}
                              >
                                编辑
                              </button>
                              {contacts.length > 1 && !contact.isPrimary ? (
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
                <section className={BENTO_CARD}>
                  <div className={cardHead}>
                    <h2 className={cardTitle}>基本资料</h2>
                    <span className={meta}>更新 {formatDateTime(account.updatedAt)}</span>
                  </div>
                  <div className={BENTO_FIELDS}>
                    <Field label="区域" value={dictLabel("region", account.region)} />
                    <Field label="国家 / 地区" value={dictLabel("country", account.country)} />
                    <Field label="销售区域" value={account.salesRegion} />
                    <Field label="客户来源" value={dictLabel("source", account.source)} />
                    <Field label="客户类型" value={dictLabel("customerType", account.customerType)} />
                    <Field label="企业类型" value={account.enterpriseType} />
                    <Field label="品牌" value={account.brand} />
                    <Field label="销售渠道" value={account.salesChannel} />
                    <Field label="电子邮箱" value={account.email} />
                    <Field label="公司网址" value={account.website} />
                    <Field label="传真" value={account.fax} />
                    <Field label="邮政编码" value={account.postalCode} />
                    <div className="col-span-2 md:col-span-3 xl:col-span-4">
                      <Field label="地址" value={account.address} multiline />
                    </div>
                  </div>
                </section>

                <section className={BENTO_CARD}>
                  <div className={cardHead}>
                    <h2 className={cardTitle}>业务画像</h2>
                  </div>
                  <div className={BENTO_FIELDS}>
                    <Field label="主营产品" value={account.mainProducts} multiline />
                    <Field label="关注产品" value={account.interestedProducts} multiline />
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
              }
            }}
            pending={pending}
            footer={
              <>
                <button
                  type="button"
                  className={btnGhost}
                  onClick={() => {
                    setContactOpen(false);
                    setContactEditing(null);
                  }}
                  disabled={pending}
                >
                  取消
                </button>
                <button type="submit" form="contact-create-form" className={btnBlue} disabled={pending}>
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
                <span className={fieldLabel}>手机</span>
                <input
                  name="mobile"
                  maxLength={40}
                  defaultValue={contactEditing?.mobile ?? ""}
                  className={input}
                />
              </label>
              <label>
                <span className={fieldLabel}>邮箱</span>
                <input
                  name="contactEmail"
                  type="email"
                  maxLength={120}
                  defaultValue={contactEditing?.email ?? ""}
                  className={input}
                />
              </label>
              <label>
                <span className={fieldLabel}>电话</span>
                <input
                  name="phone"
                  maxLength={40}
                  defaultValue={contactEditing?.phone ?? ""}
                  className={input}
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
                <span className={fieldLabel}>WhatsApp</span>
                <input
                  name="whatsapp"
                  maxLength={60}
                  defaultValue={contactEditing?.whatsapp ?? ""}
                  className={input}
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
                      dictLabel("country", account.country) || dictLabel("region", account.region),
                  },
                  { label: "来源", value: dictLabel("source", account.source) },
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
                      <span className={gradeBadge(account.grade)}>{account.grade} 级</span>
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
                        <button
                          type="button"
                          onClick={() => void copyText(contact.email)}
                          title="复制邮箱"
                          className="group mt-1 flex w-full items-center gap-1 text-left text-[11.5px] text-zinc-600 transition-colors hover:text-apple-blue"
                        >
                          <span className="min-w-0 truncate">{contact.email}</span>
                          <Copy className="h-3 w-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-100" />
                        </button>
                      ) : null}
                      {contact.mobile || contact.phone ? (
                        <button
                          type="button"
                          onClick={() => void copyText(contact.mobile || contact.phone)}
                          title="复制电话"
                          className="group mt-0.5 flex w-full items-center gap-1 text-left text-[11.5px] text-zinc-600 transition-colors hover:text-apple-blue"
                        >
                          <span className="min-w-0 truncate tabular-nums">
                            {contact.mobile || contact.phone}
                          </span>
                          <Copy className="h-3 w-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-100" />
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </aside>

          {/* 右侧：筛选 + 动作 + 高密度表格 */}
          <section className="min-w-0 overflow-hidden rounded-2xl border border-hairline bg-white shadow-card">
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
                    className={`${inputInline} w-[212px] pl-8`}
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
                  onClick={() => setComposeOpen(true)}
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
              <div className="relative">
                <button
                  type="button"
                  className={btnGhost}
                  onClick={() => setLogMenu(logMenu === "move" ? null : "move")}
                  disabled={selectedLogIds.length === 0}
                >
                  移动到…
                  <ChevronDown className="h-3.5 w-3.5" />
                </button>
                {logMenu === "move" ? (
                  <div className="absolute left-0 top-full z-20 mt-1 w-56 animate-[menu-in_0.14s_ease] rounded-xl border border-black/[0.06] bg-white p-1 shadow-xl">
                    <p className="px-2.5 py-2 text-[11px] leading-relaxed text-zinc-400">
                      当前后端未提供联系记录分组移动接口，选中记录后可使用「更多 → 批量删除」，或逐条在详情抽屉中维护。
                    </p>
                  </div>
                ) : null}
              </div>
              <div className="relative">
                <button
                  type="button"
                  className={btnGhost}
                  onClick={() => setLogMenu(logMenu === "more" ? null : "more")}
                >
                  更多
                  <ChevronDown className="h-3.5 w-3.5" />
                </button>
                {logMenu === "more" ? (
                  <div className="absolute left-0 top-full z-20 mt-1 w-48 animate-[menu-in_0.14s_ease] rounded-xl border border-black/[0.06] bg-white p-1 shadow-xl">
                    <button
                      type="button"
                      disabled={selectedLogIds.length === 0 || !canWrite || pending}
                      onClick={() => {
                        setLogMenu(null);
                        setBatchDeleteOpen(true);
                      }}
                      className="w-full rounded-lg px-2.5 py-2 text-left text-[12.5px] text-rose-500 transition-colors hover:bg-rose-50 disabled:cursor-not-allowed disabled:text-zinc-300 disabled:hover:bg-transparent"
                    >
                      批量删除{selectedLogIds.length ? `（${selectedLogIds.length}）` : ""}
                    </button>
                  </div>
                ) : null}
              </div>
              <div className="ml-auto flex items-center gap-3">
                <span className={`${meta} tabular-nums`}>共 {filteredLogs.length} 条</span>
                <button type="button" className={btnGhost} onClick={() => setLogColumnsOpen(true)}>
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  列显示
                </button>
              </div>
            </div>

            {!logColumnsReady ? (
              <div className="space-y-2 border-t border-black/[0.05] px-4 py-4">
                {[0, 1, 2, 3].map((row) => (
                  <div key={row} className="h-8 animate-pulse rounded-lg bg-apple-canvas" />
                ))}
              </div>
            ) : filteredLogs.length === 0 ? (
              <p className={`${emptyState} m-4`}>
                {interactions.length === 0
                  ? "还没有联系记录。点击「写联系记录」登记第一次沟通。"
                  : "没有符合筛选条件的联系记录。"}
              </p>
            ) : (
              <div className="overflow-x-auto border-t border-black/[0.05]">
                <div style={{ minWidth: logGridMinWidth }}>
                  <div
                    className="grid select-none items-center border-b border-black/[0.06] px-4 pb-2 pt-3 text-[11px] font-medium text-zinc-400"
                    style={{ gridTemplateColumns: logGridTemplate }}
                  >
                    <input
                      type="checkbox"
                      checked={allLogsSelected}
                      onChange={toggleAllLogs}
                      aria-label="全选联系记录"
                      className="h-3.5 w-3.5 rounded border-zinc-300 accent-apple-blue"
                    />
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
                  <ul className="divide-y divide-black/[0.04]">
                    {filteredLogs.map((item) => (
                      <li
                        key={item.id}
                        className="grid items-center px-4 py-2.5 transition-colors hover:bg-apple-canvas/50"
                        style={{ gridTemplateColumns: logGridTemplate }}
                      >
                        <input
                          type="checkbox"
                          checked={selectedLogIds.includes(item.id)}
                          onChange={() => toggleLogSelection(item.id)}
                          aria-label={`选择${item.subject}`}
                          className="h-3.5 w-3.5 rounded border-zinc-300 accent-apple-blue"
                        />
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
                            onClick={() => {
                              setDetailLog(item);
                              setReplyDraft("");
                            }}
                          >
                            查看
                          </button>
                          {item.channel === "mail" && item.mailMessageId ? (
                            <Link
                              href={`/crm/mail?message=${item.mailMessageId}`}
                              className="text-[12px] text-zinc-500 transition-colors hover:text-apple-blue hover:underline"
                            >
                              邮件
                            </Link>
                          ) : null}
                          <button
                            type="button"
                            className="text-[12px] text-zinc-500 transition-colors hover:text-apple-blue hover:underline"
                            onClick={() => {
                              setDetailLog(item);
                              setReplyDraft("");
                            }}
                          >
                            回复
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
          </section>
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
            <p className={emptyState}>还没有上传文档。</p>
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
                  {canWrite ? (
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
                        <div className={emptyState}>暂无可见的报价记录。</div>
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
                        <div className={emptyState}>暂无可见的成交记录。</div>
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
                        <div className={emptyState}>暂无可见的出运记录。</div>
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
                        <div className={emptyState}>暂无可见的寄样记录。</div>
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
        />
      ) : null}

      {tab === "history" ? (
        <section className={`${card} mt-4`}>
          <div className={cardHead}>
            <h2 className={cardTitle}>修改历史</h2>
            <span className={meta}>按审计权限显示，最多 50 条</span>
          </div>
          {history.length === 0 ? (
            <p className={emptyState}>暂无可见的修改记录。</p>
          ) : (
            <ul className="divide-y divide-black/[0.04]">
              {history.map((entry, index) => {
                const changes = Array.isArray(entry.payload.changes)
                  ? (entry.payload.changes as { label?: string; from?: string; to?: string }[])
                  : [];
                return (
                  <li key={`${entry.createdAt}-${index}`} className="py-3 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-semibold text-zinc-900">
                        {ACTION_LABEL[entry.action] ?? entry.action}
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
                      onClick={() => handleUnshare(share.id)}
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

      <ConfirmDialog
        open={pendingInteraction !== null}
        title="删除联系记录"
        description={pendingInteraction ? `确认删除「${pendingInteraction.subject}」？该操作不可撤销。` : undefined}
        confirmLabel="删除"
        danger
        pending={pending}
        onConfirm={() => {
          const target = pendingInteraction;
          setPendingInteraction(null);
          if (target) {
            setDetailLog(null);
            handleDeleteInteraction(target);
          }
        }}
        onCancel={() => {
          if (!pending) {
            setPendingInteraction(null);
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
        title="写联系记录"
        description="默认带出主联系人与当前时间"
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
            handleAddInteraction(new FormData(event.currentTarget));
          }}
        >
          <div className={formGrid}>
            <label className="sm:col-span-2">
              <span className={fieldLabel}>跟进主题 *</span>
              <input
                name="subject"
                required
                maxLength={120}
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
                defaultValue={localDateTimeValue()}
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
              <input name="nextFollowAt" type="date" className={input} />
            </label>
            <label>
              <span className={fieldLabel}>关注产品</span>
              <input name="interestedProducts" maxLength={120} className={input} />
            </label>
            <label>
              <span className={fieldLabel}>记录分类</span>
              <input name="category" maxLength={40} className={input} />
            </label>
            <label className="flex items-end gap-2 pb-2.5">
              <input
                name="isOpportunity"
                type="checkbox"
                className="h-4 w-4 rounded border-zinc-300"
              />
              <span className="text-[12px] text-zinc-600">标记为商机</span>
            </label>
            <label className="sm:col-span-2">
              <span className={fieldLabel}>联系情况</span>
              <textarea name="content" maxLength={4000} className={`${input} min-h-[120px]`} />
            </label>
          </div>
          <p className="text-[11px] leading-relaxed text-zinc-400">
            「待跟进」必须填写下次跟进日期，系统会按它生成提醒。
          </p>
        </form>
      </Modal>

      <ConfirmDialog
        open={batchDeleteOpen}
        title="批量删除联系记录"
        description={`将删除选中的 ${selectedLogIds.length} 条记录，操作不可撤销。`}
        confirmLabel="确认删除"
        danger
        pending={pending}
        onConfirm={handleBatchDelete}
        onCancel={() => {
          if (!pending) {
            setBatchDeleteOpen(false);
          }
        }}
      />

      {detailLog ? (
        <div className="fixed inset-0 z-[85]" role="dialog" aria-modal="true" aria-label="联系记录详情">
          <button
            type="button"
            aria-label="关闭"
            className="absolute inset-0 animate-[fade-in_0.18s_ease] bg-zinc-900/25 backdrop-blur-[2px]"
            onClick={() => {
              if (!pending) {
                setDetailLog(null);
              }
            }}
          />
          <aside className="absolute inset-y-0 right-0 flex w-full max-w-xl animate-sheet-in flex-col bg-white shadow-[-24px_0_60px_-24px_rgba(0,0,0,0.35)] sm:rounded-l-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-black/[0.05] px-5 py-4">
              <div className="min-w-0">
                <h2 className="break-words text-[15px] font-semibold tracking-tight text-zinc-900">
                  {detailLog.subject || "（无主题）"}
                </h2>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span
                    className={badge(
                      detailLog.direction === "out"
                        ? "blue"
                        : detailLog.direction === "in"
                          ? "ok"
                          : "muted",
                    )}
                  >
                    {detailLog.direction === "out"
                      ? "出"
                      : detailLog.direction === "in"
                        ? "进"
                        : "内部"}
                  </span>
                  <span className={badge("muted")}>
                    {CHANNEL_LABEL[detailLog.channel] ?? detailLog.channel}
                  </span>
                  {detailLog.purpose ? <span className={badge("muted")}>{detailLog.purpose}</span> : null}
                  <span className={badge(detailLog.status === "pending" ? "warn" : "ok")}>
                    {detailLog.status === "pending" ? "待跟进" : "已跟进"}
                  </span>
                  {detailLog.isOpportunity ? <span className={badge("blue")}>商机</span> : null}
                </div>
              </div>
              <button
                type="button"
                aria-label="关闭详情"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-zinc-400 transition-colors hover:bg-apple-canvas"
                onClick={() => setDetailLog(null)}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4">
              <section className="rounded-xl bg-apple-canvas px-4 py-3">
                <dl className="space-y-1.5 text-[12px]">
                  <div className="flex gap-3">
                    <dt className="w-14 shrink-0 text-zinc-400">跟进时间</dt>
                    <dd className="min-w-0 tabular-nums text-zinc-800">
                      {formatDateTime(detailLog.occurredAt)}
                    </dd>
                  </div>
                  <div className="flex gap-3">
                    <dt className="w-14 shrink-0 text-zinc-400">联系人</dt>
                    <dd className="min-w-0 break-words text-zinc-800">
                      {[detailLog.contactName, detailContact?.email].filter(Boolean).join(" · ") || "—"}
                    </dd>
                  </div>
                  {detailLog.channel === "mail" ? (
                    <>
                      <div className="flex gap-3">
                        <dt className="w-14 shrink-0 text-zinc-400">发件人</dt>
                        <dd className="min-w-0 break-words text-zinc-800">
                          {detailLog.direction === "in"
                            ? [detailLog.contactName, detailContact?.email].filter(Boolean).join(" · ") ||
                              "—"
                            : detailLog.ownerName}
                        </dd>
                      </div>
                      <div className="flex gap-3">
                        <dt className="w-14 shrink-0 text-zinc-400">收件人</dt>
                        <dd className="min-w-0 break-words text-zinc-800">
                          {detailLog.direction === "in"
                            ? detailLog.ownerName
                            : [detailLog.contactName, detailContact?.email].filter(Boolean).join(" · ") ||
                              "—"}
                        </dd>
                      </div>
                      <div className="flex gap-3">
                        <dt className="w-14 shrink-0 text-zinc-400">抄送人</dt>
                        <dd className="min-w-0 break-words text-zinc-400">—</dd>
                      </div>
                      {detailLog.mailMessageId ? (
                        <div className="flex gap-3">
                          <dt className="w-14 shrink-0 text-zinc-400">原始邮件</dt>
                          <dd className="min-w-0">
                            <Link
                              href={`/crm/mail?message=${detailLog.mailMessageId}`}
                              className="text-apple-blue hover:underline"
                            >
                              在邮件中心查看完整内容与附件
                            </Link>
                          </dd>
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <div className="flex gap-3">
                      <dt className="w-14 shrink-0 text-zinc-400">销售员</dt>
                      <dd className="min-w-0 break-words text-zinc-800">{detailLog.ownerName}</dd>
                    </div>
                  )}
                  {detailLog.nextFollowAt ? (
                    <div className="flex gap-3">
                      <dt className="w-14 shrink-0 text-zinc-400">下次跟进</dt>
                      <dd className="min-w-0 tabular-nums text-apple-blue">
                        {formatDateOnly(detailLog.nextFollowAt)}
                      </dd>
                    </div>
                  ) : null}
                </dl>
              </section>

              <section className="mt-4">
                <h3 className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-zinc-400">
                  {detailLog.channel === "mail" ? "正文" : "沟通内容"}
                </h3>
                <p className="mt-2 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-zinc-700">
                  {detailLog.content || "（无内容）"}
                </p>
              </section>

              {detailLog.interestedProducts || detailLog.category ? (
                <section className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-[12px] text-zinc-500">
                  {detailLog.interestedProducts ? (
                    <span>关注产品：{detailLog.interestedProducts}</span>
                  ) : null}
                  {detailLog.category ? <span>记录分类：{detailLog.category}</span> : null}
                </section>
              ) : null}

              {canWrite ? (
                <section className="mt-5 rounded-xl border border-black/[0.06] p-3.5">
                  <h3 className="text-[12px] font-semibold text-zinc-900">快捷回复</h3>
                  <textarea
                    value={replyDraft}
                    onChange={(event) => setReplyDraft(event.target.value)}
                    maxLength={4000}
                    placeholder="输入回复内容；可写信发送，也可只记录为联系历史"
                    className={`${input} mt-2 min-h-[96px]`}
                  />
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-zinc-400">
                      「写信并发送」会打开邮件抽屉真实发信；「仅记录」只写入一条「出 / 邮件」联系记录。
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        className={btnGhost}
                        disabled={pending || !replyDraft.trim()}
                        onClick={() => handleQuickReply(detailLog)}
                      >
                        仅记录
                      </button>
                      <button
                        type="button"
                        className={btnBlue}
                        disabled={pending || !replyDraft.trim()}
                        onClick={() => openComposeFromReply(detailLog)}
                      >
                        写信并发送
                      </button>
                    </div>
                  </div>
                </section>
              ) : null}
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-black/[0.05] px-5 py-3">
              {canWrite ? (
                <button
                  type="button"
                  className="text-[12px] text-rose-500 transition-colors hover:underline disabled:opacity-40"
                  disabled={pending}
                  onClick={() => setPendingInteraction(detailLog)}
                >
                  删除记录
                </button>
              ) : (
                <span />
              )}
              <button type="button" className={btnGhost} onClick={() => setDetailLog(null)}>
                关闭
              </button>
            </div>
          </aside>
        </div>
      ) : null}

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

      <ConfirmDialog
        open={mergeOpen}
        title="合并客户（不可撤销）"
        description={`「${account.name}」将被并入目标客户：联系人迁移过去，源客户归档并保留编码与合并记录。此操作不可撤销，请确认目标客户无误。`}
        confirmLabel="确认合并"
        danger
        pending={pending}
        confirmDisabled={!mergeTarget || !mergeReason.trim()}
        onConfirm={handleMerge}
        onCancel={() => {
          if (!pending) {
            setMergeOpen(false);
          }
        }}
      >
        <div className="mb-4 space-y-3">
          <label className="block">
            <span className={fieldLabel}>合并到 *</span>
            <Select
              className="w-full"
              value={mergeTarget}
              onValueChange={setMergeTarget}
              options={[
                { value: "", label: "请选择目标客户" },
                ...mergeCandidates.map((candidate) => ({
                  value: candidate.id,
                  label: `${candidate.name}（${candidate.code}）`,
                })),
              ]}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>合并原因 *</span>
            <input
              className={input}
              value={mergeReason}
              onChange={(event) => setMergeReason(event.target.value)}
              maxLength={200}
              placeholder="如：同一集团重复建档（必填，写入合并记录）"
            />
          </label>
        </div>
      </ConfirmDialog>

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

      <MailComposeDrawer
        open={composeOpen}
        accounts={mailAccounts}
        crmOptions={mailCrmOptions}
        prefill={replyPrefill ?? { to: primaryContactEmail, crmAccountId: account.id }}
        recipientOptions={mailRecipientOptions}
        library={mailLibrary}
        onClose={() => {
          setComposeOpen(false);
          setReplyPrefill(null);
        }}
        onCompleted={() => {
          setReplyPrefill(null);
          router.refresh();
        }}
      />
    </div>
  );
}
