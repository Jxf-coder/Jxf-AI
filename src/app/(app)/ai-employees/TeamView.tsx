"use client";

import { EmptyState } from "@/components/knowledge/EmptyState";
import { badge, card, cardDesc, cardHead, cardTitle, meta } from "@/components/knowledge/tokens";
import type { TeamTreeNode } from "@/lib/team/org";

const STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  active: "已上线",
  disabled: "已停用",
};

const STATUS_TONE: Record<string, "muted" | "ok" | "warn"> = {
  draft: "muted",
  active: "ok",
  disabled: "warn",
};

function TreeRow({
  node,
  depth,
  onOpenEmployee,
}: {
  node: TeamTreeNode;
  depth: number;
  onOpenEmployee: (id: string) => void;
}) {
  return (
    <li>
      <button
        type="button"
        className="flex w-full flex-wrap items-center gap-2 rounded-xl px-2 py-2 text-left transition-colors hover:bg-apple-canvas"
        style={{ paddingLeft: `${depth * 16 + 8}px` }}
        onClick={() => onOpenEmployee(node.id)}
      >
        <span className="truncate text-[13px] font-medium text-zinc-800">{node.name}</span>
        <span className={badge(STATUS_TONE[node.status] ?? "muted")}>
          {STATUS_LABEL[node.status] ?? node.status}
        </span>
        {node.departmentName ? (
          <span className="truncate text-[11px] text-zinc-500">{node.departmentName}</span>
        ) : null}
        {node.waitingReviewCount > 0 ? (
          <span className={`${badge("warn")} ml-auto shrink-0`}>
            待验收 {node.waitingReviewCount}
          </span>
        ) : null}
      </button>
      {node.children.length > 0 ? (
        <ul className="list-none p-0">
          {node.children.map((child) => (
            <TreeRow
              key={child.id}
              node={child}
              depth={depth + 1}
              onOpenEmployee={onOpenEmployee}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** 团队视图：只渲染服务端按 RLS 过滤后的树，不做任何权限放大 */
export function TeamView({
  tree,
  onOpenEmployee,
}: {
  tree: TeamTreeNode[];
  onOpenEmployee: (id: string) => void;
}) {
  return (
    <section className={card}>
      <div className={cardHead}>
        <h2 className={cardTitle}>团队视图</h2>
        <span className={meta}>按上级关系展示 · 仅含你可查看的员工</span>
      </div>
      <p className={cardDesc}>
        上级不可见时，该员工会显示为根节点；这里只读，不因上下级关系扩大任何数据范围。
      </p>
      {tree.length === 0 ? (
        <EmptyState>还没有可查看的 AI 员工。</EmptyState>
      ) : (
        <ul className="list-none p-0">
          {tree.map((node) => (
            <TreeRow key={node.id} node={node} depth={0} onOpenEmployee={onOpenEmployee} />
          ))}
        </ul>
      )}
    </section>
  );
}
