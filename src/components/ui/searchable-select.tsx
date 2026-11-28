"use client";

import { useMemo, useState } from "react";
import { createPortal } from "react-dom";

import { CheckIcon, ChevronIcon } from "@/components/ui/icons";
import { useComboboxPanel } from "@/components/ui/use-combobox-panel";

export interface SearchableSelectOption {
  value: string;
  label: string;
  /** 追加检索词（英文名、ISO 代码等），命中后同样显示该选项 */
  keywords?: string[];
}

export interface SearchableSelectProps {
  options: readonly SearchableSelectOption[];
  /** 受控值；不传时使用内部状态（配合 defaultValue） */
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** 表单字段名：选中值写进隐藏 input，随 <form> 一起提交 */
  name?: string;
  label?: string;
  placeholder?: string;
  emptyText?: string;
  searchPlaceholder?: string;
  /** 第一项「全部 / 未指定」文案；传入时等同于允许清空 */
  emptyOptionLabel?: string;
  /**
   * 兼容旧调用点保留的字段：控件规格统一（36px / 白底 / 描边 / 12px 圆角）后
   * 三种外观已合并为同一实现，取值不再影响尺寸与配色。
   */
  variant?: "field" | "select" | "filter";
  className?: string;
  disabled?: boolean;
}

/** 触发器统一走 .ui-control：与全站输入/下拉同高、同底色、同描边 */
const TRIGGER_BASE = "ui-control ui-select-trigger flex w-full items-center text-left";

const CHEVRON_CLASS =
  "pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)] transition-transform";

/**
 * 可搜索单选下拉（Combobox）。
 *
 * 交互与 ProductInterestPicker 保持一致：触发器与普通输入框同高，点击弹出 portal 浮层，
 * 浮层内可输入关键字过滤，按 Esc 只关闭浮层、不触达外层弹窗的 Esc 关闭。
 * 单选后立即回填并收起，表单场景通过隐藏 input 提交。
 */
export function SearchableSelect({
  options,
  value,
  defaultValue = "",
  onValueChange,
  name,
  label,
  placeholder = "请选择",
  emptyText = "没有匹配的选项",
  searchPlaceholder = "搜索…",
  emptyOptionLabel,
  className,
  disabled = false,
}: SearchableSelectProps) {
  const [inner, setInner] = useState(defaultValue);
  const controlled = value !== undefined;
  const current = controlled ? value : inner;

  const [keyword, setKeyword] = useState("");
  const {
    open,
    setOpen,
    openPanel: openPanelBase,
    position,
    triggerRef,
    panelRef,
  } = useComboboxPanel();

  const selected = useMemo(
    () =>
      options.find((option) => option.value === current) ??
      // 历史值可能是中文名称（旧档案直接存 label）：显示上认作同一项，提交值保持不变
      options.find((option) => option.label === current) ??
      null,
    [options, current],
  );

  const filtered = useMemo(() => {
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
  }, [options, keyword]);

  function choose(next: string) {
    if (!controlled) {
      setInner(next);
    }
    onValueChange?.(next);
    setOpen(false);
  }

  function openPanel() {
    setKeyword("");
    openPanelBase();
  }

  const overlay =
    open && position && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={panelRef}
            role="listbox"
            aria-label={label ?? placeholder}
            style={{
              position: "fixed",
              left: position.left,
              width: position.width,
              top: position.top,
              bottom: position.bottom,
              zIndex: 100,
            }}
            className="flex max-h-[300px] flex-col overflow-hidden rounded-xl bg-white p-1 shadow-[0_2px_8px_rgba(0,0,0,0.10),0_30px_80px_rgba(0,0,0,0.24)] ring-1 ring-black/[0.06]"
          >
            <div className="p-1">
              <input
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                maxLength={40}
                autoFocus
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                className="ui-control ui-control-sm w-full"
              />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {emptyOptionLabel ? (
                <button
                  type="button"
                  role="option"
                  aria-selected={current === ""}
                  onClick={() => choose("")}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] text-zinc-500 transition-colors hover:bg-black/[0.04]"
                >
                  <span className="w-[15px] shrink-0" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{emptyOptionLabel}</span>
                </button>
              ) : null}
              {filtered.length === 0 ? (
                <p className="px-2 py-3 text-[11.5px] text-zinc-400">
                  {options.length === 0 ? "暂无可选项" : emptyText}
                </p>
              ) : (
                filtered.map((option) => {
                  const checked = option.value === current;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="option"
                      aria-selected={checked}
                      onClick={() => choose(option.value)}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] text-zinc-800 transition-colors hover:bg-black/[0.04]"
                    >
                      <span className="flex w-[15px] shrink-0 items-center justify-center text-apple-blue" aria-hidden>
                        {checked ? <CheckIcon size={12} /> : null}
                      </span>
                      <span className="min-w-0 flex-1 truncate" title={option.label}>
                        {option.label}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          document.body,
        )
      : null;

  const displayLabel = selected?.label ?? (current ? `${current}（历史值）` : "");

  return (
    <div className={className}>
      {overlay}
      {label ? <span className="mb-1.5 block text-[11px] font-medium text-zinc-500">{label}</span> : null}
      {name ? <input type="hidden" name={name} value={current} /> : null}
      <div className="relative w-full">
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          onClick={() => (open ? setOpen(false) : openPanel())}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={label ?? placeholder}
          title={displayLabel || placeholder}
          className={`${TRIGGER_BASE} ${open ? "!border-apple-blue/45" : ""} ${
            disabled ? "cursor-not-allowed" : ""
          }`}
        >
          <span className={`min-w-0 flex-1 truncate ${displayLabel ? "text-zinc-900" : "text-zinc-400"}`}>
            {displayLabel || placeholder}
          </span>
        </button>
        <ChevronIcon
          size={14}
          className={`${CHEVRON_CLASS} ${open ? "rotate-180" : ""}`}
        />
      </div>
    </div>
  );
}
