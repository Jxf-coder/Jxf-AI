"use client";

import { useColumnSettings as useSharedColumnSettings } from "@/components/ui/use-column-settings";

/** 报价单列表与报价查询的列定义与列设置（两页独立存储键） */

export interface ColumnDef<K extends string> {
  key: K;
  label: string;
  width: number;
  minWidth: number;
  maxWidth: number;
  required?: boolean;
}

export interface ColumnSetting<K extends string> {
  key: K;
  visible: boolean;
  width: number;
}

function useColumnSettings<K extends string>(storageKey: string, columns: ColumnDef<K>[]) {
  return useSharedColumnSettings(storageKey, columns);
}

export type QuoteColumnKey =
  | "code"
  | "quoteDate"
  | "validUntil"
  | "accountName"
  | "status"
  | "confirmedOn"
  | "salesName"
  | "totalAmount"
  | "currency"
  | "revisionNo"
  | "inquiryRef"
  | "contractCode"
  | "sentTo";

export const QUOTE_COLUMNS: ColumnDef<QuoteColumnKey>[] = [
  { key: "code", label: "报价单号", width: 130, minWidth: 100, maxWidth: 260, required: true },
  { key: "quoteDate", label: "报价日期", width: 110, minWidth: 90, maxWidth: 200 },
  { key: "validUntil", label: "有效期", width: 110, minWidth: 90, maxWidth: 200 },
  { key: "accountName", label: "客户名称", width: 200, minWidth: 120, maxWidth: 420 },
  { key: "status", label: "状态", width: 100, minWidth: 80, maxWidth: 180 },
  { key: "confirmedOn", label: "客户确认日期", width: 120, minWidth: 100, maxWidth: 220 },
  { key: "salesName", label: "业务员", width: 100, minWidth: 70, maxWidth: 220 },
  { key: "totalAmount", label: "金额", width: 130, minWidth: 90, maxWidth: 260 },
  { key: "currency", label: "币种", width: 80, minWidth: 60, maxWidth: 160 },
  { key: "revisionNo", label: "版本", width: 70, minWidth: 56, maxWidth: 140 },
  { key: "inquiryRef", label: "客户询价单", width: 140, minWidth: 90, maxWidth: 300 },
  { key: "sentTo", label: "发送收件人", width: 180, minWidth: 120, maxWidth: 380 },
  { key: "contractCode", label: "合同号", width: 130, minWidth: 100, maxWidth: 260 },
];

export const QUOTE_COLUMN_DEFINITIONS = QUOTE_COLUMNS.map((column) => ({
  key: column.key,
  label: column.label,
  minWidth: column.minWidth,
  maxWidth: column.maxWidth,
  required: column.required,
}));

export function useQuoteColumnSettings() {
  return useColumnSettings("crm_quotes_columns_config", QUOTE_COLUMNS);
}

export type QuoteQueryColumnKey =
  | "quoteCode"
  | "quoteDate"
  | "accountName"
  | "productCode"
  | "customerSku"
  | "hsCode"
  | "nameCn"
  | "specCn"
  | "model"
  | "material"
  | "unit"
  | "unitPrice"
  | "qty"
  | "amount"
  | "currency"
  | "remark";

export const QUOTE_QUERY_COLUMNS: ColumnDef<QuoteQueryColumnKey>[] = [
  { key: "quoteCode", label: "报价单号", width: 130, minWidth: 100, maxWidth: 260 },
  { key: "quoteDate", label: "报价日期", width: 110, minWidth: 90, maxWidth: 200 },
  { key: "accountName", label: "客户名称", width: 180, minWidth: 110, maxWidth: 360 },
  { key: "productCode", label: "产品代码", width: 110, minWidth: 80, maxWidth: 240, required: true },
  { key: "customerSku", label: "客户方货号", width: 120, minWidth: 80, maxWidth: 260 },
  { key: "hsCode", label: "海关代码", width: 110, minWidth: 80, maxWidth: 240 },
  { key: "nameCn", label: "中文品名", width: 180, minWidth: 110, maxWidth: 360 },
  { key: "specCn", label: "中文规格", width: 150, minWidth: 90, maxWidth: 320 },
  { key: "model", label: "型号", width: 110, minWidth: 80, maxWidth: 240 },
  { key: "material", label: "材质", width: 110, minWidth: 80, maxWidth: 240 },
  { key: "unit", label: "计价单位", width: 90, minWidth: 60, maxWidth: 180 },
  { key: "unitPrice", label: "销售价(外币)", width: 120, minWidth: 90, maxWidth: 240 },
  { key: "qty", label: "数量", width: 90, minWidth: 70, maxWidth: 200 },
  { key: "amount", label: "金额", width: 120, minWidth: 90, maxWidth: 260 },
  { key: "currency", label: "币种", width: 80, minWidth: 60, maxWidth: 160 },
  { key: "remark", label: "备注", width: 160, minWidth: 90, maxWidth: 360 },
];

export const QUOTE_QUERY_COLUMN_DEFINITIONS = QUOTE_QUERY_COLUMNS.map((column) => ({
  key: column.key,
  label: column.label,
  minWidth: column.minWidth,
  maxWidth: column.maxWidth,
  required: column.required,
}));

export function useQuoteQueryColumnSettings() {
  return useColumnSettings("crm_quotes_query_columns_config", QUOTE_QUERY_COLUMNS);
}
