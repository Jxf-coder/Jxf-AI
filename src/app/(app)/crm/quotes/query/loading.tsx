import { SkeletonGroup } from "@/components/ui/skeleton";

/** 报价查询加载骨架：筛选卡片 + 明细表格 */
export default function QuoteQueryLoading() {
  return (
    <section className="w-full py-2">
      <SkeletonGroup label="正在加载报价查询">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="h-7 w-36 rounded-full bg-black/[0.06]" />
            <div className="mt-3 h-3 w-80 max-w-full rounded-full bg-black/[0.04]" />
          </div>
          <div className="h-9 w-24 rounded-xl bg-black/[0.06]" />
        </div>

        <div className="mt-5 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
          <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 xl:grid-cols-6">
            {Array.from({ length: 6 }).map((_, index) => (
              <div key={index}>
                <div className="mb-2 h-2.5 w-20 rounded-full bg-black/[0.05]" />
                <div className="h-10 rounded-2xl bg-apple-canvas" />
              </div>
            ))}
          </div>
          <div className="mt-3.5 flex gap-2">
            <div className="h-9 w-24 rounded-xl bg-black/[0.06]" />
            <div className="h-9 w-24 rounded-xl bg-black/[0.04]" />
            <div className="h-9 w-28 rounded-xl bg-black/[0.04]" />
          </div>
        </div>

        <div className="mt-4 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
          <div className="mb-3 h-3 w-24 rounded-full bg-black/[0.06]" />
          <div className="grid grid-cols-7 gap-4 border-b border-black/[0.05] pb-3">
            {Array.from({ length: 7 }).map((_, index) => (
              <span key={index} className="h-2.5 rounded-full bg-black/[0.06]" />
            ))}
          </div>
          <div className="divide-y divide-black/[0.04]">
            {Array.from({ length: 8 }).map((_, row) => (
              <div key={row} className="grid grid-cols-7 items-center gap-4 py-3.5">
                {Array.from({ length: 7 }).map((_, col) => (
                  <span key={col} className="h-3 rounded-full bg-black/[0.05]" />
                ))}
              </div>
            ))}
          </div>
        </div>
      </SkeletonGroup>
    </section>
  );
}
