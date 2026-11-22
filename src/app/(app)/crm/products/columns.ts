"use client";

import { useEffect, useMemo, useState } from "react";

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
  const defaults = useMemo(
    () =>
      columns.map((column) => ({
        key: column.key,
        visible: true,
        width: column.width,
      })),
    // 列定义为模块级常量，按存储键区分即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [storageKey],
  );
  const [settings, setSettings] = useState<ColumnSetting<K>[]>(defaults);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let next: ColumnSetting<K>[] = defaults;
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          order?: string[];
          visible?: Partial<Record<K, boolean>>;
          widths?: Partial<Record<K, number>>;
        };
        const base = new Map(defaults.map((item) => [item.key, item]));
        const ordered: ColumnSetting<K>[] = [];
        for (const key of parsed.order ?? []) {
          const item = base.get(key as K);
          if (item && !ordered.some((entry) => entry.key === item.key)) {
            ordered.push(item);
          }
        }
        for (const item of defaults) {
          if (!ordered.some((entry) => entry.key === item.key)) {
            ordered.push(item);
          }
        }
        next = ordered.map((item) => {
          const definition = columns.find((column) => column.key === item.key);
          const width = parsed.widths?.[item.key] ?? item.width;
          return {
            key: item.key,
            visible: definition?.required ? true : (parsed.visible?.[item.key] ?? item.visible),
            width: Math.max(
              definition?.minWidth ?? 60,
              Math.min(definition?.maxWidth ?? 480, Math.round(width)),
            ),
          };
        });
      }
    } catch {
      // 本机配置损坏时回落默认
    }
    setSettings(next);
    setReady(true);
    // defaults 与存储键绑定，不参与依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  useEffect(() => {
    if (!ready) {
      return;
    }
    try {
      window.localStorage.setItem(
        storageKey,
        JSON.stringify({
          order: settings.map((item) => item.key),
          visible: Object.fromEntries(settings.map((item) => [item.key, item.visible])),
          widths: Object.fromEntries(settings.map((item) => [item.key, item.width])),
        }),
      );
    } catch {
      // 隐私模式下写入失败不影响使用
    }
  }, [storageKey, ready, settings]);

  function clampWidth(key: K, width: number): number {
    const definition = columns.find((column) => column.key === key);
    if (!definition) {
      return Math.round(width);
    }
    return Math.max(definition.minWidth, Math.min(definition.maxWidth, Math.round(width)));
  }

  return { settings, setSettings, ready, clampWidth };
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
