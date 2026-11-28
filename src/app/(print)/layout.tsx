import type { ReactNode } from "react";

/** 打印视图专用布局：不挂载工作台侧边栏与导航，保证打印/导出 PDF 只包含报价单本身 */
export default function PrintLayout({ children }: { children: ReactNode }) {
  // 屏幕上窄视口时文档按 A4 固定列宽排版，由容器内部横向滚动，避免整页出现横向溢出；
  // 打印介质下恢复可见溢出，保证分页与纸宽由浏览器打印设置决定。
  return <div className="min-h-screen overflow-x-auto bg-white print:overflow-visible">{children}</div>;
}
