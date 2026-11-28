"use client";

import { useEffect, useMemo, useState } from "react";

/**
 * 列表列配置共享 Hook：读取 / 持久化显示、顺序与宽度。
 *
 * 存储契约由调用方传入的 storageKey 决定（各页面保持自己的键名），
 * 数据形状固定为 { order, visible, widths }，与既有 6 个页面完全一致。
 * 必显列在读取时强制 visible=true；宽度按列定义的 min/max 夹取。
 */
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

export function useColumnSettings<K extends string>(storageKey: string, columns: ColumnDef<K>[]) {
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
