/**
 * 知识库页签定义（服务端与客户端共用，不含任何 "use client" 依赖）。
 * 新增页签时必须同时在这里声明，并在 page.tsx 的分支里落地对应内容。
 */
export const KNOWLEDGE_TABS = [
  { key: "cards", label: "知识卡" },
  { key: "scout", label: "巡读上传" },
  { key: "meta", label: "条目四字段" },
  { key: "gaps", label: "缺口" },
  { key: "qa", label: "问答来源" },
  { key: "regression", label: "回归题" },
  { key: "routes", label: "路由纠偏" },
  { key: "jobs", label: "沉淀任务" },
] as const;

export type KnowledgeTab = (typeof KNOWLEDGE_TABS)[number]["key"];

export const DEFAULT_TAB: KnowledgeTab = "scout";

export function isKnowledgeTab(value: string | undefined): value is KnowledgeTab {
  return KNOWLEDGE_TABS.some((tab) => tab.key === value);
}
