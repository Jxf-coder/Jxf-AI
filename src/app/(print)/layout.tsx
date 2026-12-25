import type { ReactNode } from "react";

/** 打印视图专用布局：不挂载工作台侧边栏与导航，保证打印/导出 PDF 只包含报价单本身 */
export default function PrintLayout({ children }: { children: ReactNode }) {
  // 屏幕上窄视口时文档按 A4 固定列宽排版，由容器内部横向滚动，避免整页出现横向溢出；
  // 打印介质下恢复可见溢出，保证分页与纸宽由浏览器打印设置决定。
  return (
    <div className="min-h-screen overflow-x-auto bg-white print:overflow-visible">
      {/*
        打印边距与页眉页脚由各单据页自己的 @page 规则控制：
        浏览器自带的页眉（站点名）与页脚（电子档 URL）不再输出，
        改为每页显示公司信息与 Page X of Y 页码。
      */}
      <style>{`@media print { @page { size: A4; } }`}</style>
      {children}
    </div>
  );
}
