/** 报价编辑器与报价查询共用的数据形状（纯类型，不进入服务端 action 文件） */

import type { QuotePriceTier } from "@/lib/crm/quote-tiers";

export interface QuoteAccountOption {
  id: string;
  code: string;
  name: string;
  /** 客户名字：对外单据使用的英文名称，为空时回退客户名称 */
  companyNameEn: string;
  /** 等级编码（customer_grade 字典） */
  grade: string;
  /** 等级显示名，下拉里展示用它，避免直接露出 gr_a 这类编码 */
  gradeLabel: string;
}

export interface QuoteContactOption {
  id: string;
  name: string;
  email: string;
  isPrimary: boolean;
}

export interface QuoteMemberOption {
  id: string;
  name: string;
  departmentName: string;
}

/** 自定义选项下拉项：value 为落库值，label 为展示名 */
export interface QuoteDictionaryOption {
  value: string;
  label: string;
}

/** 报价头部的可搜索下拉：币种、价格条款、付款方式、起运港、目的港 */
export interface QuoteDictionaryOptions {
  currency: QuoteDictionaryOption[];
  priceTerm: QuoteDictionaryOption[];
  paymentTerm: QuoteDictionaryOption[];
  portLoading: QuoteDictionaryOption[];
  portDestination: QuoteDictionaryOption[];
}

export interface QuoteFormOptions {
  accounts: QuoteAccountOption[];
  members: QuoteMemberOption[];
  dictionaries: QuoteDictionaryOptions;
}

export interface QuoteProductOption {
  id: string;
  code: string;
  name: string;
  nameCn: string;
  specCn: string;
  unit: string;
  hsCode: string;
  refPrice: string;
  currency: string;
  packQty: string;
  packUnit: string;
  cartonGross: string;
  volume: string;
  imageKey: string;
}

/** 企业内部抬头快照（与抬头库解耦，历史单据不随抬头修改漂移） */
export interface QuoteLetterheadSnapshot {
  letterheadId: string;
  name: string;
  companyName: string;
  address: string;
  website: string;
  logoKey: string | null;
  logoMime: string | null;
  capturedAt: string;
  /** 对外联系方式：选中的成员及其邮箱 / 电话，只固化到本单据 */
  contactUserId: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
}

/** 报价详情里的抬头展示上下文：快照 + 默认抬头兜底标记 */
export interface QuoteDetailLetterhead {
  /** 保存时固化的抬头快照；历史单据可能为空 */
  snapshot: QuoteLetterheadSnapshot | null;
  /** true 表示快照为空，当前使用组织默认抬头兜底展示 */
  isFallback: boolean;
  /** 实际展示的抬头 id（快照或兜底默认抬头） */
  sourceId: string | null;
}

/** 本单据客户信息（用户可覆盖，未填写时回退客户/联系人档案） */
export interface QuoteCustomerInfo {
  companyName: string;
  address: string;
  country: string;
  contactName: string;
  email: string;
  phone: string;
}

/** 报价审批轨迹一条记录（只读，写入只经库内 SECURITY DEFINER 函数） */
export interface QuoteApprovalLogItem {
  id: string;
  /** submit / withdraw / approve / reject / reset */
  action: string;
  fromStatus: string;
  toStatus: string;
  actorName: string;
  actorLevel: string;
  note: string;
  createdAt: string;
}

/** 报价抬头下拉项（信纸预览所需字段，停用抬头仍展示但不可选） */
export interface QuoteLetterheadOption {
  id: string;
  name: string;
  companyName: string;
  address: string;
  isDefault: boolean;
  status: "active" | "inactive";
  logoKey: string | null;
  website: string;
}

/** 对外联系方式候选成员：按当前账号等级在服务端收敛 */
export interface QuoteContactMemberOption {
  id: string;
  name: string;
  email: string;
  phone: string;
  departmentName: string;
  level: string;
}

export interface QuoteLetterheadOptions {
  letterheads: QuoteLetterheadOption[];
  defaultId: string | null;
}

/** 审批动作的统一返回（Server Action 与前端 Toast 共用） */
export interface QuoteApprovalResult {
  ok: boolean;
  message: string;
}

