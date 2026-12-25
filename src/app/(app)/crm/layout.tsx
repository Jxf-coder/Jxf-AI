import type { ReactNode } from "react";

/**
 * 外贸CRM 板块外壳：板块导航已上移到全局顶栏（Shell 内渲染），
 * 这里只保留页面内容容器。
 */
export default function CrmLayout({ children }: { children: ReactNode }) {
  return <div className="w-full">{children}</div>;
}
