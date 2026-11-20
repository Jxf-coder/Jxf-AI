"use client";

import { useEffect, useMemo, useState } from "react";

/**
 * 客户查询页的列定义与列配置状态。
 *
 * 列配置（显示、顺序、宽度）只服务客户查询页；公共池使用自己的一份默认值，
 * 两者互不覆盖。
 */

export type AccountColumnKey =
  | "name"
  | "code"
  | "grade"
  | "email"
  | "source"
  | "country"
  | "product"
  | "status"
  | "owner"
  | "lastOwner"
  | "createdAt";

export interface AccountColumnDef {
  key: AccountColumnKey;
  label: string;
  width: number;
  minWidth: number;
  maxWidth: number;
  /** 必显列，不允许隐藏 */
  required?: boolean;
  /** 仅公共池展示的列 */
  poolOnly?: boolean;
}

export const ACCOUNT_COLUMNS: AccountColumnDef[] = [
  { key: "name", label: "客户名称", width: 200, minWidth: 120, maxWidth: 420, required: true },
  { key: "code", label: "客户编号", width: 110, minWidth: 92, maxWidth: 240 },
  { key: "grade", label: "等级", width: 76, minWidth: 56, maxWidth: 160 },
  { key: "email", label: "邮箱", width: 190, minWidth: 120, maxWidth: 360 },
  { key: "source", label: "来源", width: 100, minWidth: 70, maxWidth: 240 },
  { key: "country", label: "国家", width: 90, minWidth: 64, maxWidth: 220 },
  { key: "product", label: "产品", width: 130, minWidth: 86, maxWidth: 300 },
  { key: "status", label: "跟进状态", width: 110, minWidth: 84, maxWidth: 240 },
  { key: "owner", label: "跟进人", width: 90, minWidth: 64, maxWidth: 220 },
  { key: "lastOwner", label: "最后分管人", width: 100, minWidth: 76, maxWidth: 240, poolOnly: true },
  { key: "createdAt", label: "建档时间", width: 150, minWidth: 120, maxWidth: 260 },
];

const COLUMN_BY_KEY = new Map(ACCOUNT_COLUMNS.map((column) => [column.key, column]));

/** 列显示设置弹窗使用的通用定义（与列配置分开，避免弹窗耦合页面状态） */
export const ACCOUNT_COLUMN_DEFINITIONS = ACCOUNT_COLUMNS.map((column) => ({
  key: column.key,
  label: column.label,
  minWidth: column.minWidth,
  maxWidth: column.maxWidth,
  required: column.required,
}));

export function accountColumn(key: AccountColumnKey): AccountColumnDef {
  return COLUMN_BY_KEY.get(key) ?? ACCOUNT_COLUMNS[0];
}

export interface AccountColumnSetting {
  key: AccountColumnKey;
  visible: boolean;
  width: number;
}

function defaultSettings(poolMode: boolean): AccountColumnSetting[] {
  return ACCOUNT_COLUMNS.filter((column) => poolMode || !column.poolOnly).map((column) => ({
    key: column.key,
    visible: true,
    width: column.width,
  }));
}

function storageKey(poolMode: boolean): string {
  // 两个页面各用独立键名，配置互不覆盖
  return poolMode ? "crm_pool_columns_config" : "crm_accounts_columns_config";
}

function clampWidth(key: AccountColumnKey, width: number): number {
  const column = accountColumn(key);
  return Math.max(column.minWidth, Math.min(column.maxWidth, Math.round(width)));
}

export function useAccountColumnSettings(poolMode: boolean) {
  const defaults = useMemo(() => defaultSettings(poolMode), [poolMode]);
  const [settings, setSettings] = useState<AccountColumnSetting[]>(defaults);
  const [ready, setReady] = useState(false);
  const key = storageKey(poolMode);

  useEffect(() => {
    let next: AccountColumnSetting[] = defaults;
    try {
      const raw = window.localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          order?: string[];
          visible?: Partial<Record<AccountColumnKey, boolean>>;
          widths?: Partial<Record<AccountColumnKey, number>>;
        };
        const base = new Map(defaults.map((item) => [item.key, item]));
        const ordered: AccountColumnSetting[] = [];
        for (const columnKey of parsed.order ?? []) {
          const item = base.get(columnKey as AccountColumnKey);
          if (item && !ordered.some((entry) => entry.key === item.key)) {
            ordered.push(item);
          }
        }
        for (const item of defaults) {
          if (!ordered.some((entry) => entry.key === item.key)) {
            ordered.push(item);
          }
        }
        next = ordered.map((item) => ({
          key: item.key,
          visible: item.key === "name" ? true : (parsed.visible?.[item.key] ?? item.visible),
          width: clampWidth(item.key, parsed.widths?.[item.key] ?? item.width),
        }));
      }
    } catch {
      // 本机配置损坏时回落默认
    }
    setSettings(next);
    setReady(true);
    // defaults 随 poolMode 固定，不参与依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    if (!ready) {
      return;
    }
    try {
      window.localStorage.setItem(
        key,
        JSON.stringify({
          order: settings.map((item) => item.key),
          visible: Object.fromEntries(settings.map((item) => [item.key, item.visible])),
          widths: Object.fromEntries(settings.map((item) => [item.key, item.width])),
        }),
      );
    } catch {
      // 隐私模式下写入失败不影响使用
    }
  }, [key, ready, settings]);

  return { settings, setSettings, ready, clampWidth };
}
