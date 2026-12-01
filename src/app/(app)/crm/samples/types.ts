/** 样品域共享类型：只放类型与纯常量，服务端与客户端均可导入 */

export type SampleSource = "customer" | "supplier" | "self";
export type SampleShipmentTarget = "customer" | "supplier" | "general";
export type SampleShipmentStatus =
  | "requested"
  | "pending_approval"
  | "approved"
  | "rejected"
  | "preparing"
  | "shipped"
  | "received"
  | "returned"
  | "cancelled";
export type SampleOutboundStatus = "draft" | "confirmed" | "returned";

export const SAMPLE_SOURCE_LABEL: Record<SampleSource, string> = {
  customer: "客户来样",
  supplier: "供应商来样",
  self: "自有样品",
};

export const SAMPLE_TARGET_LABEL: Record<SampleShipmentTarget, string> = {
  customer: "给客户寄样",
  supplier: "给供应商寄样",
  general: "普通寄件",
};

export const SAMPLE_STATUS_LABEL: Record<SampleShipmentStatus, string> = {
  requested: "已登记",
  pending_approval: "待审批",
  approved: "已审批",
  rejected: "已驳回",
  preparing: "备样中",
  shipped: "已寄出",
  received: "已签收",
  returned: "已退回",
  cancelled: "已作废",
};

export const SAMPLE_OUTBOUND_LABEL: Record<SampleOutboundStatus, string> = {
  draft: "草稿",
  confirmed: "已出库",
  returned: "已归还",
};

/** 单据状态与徽章色调的映射，列表与详情共用 */
export function sampleStatusTone(
  status: SampleShipmentStatus,
): "ok" | "warn" | "error" | "blue" | "muted" {
  switch (status) {
    case "shipped":
      return "blue";
    case "received":
    case "approved":
      return "ok";
    case "returned":
    case "cancelled":
    case "rejected":
      return "error";
    case "preparing":
    case "pending_approval":
      return "warn";
    default:
      return "muted";
  }
}

export function outboundStatusTone(
  status: SampleOutboundStatus,
): "ok" | "warn" | "error" | "blue" | "muted" {
  if (status === "confirmed") {
    return "blue";
  }
  if (status === "returned") {
    return "ok";
  }
  return "muted";
}

export interface SampleListItem {
  id: string;
  code: string;
  cnName: string;
  enName: string;
  spec: string;
  unit: string;
  warehouse: string;
  qtyOnHand: string;
  source: SampleSource;
  accountId: string;
  accountName: string;
  supplierName: string;
  barcode: string;
  unitPrice: string;
  currency: string;
  receivedAt: string;
  expiresAt: string;
  remark: string;
  productId: string;
}

export interface SampleShipmentItemRow {
  id?: string;
  sampleId: string;
  name: string;
  spec: string;
  qty: string;
  unit: string;
  unitPrice: string;
  remark: string;
}

export interface SampleShipmentRow {
  id: string;
  code: string;
  targetType: SampleShipmentTarget;
  status: SampleShipmentStatus;
  shipDate: string;
  accountName: string;
  supplierName: string;
  receiverName: string;
  courierCompany: string;
  courierType: string;
  trackingNo: string;
  courierFee: string;
  sampleFee: string;
  currency: string;
  itemCount: number;
  salesName: string;
}

export interface SampleShipmentDetail extends SampleShipmentRow {
  accountId: string;
  contactId: string;
  salesUserId: string;
  payer: string;
  senderName: string;
  senderPhone: string;
  senderAddress: string;
  receiverPhone: string;
  receiverAddress: string;
  destination: string;
  postcode: string;
  fxRate: string;
  grossWeight: string;
  remark: string;
  items: SampleShipmentItemRow[];
}

export interface SampleOutboundRow {
  id: string;
  code: string;
  borrowDate: string;
  borrowerName: string;
  warehouse: string;
  status: SampleOutboundStatus;
  totalQty: string;
  itemCount: number;
  remark: string;
}

export interface SampleOutboundDetail extends SampleOutboundRow {
  borrowerUserId: string;
  items: { sampleId: string; code: string; name: string; unit: string; qty: string }[];
}

export interface SampleOptionAccount {
  id: string;
  name: string;
}

export interface SampleOptionMember {
  id: string;
  name: string;
}

export interface SampleOptionItem {
  id: string;
  code: string;
  cnName: string;
  unit: string;
  warehouse: string;
  qtyOnHand: string;
  source: SampleSource;
}
