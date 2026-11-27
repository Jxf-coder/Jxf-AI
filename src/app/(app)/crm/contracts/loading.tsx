import { SkeletonGroup } from "@/components/ui/skeleton";

/** 合同列表加载骨架：左侧状态筛选 + 右侧工具条与列表 */
export default function ContractsLoading() {
  return (
    <section className="w-full py-2">
      <SkeletonGroup label="正在加载合同">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="h-7 w-32 rounded-full bg-black/[0.06]" />
            <div className="mt-3 h-3 w-80 max-w-full rounded-full bg-black/[0.04]" />
          </div>
          <div className="flex items-center gap-2">
            <div className="h-6 w-16 rounded-full bg-black/[0.04]" />
            <div className="h-9 w-20 rounded-xl bg-black/[0.05]" />
            <div className="h-9 w-28 rounded-xl bg-black/[0.06]" />
          </div>
        </div>

        <div className="mt-4 flex flex-col gap-4 lg:flex-row">
          <div className="w-full shrink-0 rounded-2xl border border-hairline bg-white p-3 shadow-card lg:w-[196px]">
            <div className="grid grid-cols-2 gap-1.5 lg:block lg:space-y-1.5">
              {Array.from({ length: 11 }).map((_, index) => (
                <div key={index} className="h-8 rounded-xl bg-black/[0.04]" />
              ))}
            </div>
          </div>

          <div className="min-w-0 flex-1">
            <div className="h-9 w-full rounded-xl bg-apple-canvas" />
            <div className="mt-3 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
              <div className="grid grid-cols-6 gap-4 border-b border-black/[0.05] pb-3">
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
        </div>
      </SkeletonGroup>
    </section>
  );
}
