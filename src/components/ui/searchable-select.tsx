"use client";

import { useMemo, useState } from "react";
import { createPortal } from "react-dom";

import { CheckIcon, ChevronIcon, CloseIcon } from "@/components/ui/icons";
import { useComboboxPanel } from "@/components/ui/use-combobox-panel";

export interface SearchableSelectOption {
  value: string;
  label: string;
  /** 追加检索词（英文名、ISO 代码等），命中后同样显示该选项 */
  keywords?: string[];
}

interface SearchableSelectBaseProps {
  options: readonly SearchableSelectOption[];
  label?: string;
  /** 触发器无障碍名称；未传时依次回落到 label / placeholder */
  ariaLabel?: string;
  placeholder?: string;
  emptyText?: string;
  /** 候选本身为空时的提示，与「过滤后无结果」区分 */
  emptyOptionsText?: string;
  searchPlaceholder?: string;
  className?: string;
  disabled?: boolean;
  /** 远程检索回调：传入后输入变化会回调关键词，由调用方替换 options */
  onSearchChange?: (keyword: string) => void;
  /** 远程检索中：浮层顶部显示加载提示 */
  loading?: boolean;
  /** 是否在本地再过滤一次；远程模式通常传 false，避免对服务端结果二次裁剪 */
  filterLocally?: boolean;
  /**
   * 兼容旧调用点保留的字段：控件规格统一（36px / 白底 / 描边 / 12px 圆角）后
   * 三种外观已合并为同一实现，取值不再影响尺寸与配色。
   */
  variant?: "field" | "select" | "filter";
}

interface SearchableSelectSingleProps extends SearchableSelectBaseProps {
  multiple?: false;
  /** 受控值；不传时使用内部状态（配合 defaultValue） */
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** 表单字段名：选中值写进隐藏 input，随 <form> 一起提交 */
  name?: string;
  /** 第一项「全部 / 未指定」文案；传入时等同于允许清空 */
  emptyOptionLabel?: string;
}

interface SearchableSelectMultipleProps extends SearchableSelectBaseProps {
  multiple: true;
  /** 多选初值；勾选状态由组件内部维护 */
  defaultValues?: readonly string[];
  onValuesChange?: (values: string[]) => void;
  /** 表单字段名：以逗号拼接写进隐藏 input */
  name?: string;
  /** 触发器内最多展示的标签数，超出以 +N 折叠 */
  maxChips?: number;
  /** 浮层底部显示「已选 N 项 / 清空」 */
  showSelectionFooter?: boolean;
}

export type SearchableSelectProps = SearchableSelectSingleProps | SearchableSelectMultipleProps;

/** 触发器统一走 .ui-control：与全站输入/下拉同高、同底色、同描边 */
const TRIGGER_BASE = "ui-control ui-select-trigger flex w-full items-center text-left";

const CHEVRON_CLASS =
  "pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)] transition-transform";

/**
 * 可搜索下拉（Combobox）：单选与多选共用同一套触发器、portal 浮层与检索交互。
 *
 * 单选用于「国家 / 地区」等字段；多选用于「感兴趣产品」，选中值以逗号拼接入隐藏 input，
 * 触发器内以紧凑标签展示并可单独移除。浮层内按 Esc 只关闭浮层，不触达外层弹窗的 Esc。
 */
