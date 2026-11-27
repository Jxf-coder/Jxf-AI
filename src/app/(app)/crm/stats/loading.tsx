import { SkeletonGroup } from "@/components/ui/skeleton";

/** 统计页通用加载骨架：页头 + 切换胶囊 + 筛选 + 摘要 + 表格 */
export default function StatsLoading() {
  return (
    <section className="w-full py-2">
      <SkeletonGroup label="正在加载统计">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="h-7 w-32 rounded-full bg-black/[0.06]" />
            <div className="mt-3 h-3 w-80 max-w-full rounded-full bg-black/[0.04]" />
          </div>
          <div className="h-6 w-36 rounded-full bg-black/[0.04]" />
        </div>

        <div className="mt-4 flex flex-wrap gap-1 rounded-2xl bg-apple-canvas p-1 sm:inline-flex sm:rounded-full">
          {Array.from({ length: 5 }).map((_, index) => (
            <div key={index} className="h-7 w-20 rounded-full bg-black/[0.04]" />
          ))}
        </div>

        <div className="mt-3 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
            {Array.from({ length: 6 }).map((_, index) => (
              <div key={index} className="h-10 rounded-2xl bg-apple-canvas" />
            ))}
          </div>

          <div className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-black/[0.05] bg-black/[0.05] sm:grid-cols-4">
            {Array.from({ length: 4 }).map((_, index) => (
              <div key={index} className="bg-white px-4 py-3">
                <div className="h-2.5 w-16 rounded-full bg-black/[0.05]" />
                <div className="mt-2 h-5 w-24 rounded-full bg-black/[0.06]" />
              </div>
            ))}
          </div>

          <div className="mt-4 border-b border-black/[0.05] bg-apple-canvas/60 px-3 py-2.5">
            <div className="h-2.5 w-full rounded-full bg-black/[0.05]" />
          </div>
          <div className="divide-y divide-black/[0.04]">
            {Array.from({ length: 8 }).map((_, row) => (
              <div key={row} className="flex items-center gap-4 px-3 py-3">
                <div className="h-3 w-28 rounded-full bg-black/[0.05]" />
                <div className="h-3 flex-1 rounded-full bg-black/[0.04]" />
                <div className="h-3 w-16 rounded-full bg-black/[0.04]" />
                <div className="h-3 w-20 rounded-full bg-black/[0.04]" />
              </div>
            ))}
          </div>
        </div>
      </SkeletonGroup>
    </section>
  );
}
