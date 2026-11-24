"use client";

import { useEffect, useState } from "react";

import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";

import { btnBlue, btnGhost } from "@/components/knowledge/tokens";
import { Modal } from "@/components/ui/modal";

export interface ColumnSettingItem<K extends string = string> {
  key: K;
  visible: boolean;
  width: number;
}

export interface ColumnSettingDef<K extends string = string> {
  key: K;
  label: string;
  minWidth: number;
  maxWidth: number;
  required?: boolean;
}

/**
 * 通用的列显示设置弹窗：客户查询、公共池与客户档案管理各自传入自己的列定义，
 * 弹窗内部只维护草稿，点「确定」才回写所属页面的独立状态。
 *
 * 支持拖动行调整顺序、上下移动按钮、勾选显示与自定义列宽。
 */
export function ColumnSettingsModal<K extends string>({
  open,
  columns,
  definitions,
  onClose,
  onConfirm,
}: {
  open: boolean;
  columns: ColumnSettingItem<K>[];
  definitions: ColumnSettingDef<K>[];
  onClose: () => void;
  onConfirm: (next: ColumnSettingItem<K>[]) => void;
}) {
  const [draft, setDraft] = useState<ColumnSettingItem<K>[]>(columns);
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  useEffect(() => {
    if (open) {
      setDraft(columns);
      setDragIndex(null);
    }
    // columns 只在确认或外部调整时变化，打开时同步一次即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const definitionByKey = new Map(definitions.map((item) => [item.key, item]));

  function moveColumn(index: number, target: number) {
    setDraft((current) => {
      if (target < 0 || target >= current.length || target === index) {
        return current;
      }
      const next = [...current];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  }

  const visibleCount = draft.filter((item) => item.visible).length;

  return (
    <Modal
      open={open}
      title="列显示设置"
      description="拖动排序、勾选显示、自定义宽度；配置保存在本机浏览器"
      wide
      onClose={onClose}
      footer={
        <>
          <span className="mr-auto text-[11px] text-zinc-400">
            已显示 {visibleCount} / {draft.length} 列
          </span>
          <button type="button" className={btnGhost} onClick={onClose}>
            取消
          </button>
          <button type="button" className={btnBlue} onClick={() => onConfirm(draft)}>
            确定
          </button>
        </>
      }
    >
      <div className="overflow-hidden rounded-xl border border-black/[0.06]">
        <div className="grid grid-cols-[20px_1fr_56px_104px_84px] items-center gap-2 border-b border-black/[0.05] bg-apple-canvas px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-400">
          <span />
          <span>列名称</span>
          <span className="text-center">显示</span>
          <span className="text-center">宽度</span>
          <span className="text-center">顺序</span>
        </div>
        <ul className="divide-y divide-black/[0.04]">
          {draft.map((setting, index) => {
            const definition = definitionByKey.get(setting.key);
            if (!definition) {
              return null;
            }
            const dragging = dragIndex === index;
            return (
              <li
                key={setting.key}
                draggable
                onDragStart={(event) => {
                  setDragIndex(index);
                  event.dataTransfer.effectAllowed = "move";
                }}
                onDragOver={(event) => {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  if (dragIndex !== null) {
                    moveColumn(dragIndex, index);
                  }
                  setDragIndex(null);
                }}
                onDragEnd={() => setDragIndex(null)}
                className={`grid grid-cols-[20px_1fr_56px_104px_84px] items-center gap-2 px-3 py-2.5 transition-colors ${
                  dragging ? "bg-apple-canvas/70" : ""
                }`}
              >
                <span
                  aria-hidden="true"
                  className="flex cursor-grab items-center justify-center text-zinc-300 active:cursor-grabbing"
                >
                  <GripVertical className="h-3.5 w-3.5" />
                </span>
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-[13px] text-zinc-900">{definition.label}</span>
                  {definition.required ? (
                    <span className="shrink-0 rounded-full bg-black/[0.04] px-1.5 py-0.5 text-[10px] text-zinc-500">
                      必显
                    </span>
                  ) : null}
                </span>
                <span className="flex justify-center">
                  <input
                    type="checkbox"
                    checked={setting.visible}
                    disabled={definition.required}
                    onChange={() =>
                      setDraft((current) =>
                        current.map((item) =>
                          item.key === setting.key ? { ...item, visible: !item.visible } : item,
                        ),
                      )
                    }
                    aria-label={`显示${definition.label}`}
                    className="h-4 w-4 rounded border-zinc-300 accent-apple-blue disabled:opacity-40"
                  />
                </span>
                <span className="flex items-center justify-center gap-1">
                  <input
                    type="number"
                    min={definition.minWidth}
                    max={definition.maxWidth}
                    value={setting.width}
                    onChange={(event) => {
                      if (event.target.value === "") {
                        return;
                      }
                      const value = Number(event.target.value);
                      if (!Number.isFinite(value)) {
                        return;
                      }
                      setDraft((current) =>
                        current.map((item) =>
                          item.key === setting.key
                            ? {
                                ...item,
                                width: Math.max(
                                  definition.minWidth,
                                  Math.min(definition.maxWidth, Math.round(value)),
                                ),
                              }
                            : item,
                        ),
                      );
                    }}
                    aria-label={`${definition.label}列宽`}
                    className="w-16 rounded-lg border-0 bg-apple-canvas px-2 py-1 text-center text-[12px] text-zinc-900 outline-none focus:bg-white focus:ring-2 focus:ring-apple-blue/20"
                  />
                  <span className="text-[10px] text-zinc-400">px</span>
                </span>
                <span className="flex items-center justify-center gap-1">
                  <button
                    type="button"
                    aria-label={`上移${definition.label}`}
                    disabled={index === 0}
                    onClick={() => moveColumn(index, index - 1)}
                    className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-apple-canvas disabled:opacity-30"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={`下移${definition.label}`}
                    disabled={index === draft.length - 1}
                    onClick={() => moveColumn(index, index + 1)}
                    className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-apple-canvas disabled:opacity-30"
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      </div>
      <p className="mt-3 text-[11px] leading-relaxed text-zinc-400">
        提示：拖动左侧手柄可调整顺序；拖动表头分隔线也可以临时调整列宽；确定后会把显示、顺序与宽度一起保存。
      </p>
    </Modal>
  );
}
