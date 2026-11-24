import type { ReactNode } from "react";

/** 打印视图专用布局：不挂载工作台侧边栏与导航，保证打印/导出 PDF 只包含报价单本身 */
export default function PrintLayout({ children }: { children: ReactNode }) {
  return <div className="min-h-screen bg-white">{children}</div>;
}