export interface QuoteDetailItem {
  id: string;
  productId: string;
  productCode: string;
  customerSku: string;
  hsCode: string;
  nameCn: string;
  nameEn: string;
  specCn: string;
  model: string;
  material: string;
  brand: string;
  leadTime: string;
  moq: string;
  cartonSpec: string;
  unit: string;
  /** 对外颜色；为空时不展示 */
  color: string;
  /** 数值 MOQ；旧报价可能为空 */
  moqQty: string;
  /** 阶梯报价；旧报价为空数组 */
  priceTiers: QuotePriceTier[];
  /** 合同准备信息：报价单不展示，转合同时带过去 */
  packagingType: string;
  packagingNote: string;
  unitPrice: string;
  qty: string;
  amount: string;
  packQty: string;
  packUnit: string;
  cartonQty: string;
  cartonUnit: string;
  grossWeight: string;
  netWeight: string;
  length: string;
  width: string;
  height: string;
  volume: string;
  profitRate: string;
  imageKey: string;
  remark: string;
}

export interface QuoteDetail {
  id: string;
  code: string;
  status: string;
  revisionNo: number;
  quoteDate: string;
  validUntil: string;
  salesUserId: string;
  accountId: string;
  contactId: string;
  inquiryRef: string;
  exporter: string;
  brand: string;
  currency: string;
  fxRate: string;
  internalFxRate: string;
  priceTerm: string;
  priceTermNote: string;
  paymentTerm: string;
  portLoading: string;
  portDestination: string;
  bankAccount: string;
  bankName: string;
  remark: string;
  /** 附加项：说明 + 金额；合计 = 明细小计 + 附加金额 */
  additionalLabel: string;
  additionalAmount: string;
  contractCode: string;
  sentTo: string;
  /** 本单据客户信息（未填写时为空串，前端回退客户档案） */
  customerInfo: QuoteCustomerInfo;
  /** 抬头展示上下文（快照或默认抬头兜底） */
  letterhead: QuoteDetailLetterhead;
  /** 审批状态：draft / pending / approved / rejected */
  approvalStatus: string;
  approvalStatusLabel: string;
  submittedAt: string;
  submittedByName: string;
  submittedLevel: string;
  approvedByName: string;
  approvedAt: string;
  rejectedByName: string;
  rejectedAt: string;
  rejectReason: string;
  /** 审批轨迹，按时间倒序 */
  approvalLogs: QuoteApprovalLogItem[];
  items: QuoteDetailItem[];
  documents: QuoteDocumentItem[];
  confirmations: QuoteConfirmationItem[];
}

export interface QuoteDocumentItem {
  id: string;
  name: string;
  mime: string;
  sizeBytes: number;
  createdAt: string;
}

export type QuoteEvidenceType = "email" | "signed" | "chat" | "file" | "note";

export interface QuoteConfirmationItem {
  id: string;
  evidenceType: QuoteEvidenceType;
  note: string;
  fileName: string;
  fileMime: string;
  fileSizeBytes: number;
  createdAt: string;
  createdByName: string;
}

export interface QuoteMailAccountOption {
  id: string;
  email: string;
  displayName: string;
  departmentName: string;
}

export interface QuoteSendContext {
  accounts: QuoteMailAccountOption[];
  defaultTo: string;
  defaultCc: string;
  defaultSubject: string;
  accountName: string;
  contactName: string;
  quoteCode: string;
  currency: string;
  totalAmount: string;
  documents: QuoteDocumentItem[];
}

export interface QuoteRevisionSummary {
  id: string;
  revisionNo: number;
  createdAt: string;
  createdByName: string;
  code: string;
  quoteDate: string;
  validUntil: string;
  currency: string;
  totalAmount: string;
  status: string;
  itemCount: number;
  items: Array<{
    lineNo: number;
    productCode: string;
    nameCn: string;
    nameEn?: string;
    specCn: string;
    unit: string;
    color?: string;
    moqQty?: string;
    priceTiers?: QuotePriceTier[];
    unitPrice: string;
    qty: string;
    amount: string;
  }>;
}
