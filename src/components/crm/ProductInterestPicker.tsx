"use client";

import { useMemo } from "react";

import { SearchableSelect, type SearchableSelectOption } from "@/components/ui/searchable-select";

interface ProductInterestPickerProps {
  /** 表单字段名：提交值为逗号分隔的类别名文本（保持后端契约不变） */
  name: string;
  defaultValue?: string;
  /** 候选：产品类别名（类别树顺序）+ 历史值，由服务端下发 */
  options: string[];
  label?: string;
  /**
   * 兼容旧调用点保留的字段：控件规格统一后，表单内与筛选栏共用同一套
   * 36px / 白底 / 描边 / 12px 圆角，取值不再影响外观。
   */
  variant?: "select" | "field";
}

/** 逗号分隔的文本值拆成单值；与 lib/crm/product-interest 的拆分口径保持一致 */
function splitValues(value: string): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const token of value.split(/[,，、;；/]+/)) {
    const name = token.trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      list.push(name);
    }
  }
  return list;
}

/**
 * 「感兴趣产品」下拉多选：内部复用共享 SearchableSelect 的多选模式，
 * 提交格式仍是 `类别A,类别B`，历史文本值作为可移除标签保留。
 */
export function ProductInterestPicker({
  name,
  defaultValue = "",
  options,
  label = "感兴趣产品",
}: ProductInterestPickerProps) {
  const items = useMemo<SearchableSelectOption[]>(
    () => options.map((value) => ({ value, label: value })),
    [options],
  );

  return (
    <div>
      {label ? (
        <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
          {label}
        </span>
      ) : null}
      <SearchableSelect
        multiple
        name={name}
        defaultValues={splitValues(defaultValue)}
        options={items}
        ariaLabel={label}
        searchPlaceholder="搜索产品类别…"
        emptyText="没有匹配的类别"
        emptyOptionsText="还没有产品类别，请先在「产品类别设置」中创建"
      />
    </div>
  );
}
