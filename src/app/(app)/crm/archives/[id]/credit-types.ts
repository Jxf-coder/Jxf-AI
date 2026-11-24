/** 客户档案「投诉历史 / 银行信息 / 中信保」三个页签的共享类型 */

export type ComplaintStatus = "open" | "closed";

export interface ComplaintRow {
  id: string;
  title: string;
  complaintType: string;
  description: string;
  contractCode: string;
  invoiceNo: string;
  recordedAt: string;
  recorderName: string;
  handlerName: string;
  claimAmount: string;
  currency: string;
  status: ComplaintStatus;
  result: string;
  closedAt: string;
}

export interface BankAccountRow {
  id: string;
  beneficiary: string;
  bankName: string;
  bankAddress: string;
  swiftCode: string;
  accountNoLast4: string;
  currency: string;
  isPrimary: boolean;
  remark: string;
}

export interface CreditInsuranceRow {
  id: string;
  buyerCode: string;
  buyerName: string;
  buyerCountry: string;
  buyerAddress: string;
  limitAmount: string;
  limitUnused: string;
  usedPercent: string;
  currency: string;
  effectiveOn: string;
  specialTerms: string;
  remark: string;
}
