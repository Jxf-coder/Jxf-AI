/** 报价编辑器与报价查询共用的数据形状（纯类型，不进入服务端 action 文件） */

export interface QuoteAccountOption {
  id: string;
  code: string;
  name: string;
  grade: string;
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

export interface QuoteFormOptions {
  accounts: QuoteAccountOption[];
  members: QuoteMemberOption[];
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
  contractCode: string;
  sentTo: string;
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
    specCn: string;
    unit: string;
    unitPrice: string;
    qty: string;
    amount: string;
  }>;
}
