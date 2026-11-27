import { SkeletonGroup } from "@/components/ui/skeleton";

/** 产品类别加载骨架：左侧类别树 + 右侧同级列表 */
export default function ProductCategoriesLoading() {
  return (
    <section className="w-full py-2">
      <SkeletonGroup label="正在加载产品类别">
        <div className="h-7 w-44 rounded-full bg-black/[0.06]" />
        <div className="mt-3 h-3 w-80 max-w-full rounded-full bg-black/[0.04]" />
        <div className="mt-5 grid gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
          <div className="h-64 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
            <div className="mb-3 h-3 w-16 rounded-full bg-black/[0.06]" />
            <div className="space-y-2.5">
              {Array.from({ length: 8 }).map((_, index) => (
                <div key={index} className="h-3 rounded-full bg-black/[0.05]" style={{ width: `${92 - index * 7}%` }} />
              ))}
            </div>
          </div>
          <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
            <div className="mb-3 h-3 w-32 rounded-full bg-black/[0.06]" />
            <div className="grid grid-cols-5 gap-4 border-b border-black/[0.05] pb-3">
              {Array.from({ length: 5 }).map((_, index) => (
                <span key={index} className="h-2.5 rounded-full bg-black/[0.06]" />
              ))}
            </div>
            <div className="divide-y divide-black/[0.04]">
              {Array.from({ length: 8 }).map((_, row) => (
                <div key={row} className="grid grid-cols-5 items-center gap-4 py-3.5">
                  {Array.from({ length: 5 }).map((_, col) => (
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
