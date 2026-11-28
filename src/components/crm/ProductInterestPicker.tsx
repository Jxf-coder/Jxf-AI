"use client";

import { useMemo, useState } from "react";
import { createPortal } from "react-dom";

import { CheckIcon, ChevronIcon, CloseIcon } from "@/components/ui/icons";
import { useComboboxPanel } from "@/components/ui/use-combobox-panel";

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
 * 「感兴趣产品」下拉多选。
 *
 * 外观与普通下拉框一致（同高、同底色、同圆角、右侧箭头），未选时显示「请选择」；
 * 选中后在框内以紧凑标签展示（最多 2 个 + 计数），可单独移除或一键清空；
 * 点击展开浮层进行勾选。选中结果写进隐藏 input，提交格式仍是 `类别A,类别B`。
 */
export function ProductInterestPicker({
  name,
  defaultValue = "",
  options,
  label = "感兴趣产品",
}: ProductInterestPickerProps) {
  const [selected, setSelected] = useState<string[]>(() => splitValues(defaultValue));
  const [keyword, setKeyword] = useState("");
  const {
    open,
    setOpen,
    openPanel: openPanelBase,
    position,
    triggerRef,
    panelRef,
  } = useComboboxPanel({ minWidth: 220 });

  const optionSet = useMemo(() => new Set(options), [options]);
  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    if (query.length === 0) {
      return options;
    }
    return options.filter((option) => option.toLowerCase().includes(query));
  }, [options, keyword]);

  function toggle(value: string) {
    setSelected((current) =>
      current.includes(value) ? current.filter((item) => item !== value) : [...current, value],
    );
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
            aria-multiselectable="true"
            aria-label={label}
            style={{
              position: "fixed",
              left: position.left,
              width: position.width,
              top: position.top,
              bottom: position.bottom,
              zIndex: 100,
            }}
            className="flex max-h-[280px] flex-col overflow-hidden rounded-xl bg-white p-1 shadow-[0_2px_8px_rgba(0,0,0,0.10),0_30px_80px_rgba(0,0,0,0.24)] ring-1 ring-black/[0.06]"
          >
            <div className="p-1">
              <input
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                maxLength={40}
                autoFocus
                placeholder="搜索产品类别…"
                aria-label="搜索产品类别"
                className="ui-control ui-control-sm w-full"
              />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {filtered.length === 0 ? (
                <p className="px-2 py-3 text-[11.5px] text-zinc-400">
                  {options.length === 0
                    ? "还没有产品类别，请先在「产品类别设置」中创建"
                    : "没有匹配的类别"}
                </p>
              ) : (
                filtered.map((option) => {
                  const checked = selected.includes(option);
                  return (
                    <button
                      key={option}
                      type="button"
                      role="option"
                      aria-selected={checked}
                      onClick={() => toggle(option)}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] text-zinc-800 transition-colors hover:bg-black/[0.04]"
                    >
                      <span
                        className={`flex h-[15px] w-[15px] shrink-0 items-center justify-center rounded-[4px] border transition-colors ${
                          checked
                            ? "border-apple-blue bg-apple-blue text-white"
                            : "border-black/[0.18] bg-white"
                        }`}
                        aria-hidden
                      >
                        {checked ? <CheckIcon size={10} /> : null}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{option}</span>
                    </button>
                  );
                })
              )}
            </div>
            {selected.length > 0 ? (
              <div className="mt-1 flex items-center justify-between border-t border-black/[0.05] px-2 py-1.5">
                <span className="text-[11px] tabular-nums text-zinc-400">
                  已选 {selected.length} 项
                </span>
                <button
                  type="button"
                  onClick={() => setSelected([])}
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

  const compactChips = selected.slice(0, 2);
  const moreCount = selected.length - compactChips.length;

  /**
   * 触发器与全站控件同源（36px 高 / 白底 / #e8e8e8 描边 / 12px 圆角）：
   * 多选时按标签实际高度自动长高，未选时与相邻下拉框完全等高。
   */
  const TRIGGER_BASE =
    "ui-control ui-select-trigger flex h-auto min-h-[var(--control-h)] w-full items-center gap-1 py-1 text-left";

  return (
    <div>
      {overlay}
      {label ? <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-zinc-500">{label}</span> : null}
      <input type="hidden" name={name} value={selected.join(",")} />

      <div className="relative">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => (open ? setOpen(false) : openPanel())}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={label}
          title={selected.length > 0 ? selected.join("、") : "请选择"}
          className={`${TRIGGER_BASE} ${open ? "!border-apple-blue/45" : ""}`}
        >
          {selected.length === 0 ? (
            <span className="truncate text-zinc-400">请选择</span>
          ) : (
            <span className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
              {compactChips.map((value) => (
                <span
                  key={value}
                  className={`inline-flex h-[1.125rem] max-w-[7rem] shrink-0 items-center gap-0.5 rounded-full bg-apple-canvas px-1.5 text-[0.75rem] leading-none ring-1 ring-black/[0.04] ${
                    optionSet.has(value) ? "text-zinc-700" : "text-zinc-500"
                  }`}
                  title={optionSet.has(value) ? value : `${value}（历史值）`}
                >
                  <span className="truncate">{value}</span>
                  <span
                    role="button"
                    tabIndex={-1}
                    aria-label={`移除 ${value}`}
                    title={`移除 ${value}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggle(value);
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
          )}
        </button>

        <ChevronIcon
          size={14}
          className={`pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)] transition-transform ${
            open ? "rotate-180" : ""
          }`}
        />
      </div>
    </div>
  );
}