export function SearchableSelect(props: SearchableSelectProps) {
  const {
    options,
    label,
    ariaLabel,
    placeholder = "请选择",
    emptyText = "没有匹配的选项",
    emptyOptionsText = "暂无可选项",
    searchPlaceholder = "搜索…",
    className,
    disabled = false,
    loading = false,
    filterLocally = true,
  } = props;
  const multiple = props.multiple === true;
  const accessibleName = ariaLabel ?? label ?? placeholder;

  const [inner, setInner] = useState(props.multiple ? "" : (props.defaultValue ?? ""));
  const [innerValues, setInnerValues] = useState<string[]>(() =>
    props.multiple ? [...(props.defaultValues ?? [])] : [],
  );
  const [keyword, setKeyword] = useState("");
  const {
    open,
    setOpen,
    openPanel: openPanelBase,
    position,
    triggerRef,
    panelRef,
  } = useComboboxPanel();

  const current = multiple ? "" : (props.value ?? inner);
  const values = multiple ? innerValues : [];
  const maxChips = props.multiple ? (props.maxChips ?? 2) : 0;
  const showSelectionFooter = !props.multiple || props.showSelectionFooter !== false;

  const selected = useMemo(
    () =>
      multiple
        ? null
        : (options.find((option) => option.value === current) ??
          // 历史值可能是中文名称（旧档案直接存 label）：显示上认作同一项，提交值保持不变
          options.find((option) => option.label === current) ??
          null),
    [multiple, options, current],
  );

  const optionValues = useMemo(() => new Set(options.map((option) => option.value)), [options]);

  const filtered = useMemo(() => {
    if (!filterLocally) {
      return options;
    }
    const query = keyword.trim().toLowerCase();
    if (!query) {
      return options;
    }
    return options.filter((option) => {
      if (option.label.toLowerCase().includes(query)) {
        return true;
      }
      if (option.value.toLowerCase().includes(query)) {
        return true;
      }
      return (option.keywords ?? []).some((word) => word.toLowerCase().includes(query));
    });
  }, [options, keyword, filterLocally]);

  function setValues(next: string[]) {
    setInnerValues(next);
    if (props.multiple) {
      props.onValuesChange?.(next);
    }
  }

  function toggleValue(value: string) {
    setValues(
      innerValues.includes(value)
        ? innerValues.filter((item) => item !== value)
        : [...innerValues, value],
    );
  }

  function choose(next: string) {
    if (props.multiple) {
      toggleValue(next);
      return;
    }
    if (props.value === undefined) {
      setInner(next);
    }
    props.onValueChange?.(next);
    setOpen(false);
    // 选中后焦点回到触发器，键盘用户可继续操作
    triggerRef.current?.focus();
  }

  function openPanel() {
    setKeyword("");
    props.onSearchChange?.("");
    openPanelBase();
  }

  const overlay =
    open && position && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={panelRef}
            role="listbox"
            aria-multiselectable={multiple ? "true" : undefined}
            aria-label={accessibleName}
            style={{
              position: "fixed",
              left: position.left,
              width: position.width,
              top: position.top,
              bottom: position.bottom,
            }}
            className="z-popover flex max-h-[300px] flex-col overflow-hidden rounded-xl bg-white p-1 shadow-[0_2px_8px_rgba(0,0,0,0.10),0_30px_80px_rgba(0,0,0,0.24)] ring-1 ring-black/[0.06]"
          >
            <div className="p-1">
              <input
                value={keyword}
                onChange={(event) => {
                  const next = event.target.value;
                  setKeyword(next);
                  props.onSearchChange?.(next);
                }}
                maxLength={40}
                autoFocus
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                className="ui-control ui-control-sm w-full"
              />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {!multiple && props.emptyOptionLabel ? (
                <button
                  type="button"
                  role="option"
                  aria-selected={current === ""}
                  onClick={() => choose("")}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] text-zinc-500 transition-colors hover:bg-black/[0.04]"
                >
                  <span className="w-[15px] shrink-0" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{props.emptyOptionLabel}</span>
                </button>
              ) : null}
              {loading ? (
                <p className="px-2 py-2 text-[11.5px] text-zinc-400">正在搜索…</p>
              ) : null}
              {filtered.length === 0 ? (
                loading ? null : (
                  <p className="px-2 py-3 text-[11.5px] text-zinc-400">
                    {options.length === 0 ? emptyOptionsText : emptyText}
                  </p>
                )
              ) : (
                filtered.map((option) => {
                  const checked = multiple ? values.includes(option.value) : option.value === current;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="option"
                      aria-selected={checked}
                      onClick={() => choose(option.value)}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] text-zinc-800 transition-colors hover:bg-black/[0.04]"
                    >
                      {multiple ? (
                        <span
                          className={`flex h-[15px] w-[15px] shrink-0 items-center justify-center rounded border transition-colors ${
                            checked
                              ? "border-apple-blue bg-apple-blue text-white"
                              : "border-black/[0.18] bg-white"
                          }`}
                          aria-hidden
                        >
                          {checked ? <CheckIcon size={10} /> : null}
                        </span>
                      ) : (
                        <span
                          className="flex w-[15px] shrink-0 items-center justify-center text-apple-blue"
                          aria-hidden
                        >
                          {checked ? <CheckIcon size={12} /> : null}
                        </span>
                      )}
                      <span className="min-w-0 flex-1 truncate" title={option.label}>
                        {option.label}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
            {multiple && showSelectionFooter && values.length > 0 ? (
              <div className="mt-1 flex items-center justify-between border-t border-black/[0.05] px-2 py-1.5">
                <span className="text-[11px] tabular-nums text-zinc-400">已选 {values.length} 项</span>
                <button
                  type="button"
                  onClick={() => setValues([])}
                  className="rounded-md px-1.5 py-0.5 text-[11px] text-zinc-500 transition-colors hover:text-zinc-900"
                >
                  清空
                </button>
              </div>
            ) : null}
          </div>,
          document.body,
        )
      : null;

  const displayLabel = selected?.label ?? (current ? `${current}（历史值）` : "");
  const compactChips = values.slice(0, maxChips);
  const moreCount = values.length - compactChips.length;
  const triggerTitle = multiple
    ? values.length > 0
      ? values.join("、")
      : placeholder
    : displayLabel || placeholder;
  // 触发器无障碍名称带上当前值：屏幕阅读器不再停留在初始占位文案
  const triggerAriaLabel = multiple
    ? values.length > 0
      ? `${accessibleName}，已选 ${values.length} 项：${values.join("、")}`
      : accessibleName
    : displayLabel
      ? `${accessibleName}，当前：${displayLabel}`
      : accessibleName;

  return (
    <div className={className}>
      {overlay}
      {label ? <span className="mb-1.5 block text-[11px] font-medium text-zinc-500">{label}</span> : null}
      {props.name ? (
        <input type="hidden" name={props.name} value={multiple ? values.join(",") : current} />
      ) : null}
      <div className="relative w-full">
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          onClick={() => (open ? setOpen(false) : openPanel())}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={triggerAriaLabel}
          title={triggerTitle}
          className={`${TRIGGER_BASE} ${multiple ? "h-auto min-h-[var(--control-h)] gap-1 py-1" : ""} ${
            open ? "!border-apple-blue/45" : ""
          } ${disabled ? "cursor-not-allowed" : ""}`}
        >
          {multiple ? (
            values.length === 0 ? (
              <span className="truncate text-zinc-400">{placeholder}</span>
            ) : (
              <span className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
                {compactChips.map((value) => (
                  <span
                    key={value}
                    className={`inline-flex h-[1.125rem] max-w-[7rem] shrink-0 items-center gap-0.5 rounded-full bg-apple-canvas px-1.5 text-[0.75rem] leading-none ring-1 ring-black/[0.04] ${
                      optionValues.has(value) ? "text-zinc-700" : "text-zinc-500"
                    }`}
                    title={optionValues.has(value) ? value : `${value}（历史值）`}
                  >
                    <span className="truncate">{value}</span>
                    <span
                      role="button"
                      tabIndex={-1}
                      aria-label={`移除 ${value}`}
                      title={`移除 ${value}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        setValues(values.filter((item) => item !== value));
                      }}
                      className="shrink-0 opacity-45 transition-opacity hover:opacity-90"
                    >
                      <CloseIcon size={10} />
                    </span>
                  </span>
                ))}
                {moreCount > 0 ? (
                  <span className="shrink-0 rounded-full bg-apple-canvas px-1.5 text-[0.75rem] leading-[1.125rem] tabular-nums text-zinc-500 ring-1 ring-black/[0.04]">
                    +{moreCount}
                  </span>
                ) : null}
              </span>
            )
          ) : (
            <span className={`min-w-0 flex-1 truncate ${displayLabel ? "text-zinc-900" : "text-zinc-400"}`}>
              {displayLabel || placeholder}
            </span>
          )}
        </button>
        <ChevronIcon size={14} className={`${CHEVRON_CLASS} ${open ? "rotate-180" : ""}`} />
      </div>
    </div>
  );
}
