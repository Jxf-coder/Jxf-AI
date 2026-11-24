"use client";

import { useEffect, useMemo, useState } from "react";

/** 出口合同列表的列定义与列设置（独立存储键，不与客户/报价共用） */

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
  const defaults = useMemo(
    () =>
      columns.map((column) => ({
        key: column.key,
        visible: true,
        width: column.width,
      })),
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

  /** 列宽上下限：拖动与铺满分配共用 */
  function clampWidth(key: K, width: number): number {
    const definition = columns.find((column) => column.key === key);
    if (!definition) {
      return Math.round(width);
    }
    return Math.max(definition.minWidth, Math.min(definition.maxWidth, Math.round(width)));
  }

  return { settings, setSettings, ready, clampWidth };
}

export type ContractColumnKey =
  | "serial"
  | "code"
  | "accountName"
  | "salesName"
  | "contractDate"
  | "currency"
  | "exporter"
  | "totalAmount"
  | "shippingDeadline"
  | "portDestination"
  | "status"
  | "attachmentCount"
  | "executionStatus"
  | "approvalInfo";

export const CONTRACT_COLUMNS: ColumnDef<ContractColumnKey>[] = [
  { key: "serial", label: "序号", width: 50, minWidth: 44, maxWidth: 90 },
  { key: "code", label: "合同号", width: 150, minWidth: 110, maxWidth: 280, required: true },
  { key: "accountName", label: "客户名称", width: 200, minWidth: 120, maxWidth: 420 },
  { key: "salesName", label: "业务员", width: 90, minWidth: 70, maxWidth: 200 },
  { key: "contractDate", label: "签约日期", width: 105, minWidth: 90, maxWidth: 180 },
  { key: "currency", label: "币种", width: 60, minWidth: 52, maxWidth: 120 },
  { key: "exporter", label: "出口公司", width: 130, minWidth: 100, maxWidth: 300 },
  { key: "totalAmount", label: "金额", width: 110, minWidth: 90, maxWidth: 240 },
  { key: "shippingDeadline", label: "装运期限", width: 110, minWidth: 90, maxWidth: 220 },
  { key: "portDestination", label: "目的口岸", width: 100, minWidth: 80, maxWidth: 220 },
  { key: "status", label: "合同状态", width: 95, minWidth: 80, maxWidth: 180 },
  { key: "attachmentCount", label: "相关文件", width: 80, minWidth: 70, maxWidth: 160 },
  { key: "executionStatus", label: "执行进度", width: 90, minWidth: 78, maxWidth: 180 },
  { key: "approvalInfo", label: "审批信息", width: 150, minWidth: 110, maxWidth: 320 },
];

export const CONTRACT_COLUMN_DEFINITIONS = CONTRACT_COLUMNS.map((column) => ({
  key: column.key,
  label: column.label,
  minWidth: column.minWidth,
  maxWidth: column.maxWidth,
  required: column.required,
}));

export function useContractColumnSettings() {
  return useColumnSettings("crm_contracts_columns_config", CONTRACT_COLUMNS);
}
