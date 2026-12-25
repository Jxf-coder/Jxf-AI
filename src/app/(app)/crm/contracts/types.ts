/** 合同编辑器与列表共用的数据形状（纯类型，不进入服务端 action 文件） */

export interface ContractAccountOption {
  id: string;
  code: string;
  name: string;
  grade: string;
}

export interface ContractContactOption {
  id: string;
  name: string;
  email: string;
  isPrimary: boolean;
}

export interface ContractMemberOption {
  id: string;
  name: string;
  departmentName: string;
}

/** 自定义选项下拉项：value 为落库值，label 为展示名 */
export interface ContractDictionaryOption {
  value: string;
  label: string;
}

export interface ContractFormOptions {
  accounts: ContractAccountOption[];
  members: ContractMemberOption[];
  /** 报价/合同自定义选项统一从这里取，避免页面里写死 */
  dictionaries: {
    currency: ContractDictionaryOption[];
    priceTerm: ContractDictionaryOption[];
    portLoading: ContractDictionaryOption[];
    portDestination: ContractDictionaryOption[];
    paymentTerm: ContractDictionaryOption[];
    paymentMethod: ContractDictionaryOption[];
    transportMode: ContractDictionaryOption[];
    packagingType: ContractDictionaryOption[];
  };
  /** 固定收款账户 */
  paymentAccounts: ContractPaymentAccountOption[];
  /** 英文合同条款模板 */
  termTemplates: ContractTermTemplateOption[];
}

export interface ContractPaymentAccountOption {
  id: string;
  method: string;
  currency: string;
  beneficiary: string;
  bankName: string;
  bankAddress: string;
  accountNumber: string;
  swiftCode: string;
  paypalEmail: string;
  wuReceiverName: string;
  wuReceiverCountry: string;
  wuReceiverPhone: string;
  isDefault: boolean;
}

export interface ContractTermTemplateOption {
  id: string;
  name: string;
  sections: Record<string, string>;
  isDefault: boolean;
  legalApproved: boolean;
}

/** 合同可选的公司抬头（与报价单共用 company_letterheads） */
export interface ContractLetterheadOption {
  id: string;
  name: string;
  companyName: string;
  address: string;
  addressEn: string;
  website: string;
  isDefault: boolean;
  status: string;
  logoKey: string | null;
  logoMime: string | null;
}

export interface ContractLetterheadOptions {
  letterheads: ContractLetterheadOption[];
  defaultId: string | null;
}

/** 保存时固化到合同的抬头快照 */
export interface ContractLetterheadSnapshot {
  letterheadId: string;
  name: string;
  companyName: string;
  address: string;
  addressEn: string;
  website: string;
  logoKey: string | null;
  logoMime: string | null;
  capturedAt: string;
  /** 对外联系方式：选中的成员及其邮箱 / 电话，只固化到本合同 */
  contactUserId: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
}

/** 合同「对外联系方式」候选成员（按等级与部门收敛） */
export interface ContractLetterheadContactOption {
  id: string;
  name: string;
  email: string;
  phone: string;
  departmentName: string;
  level: string;
}

export interface ContractProductOption {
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

export interface ContractDetailItem {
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
  color: string;
  packagingType: string;
  packagingNote: string;
  unitPrice: string;
  qty: string;
  amount: string;
  shippedQty: string;
  remainingQty: string;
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

export interface ContractDetail {
  id: string;
  code: string;
  status: string;
  revisionNo: number;
  signedAt: string;
  fromQuoteId: string;
  quoteCode: string;
  contractDate: string;
  latestShipDate: string;
  salesUserId: string;
  accountId: string;
  contactId: string;
  accountAddress: string;
  exporter: string;
  exporterAddress: string;
  exporterPhone: string;
  transportMode: string;
  customsCode: string;
  portLoading: string;
  portDestination: string;
  currency: string;
  fxRate: string;
  internalFxRate: string;
  priceTerm: string;
  priceTermNote: string;
  paymentTerm: string;
  paymentMethod: string;
  paymentAccountId: string;
  paymentSnapshot: Record<string, unknown> | null;
  subtotalAmount: string;
  discountAmount: string;
  freightAmount: string;
  otherChargesAmount: string;
  termsTemplateId: string;
  buyerSnapshot: Record<string, string> | null;
  bankAccount: string;
  bankName: string;
  shippingDeadline: string;
  documentsNote: string;
  inspectionNote: string;
  specialNote: string;
  remark: string;
  expectedRatio: string;
  exporterSignature: string;
  importerSignature: string;
  displayInfo: Record<string, string>;
  terms: Record<string, string>;
  otherInfo: Record<string, string>;
  approvalRequired: boolean;
  executionStatus: string;
  letterhead: ContractLetterheadSnapshot | null;
  items: ContractDetailItem[];
  documents: ContractDocumentItem[];
  shipments: ContractShipment[];
  milestones: ContractMilestone[];
  paymentPlans: ContractPaymentPlan[];
}

export interface ContractMilestone {
  id: string;
  seq: number;
  name: string;
  plannedDate: string;
  actualDate: string;
  status: string;
  remark: string;
}

export interface ContractPaymentPlan {
  id: string;
  seq: number;
  name: string;
  dueDate: string;
  ratio: string;
  amount: string;
  currency: string;
  status: string;
  receivedAmount: string;
  remark: string;
}

export interface ContractDocumentItem {
  id: string;
  name: string;
  mime: string;
  sizeBytes: number;
  createdAt: string;
  kind: string;
}

export interface ContractShipmentItem {
  id: string;
  contractItemId: string;
  productCode: string;
  nameCn: string;
  specCn: string;
  unit: string;
  qty: string;
  amount: string;
  carton20ftSingle: string;
  carton20ftDouble: string;
  carton20ftBulk: string;
  cartonNetWeight: string;
  cartonGrossWeight: string;
  remark: string;
}

export interface ContractShipment {
  id: string;
  invoiceNo: string;
  shipDate: string;
  transportMode: string;
  portLoading: string;
  portDestination: string;
  blNo: string;
  documentsNote: string;
  remark: string;
  createdAt: string;
  items: ContractShipmentItem[];
}

export interface ContractAuditItem {
  id: string;
  action: string;
  actionLabel: string;
  actorName: string;
  fromStatus: string;
  toStatus: string;
  note: string;
  createdAt: string;
}

export interface ContractRevisionItem {
  id: string;
  revisionNo: number;
  status: string;
  currency: string;
  totalAmount: string;
  itemCount: number;
  createdByName: string;
  createdAt: string;
}

export interface ContractShipmentItemInput {
  contractItemId: string;
  qty: string;
  amount: string;
  carton20ftSingle: string;
  carton20ftDouble: string;
  carton20ftBulk: string;
  cartonNetWeight: string;
  cartonGrossWeight: string;
  remark: string;
}

export interface ContractShipmentInput {
  contractId: string;
  invoiceNo: string;
  shipDate: string;
  transportMode: string;
  portLoading: string;
  portDestination: string;
  blNo: string;
  documentsNote: string;
  remark: string;
  items: ContractShipmentItemInput[];
}
