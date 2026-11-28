"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { tabActive, tabBar, tabIdle } from "@/components/knowledge/tokens";

import { DEFAULT_TAB, KNOWLEDGE_TABS, isKnowledgeTab, type KnowledgeTab } from "./tab-defs";

interface TabNavProps {
  /** 右上角角标：待处理数量，0 / undefined 不显示 */
  counts?: Partial<Record<KnowledgeTab, number>>;
}

/**
 * Tab 导航：状态全部由 URL 承载，刷新与分享不丢。
 * 该组件挂在知识库持久布局里，自己从 URL 读取当前页签，
 * 切换页签时只重渲染页签内容，不再触发左侧目录与统计条的重新查询。
 */
export function TabNav({ counts }: TabNavProps) {
  const searchParams = useSearchParams();
  const raw = searchParams.get("tab") ?? undefined;
  const active: KnowledgeTab = isKnowledgeTab(raw) ? raw : DEFAULT_TAB;

  return (
    <nav className={`${tabBar} mb-4`} aria-label="知识库视图">
      {KNOWLEDGE_TABS.map((tab) => {
        const isActive = tab.key === active;
        const count = counts?.[tab.key];
        return (
          <Link
            key={tab.key}
            href={`/knowledge?tab=${tab.key}`}
            scroll={false}
            aria-current={isActive ? "page" : undefined}
            className={isActive ? tabActive : tabIdle}
          >
            {tab.label}
            {count ? (
              <span
                className={`ml-1.5 rounded-full px-1.5 text-[11px] font-semibold ${
                  isActive ? "bg-white/80 text-apple-blue" : "bg-amber-50 text-amber-600"
                }`}
              >
                {count}
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
