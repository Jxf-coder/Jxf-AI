"use client";

import { useColumnSettings as useSharedColumnSettings } from "@/components/ui/use-column-settings";

/**
 * 产品档案与产品查询的列定义与列配置状态。
 * 两页各自使用独立存储键，互不覆盖；列宽只影响展示，不影响接口取数。
 */

export interface ColumnDef<K extends string> {
  key: K;
  label: string;
  width: number;
  minWidth: number;
  maxWidth: number;
  /** 必显列，不允许隐藏 */
  required?: boolean;
}

export interface ColumnSetting<K extends string> {
  key: K;
  visible: boolean;
  width: number;
}

export interface ColumnDefinition<K extends string> {
  key: K;
  label: string;
  minWidth: number;
  maxWidth: number;
  required?: boolean;
}

function definitionsOf<K extends string>(columns: ColumnDef<K>[]): ColumnDefinition<K>[] {
  return columns.map((column) => ({
    key: column.key,
    label: column.label,
    minWidth: column.minWidth,
    maxWidth: column.maxWidth,
    required: column.required,
  }));
}

function useColumnSettings<K extends string>(storageKey: string, columns: ColumnDef<K>[]) {
  return useSharedColumnSettings(storageKey, columns);
}

export type ProductColumnKey =
  | "code"
  | "name"
  | "nameCn"
  | "category"
  | "weight"
  | "unit"
  | "refPrice"
  | "cartonGross"
  | "packQty"
  | "volume"
  | "image"
  | "remark"
  | "qr"
  | "status";

export const PRODUCT_COLUMNS: ColumnDef<ProductColumnKey>[] = [
  { key: "code", label: "产品代码", width: 110, minWidth: 80, maxWidth: 240, required: true },
  { key: "name", label: "产品名称", width: 200, minWidth: 120, maxWidth: 420, required: true },
  { key: "nameCn", label: "中文简称", width: 140, minWidth: 80, maxWidth: 300 },
  { key: "category", label: "类别", width: 130, minWidth: 90, maxWidth: 300 },
  { key: "weight", label: "产品重量", width: 90, minWidth: 60, maxWidth: 200 },
  { key: "unit", label: "计价单位", width: 80, minWidth: 56, maxWidth: 180 },
  { key: "refPrice", label: "参考售价", width: 120, minWidth: 80, maxWidth: 260 },
  { key: "cartonGross", label: "每箱毛重", width: 100, minWidth: 70, maxWidth: 220 },
  { key: "packQty", label: "包装数量", width: 100, minWidth: 70, maxWidth: 220 },
  { key: "volume", label: "体积", width: 90, minWidth: 60, maxWidth: 200 },
  { key: "image", label: "产品图片", width: 80, minWidth: 56, maxWidth: 140 },
  { key: "remark", label: "备注", width: 170, minWidth: 80, maxWidth: 360 },
  { key: "qr", label: "二维码", width: 80, minWidth: 56, maxWidth: 160 },
  { key: "status", label: "状态", width: 80, minWidth: 56, maxWidth: 160 },
];

export const PRODUCT_COLUMN_DEFINITIONS: ColumnDefinition<ProductColumnKey>[] =
  definitionsOf(PRODUCT_COLUMNS);

export function useProductColumnSettings() {
  return useColumnSettings("crm_products_columns_config", PRODUCT_COLUMNS);
}

export type ProductQueryColumnKey =
  | "image"
  | "code"
  | "name"
  | "specCn"
  | "categoryName"
  | "packaging"
  | "packUnit"
  | "refPrice"
  | "hsCode"
  | "description";

export const PRODUCT_QUERY_COLUMNS: ColumnDef<ProductQueryColumnKey>[] = [
  { key: "image", label: "产品图片", width: 80, minWidth: 56, maxWidth: 140 },
  { key: "code", label: "产品代码", width: 110, minWidth: 80, maxWidth: 240, required: true },
  { key: "name", label: "产品名称", width: 220, minWidth: 140, maxWidth: 420, required: true },
  { key: "specCn", label: "中文规格", width: 160, minWidth: 90, maxWidth: 360 },
  { key: "categoryName", label: "类别", width: 130, minWidth: 90, maxWidth: 300 },
  { key: "packaging", label: "包装方式", width: 120, minWidth: 80, maxWidth: 300 },
  { key: "packUnit", label: "包装单位", width: 100, minWidth: 70, maxWidth: 220 },
  { key: "refPrice", label: "参考售价", width: 120, minWidth: 80, maxWidth: 260 },
  { key: "hsCode", label: "海关代码", width: 120, minWidth: 80, maxWidth: 240 },
  { key: "description", label: "货物描述", width: 240, minWidth: 120, maxWidth: 480 },
];

export const PRODUCT_QUERY_COLUMN_DEFINITIONS: ColumnDefinition<ProductQueryColumnKey>[] =
  definitionsOf(PRODUCT_QUERY_COLUMNS);

export function useProductQueryColumnSettings() {
  return useColumnSettings("crm_products_query_columns_config", PRODUCT_QUERY_COLUMNS);
}
