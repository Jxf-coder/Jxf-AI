import type { ReactNode } from "react";

import { cardSurface } from "@/components/knowledge/tokens";

/**
 * 邮件中心双栏结构容器：只负责外层卡片、左右两栏的响应式栅格与滚动区域。
 *
 * 列表区与阅读区的数据、状态、选择态、列宽、分页与回调仍由 MailCenterClient 持有，
 * 通过 `list` / `detail` 两个插槽传入，这里不做任何业务渲染或状态管理。
 */
export function MailSplitLayout({ list, detail }: { list: ReactNode; detail: ReactNode }) {
  return (
    <div className={`min-w-0 overflow-hidden ${cardSurface} lg:grid lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]`}>
      <section className="flex min-w-0 flex-col lg:min-h-0 lg:border-r lg:border-black/[0.05]">
        {list}
      </section>
      <section className="flex min-w-0 flex-col lg:min-h-0 lg:max-h-[732px]" aria-label="邮件正文">
        {detail}
      </section>
    </div>
  );
}
