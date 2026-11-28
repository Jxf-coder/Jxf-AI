"use client";

import { useMemo } from "react";

import { SearchableSelect } from "@/components/ui/searchable-select";
import { buildCountryOptions } from "@/lib/crm/countries";
import type { CrmDictionaryOption } from "@/lib/crm/dictionary";

interface CountrySelectProps {
  /** customer_region 字典项（编码 rg_<ISO2>） */
  options: readonly CrmDictionaryOption[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** 表单字段名：选中值写进隐藏 input */
  name?: string;
  variant?: "field" | "select" | "filter";
  className?: string;
  placeholder?: string;
  /** 传入后允许清空，如「国家：全部」「未指定」 */
  emptyOptionLabel?: string;
  disabled?: boolean;
}

/**
 * 「国家 / 地区」可搜索下拉。
 *
 * 统一走 customer_region 字典，支持中文名、英文名与 ISO 代码检索；
 * 客户查询 / 公共池筛选栏、新增客户弹窗、档案编辑抽屉共用这一份实现。
 */
export function CountrySelect({
  options,
  value,
  defaultValue,
  onValueChange,
  name,
  variant = "select",
  className,
  placeholder = "请选择国家 / 地区",
  emptyOptionLabel,
  disabled,
}: CountrySelectProps) {
  const countryOptions = useMemo(() => buildCountryOptions(options), [options]);

  return (
    <SearchableSelect
      options={countryOptions}
      value={value}
      defaultValue={defaultValue}
      onValueChange={onValueChange}
      name={name}
      variant={variant}
      className={className}
      placeholder={placeholder}
      emptyOptionLabel={emptyOptionLabel}
      searchPlaceholder="搜索中文 / 英文 / 国家代码"
      emptyText="没有匹配的国家"
      disabled={disabled}
    />
  );
}
