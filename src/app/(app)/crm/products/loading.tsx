import { SkeletonGroup } from "@/components/ui/skeleton";

/** 产品档案加载骨架：与真实页面保持类别树 + 列表两栏结构，避免切换时布局跳动 */
export default function ProductsLoading() {
  return (
    <section className="w-full py-2">
      <SkeletonGroup label="正在加载产品档案">
        <div className="h-7 w-44 rounded-full bg-black/[0.06]" />
        <div className="mt-3 h-3 w-80 max-w-full rounded-full bg-black/[0.04]" />
        <div className="mt-5 grid gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
          <div className="h-64 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
            <div className="mb-3 h-3 w-20 rounded-full bg-black/[0.06]" />
            <div className="space-y-2.5">
              {Array.from({ length: 7 }).map((_, index) => (
                <div key={index} className="h-3 rounded-full bg-black/[0.05]" style={{ width: `${88 - index * 6}%` }} />
              ))}
            </div>
          </div>
          <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
            <div className="h-9 w-full rounded-xl bg-apple-canvas" />
            <div className="mt-4 grid grid-cols-6 gap-4 border-b border-black/[0.05] pb-3">
              {Array.from({ length: 6 }).map((_, index) => (
                <span key={index} className="h-2.5 rounded-full bg-black/[0.06]" />
              ))}
            </div>
            <div className="divide-y divide-black/[0.04]">
              {Array.from({ length: 8 }).map((_, row) => (
                <div key={row} className="grid grid-cols-6 items-center gap-4 py-3.5">
                  {Array.from({ length: 6 }).map((_, col) => (
                    <span key={col} className="h-3 rounded-full bg-black/[0.05]" />
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
      </SkeletonGroup>
    </section>
  );
}
