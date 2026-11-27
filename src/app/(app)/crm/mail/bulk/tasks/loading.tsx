import { SkeletonGroup } from "@/components/ui/skeleton";

/** 群发任务记录加载骨架：汇总卡 + 任务卡列表 */
export default function CampaignTasksLoading() {
  return (
    <section className="w-full py-2">
      <SkeletonGroup label="正在加载群发任务记录">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="h-7 w-32 rounded-full bg-black/[0.06]" />
            <div className="mt-3 h-3 w-72 max-w-full rounded-full bg-black/[0.04]" />
          </div>
          <div className="h-9 w-64 rounded-xl bg-apple-canvas" />
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="rounded-2xl border border-hairline bg-white p-4 shadow-card">
              <div className="h-3 w-16 rounded-full bg-black/[0.05]" />
              <div className="mt-2 h-6 w-14 rounded-full bg-black/[0.06]" />
            </div>
          ))}
        </div>

        <div className="mt-3 space-y-3">
          {Array.from({ length: 3 }).map((_, index) => (
            <div key={index} className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
              <div className="flex flex-wrap items-center gap-2">
                <div className="h-4 w-52 rounded-full bg-black/[0.06]" />
                <div className="h-5 w-16 rounded-full bg-apple-canvas" />
              </div>
              <div className="mt-2 h-3 w-80 max-w-full rounded-full bg-black/[0.04]" />
              <div className="mt-4 h-1.5 w-full rounded-full bg-apple-canvas" />
              <div className="mt-3 flex gap-4">
                {Array.from({ length: 4 }).map((_, col) => (
                  <div key={col} className="h-3 w-16 rounded-full bg-black/[0.04]" />
                ))}
              </div>
            </div>
          ))}
        </div>
      </SkeletonGroup>
    </section>
  );
}
