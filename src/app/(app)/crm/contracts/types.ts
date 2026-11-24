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

export interface ContractFormOptions {
  accounts: ContractAccountOption[];
  members: ContractMemberOption[];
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
