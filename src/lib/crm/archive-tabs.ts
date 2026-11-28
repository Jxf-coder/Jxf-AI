/**
 * 客户档案详情页的子 Tab 唯一数据源。
 *
 * - 服务端用它校验 `?tab=` 参数并决定只查询哪个页签的数据；
 * - 客户端用它渲染 Tab 导航并生成跳转 URL；
 * - 两端共用同一份列表，避免「URL 合法但客户端没有对应 Tab」导致内容空白。
 */

export interface ArchiveTabDef {
  key: string;
  label: string;
  /** 预留分阶段上线标记；当前所有页签均已上线 */
  stage?: string;
}

export const ARCHIVE_TABS: ArchiveTabDef[] = [
  { key: "profile", label: "档案" },
  { key: "interactions", label: "联系记录" },
  { key: "products", label: "商品信息" },
  { key: "documents", label: "相关文档" },
  { key: "quotes", label: "报价历史" },
  { key: "deals", label: "成交历史" },
  { key: "samples", label: "寄样历史" },
  { key: "shipments", label: "出运历史" },
  { key: "complaints", label: "投诉历史" },
  { key: "banks", label: "银行信息" },
  { key: "insurance", label: "中信保" },
  { key: "history", label: "修改历史" },
];

export const ARCHIVE_TAB_KEYS: ReadonlySet<string> = new Set(ARCHIVE_TABS.map((item) => item.key));

/** URL 参数无效或缺失时统一回落到「档案」 */
export function normalizeArchiveTab(raw: unknown): string {
  return typeof raw === "string" && ARCHIVE_TAB_KEYS.has(raw) ? raw : "profile";
}
