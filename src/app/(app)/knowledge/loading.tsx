import { SkeletonGroup } from "@/components/ui/skeleton";

/**
 * 知识库页签内容骨架。
 *
 * 左侧目录 / 统计条 / 页签栏在 layout 中常驻，这个 loading 只覆盖右侧页签内容，
 * 因此页签切换时目录与统计条不闪，只显示与真实结构一致的占位条。
 */
export default function KnowledgeTabLoading() {
  return (
    <div className="min-w-0">
      <SkeletonGroup label="页签内容加载中">
        <div className="rounded-2xl border border-hairline bg-white/70 px-4 py-3 shadow-card">
          <div className="h-3.5 w-44 rounded-full bg-black/[0.05]" />
        </div>

        <div className="mt-4 rounded-2xl border border-hairline bg-white/70 p-4 shadow-card sm:p-5">
          <div className="h-4 w-28 rounded-full bg-black/[0.05]" />
          <div className="mt-3 h-3 w-[20rem] max-w-full rounded-full bg-black/[0.04]" />
          <div className="mt-4 h-40 rounded-xl bg-apple-canvas/70" />
        </div>
      </SkeletonGroup>
    </div>
  );
}
