"use client";

import { useMemo, type ReactNode } from "react";

import { ChevronRight } from "lucide-react";

export interface CategoryNode {
  id: string;
  parentId: string | null;
  code: string;
  name: string;
  /** 类别简码，仅类别设置页使用；树只展示名称与代码 */
  shortCode?: string;
  sort: number;
}

/** 产品类别树：所有类别 + 多级节点，选中项高亮 */
export function CategoryTree({
  categories,
  selected,
  onSelect,
  rootLabel = "所有类别",
  showCode = true,
}: {
  categories: CategoryNode[];
  selected: string;
  onSelect: (id: string) => void;
  rootLabel?: string;
  showCode?: boolean;
}) {
  const children = useMemo(() => {
    const map = new Map<string | null, CategoryNode[]>();
    for (const category of categories) {
      const key = category.parentId ?? null;
      const list = map.get(key) ?? [];
      list.push(category);
      map.set(key, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.sort - b.sort || a.code.localeCompare(b.code));
    }
    return map;
  }, [categories]);

  const renderNodes = (parentId: string | null, depth: number): ReactNode => {
    const list = children.get(parentId) ?? [];
    return list.map((category) => {
      const active = selected === category.id;
      const hasChildren = (children.get(category.id) ?? []).length > 0;
      return (
        <div key={category.id} className="flex flex-col gap-0.5">
          <button
            type="button"
            onClick={() => onSelect(category.id)}
            className={`flex h-9 w-full items-center gap-1.5 rounded-lg px-2 text-left text-[12px] transition-colors ${
              active ? "bg-apple-blue-soft font-semibold text-apple-blue" : "text-zinc-600 hover:bg-apple-hover-tint"
            }`}
            style={{ paddingLeft: 8 + depth * 12 }}
          >
            {hasChildren ? <ChevronRight className="h-3 w-3 shrink-0 opacity-60" /> : null}
            <span className="min-w-0 truncate">{category.name}</span>
            {showCode ? (
              <span className="ml-auto shrink-0 text-[10px] text-zinc-400">{category.code}</span>
            ) : null}
          </button>
          {renderNodes(category.id, depth + 1)}
        </div>
      );
    });
  };

  return (
    <div className="flex flex-col gap-0.5">
      <button
        type="button"
        onClick={() => onSelect("")}
        className={`flex h-9 items-center gap-1.5 rounded-lg px-2 text-left text-[12px] transition-colors ${
          !selected ? "bg-apple-blue-soft font-semibold text-apple-blue" : "text-zinc-600 hover:bg-apple-hover-tint"
        }`}
      >
        {rootLabel}
      </button>
      {renderNodes(null, 0)}
    </div>
  );
}
