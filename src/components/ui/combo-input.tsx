"use client";

import { useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { ChevronIcon } from "@/components/ui/icons";
import { useComboboxPanel } from "@/components/ui/use-combobox-panel";

export interface ComboInputOption {
  value: string;
  label: string;
}

interface ComboInputProps {
  value: string;
  onValueChange: (value: string) => void;
  options: readonly ComboInputOption[];
  ariaLabel: string;
  placeholder?: string;
  disabled?: boolean;
  maxLength?: number;
  /** 校验高亮（对外字段含中文时使用） */
  invalid?: boolean;
  /** 滚动定位用的字段标识，聚焦时由外层校验逻辑使用 */
  outwardField?: string;
}

/**
 * 可输入下拉：输入框本身即检索框，既可从选项里选，也可直接敲自定义值。
 *
 * 与 SearchableSelect 的差异：选中值不要求命中 options，输入什么就提交什么，
 * 用于「付款方式」「目的港」这类字典给建议、但允许人工补充的字段。
 */
export function ComboInput({
  value,
  onValueChange,
  options,
  ariaLabel,
  placeholder = "请选择或直接输入",
  disabled = false,
  maxLength,
  invalid = false,
  outwardField,
}: ComboInputProps) {
  const { open, setOpen, openPanel, position, triggerRef, panelRef } =
    useComboboxPanel<HTMLInputElement>();
  const [keyword, setKeyword] = useState("");
  /** 选中选项后焦点回到输入框时不要立刻重新展开浮层 */
  const justChoseRef = useRef(false);

  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    if (!query) {
      return options;
    }
    return options.filter(
      (option) =>
        option.label.toLowerCase().includes(query) || option.value.toLowerCase().includes(query),
    );
  }, [options, keyword]);

  function choose(next: string) {
    onValueChange(next);
    setOpen(false);
    justChoseRef.current = true;
    triggerRef.current?.focus();
    window.setTimeout(() => {
      justChoseRef.current = false;
    }, 0);
  }

  const overlay =
    open && position && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={panelRef}
            role="listbox"
            aria-label={ariaLabel}
            style={{
              position: "fixed",
              left: position.left,
              width: Math.max(position.width, 240),
              top: position.top,
              bottom: position.bottom,
            }}
            className="z-popover flex max-h-[300px] flex-col overflow-hidden rounded-xl bg-white p-1 shadow-[0_2px_8px_rgba(0,0,0,0.10),0_30px_80px_rgba(0,0,0,0.24)] ring-1 ring-black/[0.06]"
          >
            <div className="min-h-0 flex-1 overflow-y-auto">
              {filtered.length === 0 ? (
                <p className="px-2 py-3 text-[11.5px] text-zinc-400">
                  无可选建议，可直接输入自定义内容
                </p>
              ) : (
                filtered.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="option"
                    aria-selected={option.value === value}
                    onClick={() => choose(option.value)}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] text-zinc-800 transition-colors hover:bg-black/[0.04]"
                  >
                    <span className="min-w-0 flex-1 truncate" title={option.label}>
                      {option.label}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <div className="relative w-full">
      {overlay}
      <input
        ref={triggerRef}
        className={`ui-control w-full pr-8 ${
          invalid ? "!border-rose-400 !bg-rose-50/60 ring-2 ring-rose-300/60" : ""
        }`}
        data-outward-field={outwardField}
        aria-label={ariaLabel}
        autoComplete="off"
        maxLength={maxLength}
        disabled={disabled}
        placeholder={placeholder}
        value={value}
        onChange={(event) => {
          const next = event.target.value;
          onValueChange(next);
          setKeyword(next);
          if (!open) {
            openPanel();
          }
        }}
        onFocus={() => {
          if (justChoseRef.current) {
            return;
          }
          setKeyword("");
          openPanel();
        }}
      />
      <ChevronIcon
        size={14}
        className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]"
      />
    </div>
  );
}
