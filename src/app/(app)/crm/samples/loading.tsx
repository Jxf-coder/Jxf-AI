import { SkeletonGroup } from "@/components/ui/skeleton";

/** 样品寄样加载骨架：状态胶囊 + 筛选 + 列表 */
export default function SamplesLoading() {
  return (
    <section className="w-full py-2">
      <SkeletonGroup label="正在加载样品寄样">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="h-7 w-32 rounded-full bg-black/[0.06]" />
            <div className="mt-3 h-3 w-80 max-w-full rounded-full bg-black/[0.04]" />
          </div>
          <div className="flex items-center gap-2">
            <div className="h-6 w-16 rounded-full bg-black/[0.04]" />
            <div className="h-9 w-28 rounded-xl bg-black/[0.06]" />
          </div>
        </div>

        <div className="mt-4 flex flex-wrap gap-1.5 rounded-2xl bg-apple-canvas p-1 sm:rounded-full">
          {Array.from({ length: 7 }).map((_, index) => (
            <div key={index} className="h-7 w-20 rounded-full bg-black/[0.04]" />
          ))}
        </div>

        <div className="mt-2 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
          <div className="flex flex-wrap gap-2.5">
            <div className="h-10 min-w-[220px] flex-1 rounded-2xl bg-apple-canvas" />
            <div className="h-10 w-40 rounded-2xl bg-apple-canvas" />
            <div className="ml-auto h-10 w-24 rounded-xl bg-black/[0.06]" />
            <div className="h-10 w-20 rounded-xl bg-black/[0.04]" />
          </div>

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
      </SkeletonGroup>
    </section>
  );
}
