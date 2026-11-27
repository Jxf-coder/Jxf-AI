import { SkeletonGroup } from "@/components/ui/skeleton";

/** 客户档案详情加载骨架：返回、页头、页签与资料卡 */
export default function ArchiveDetailLoading() {
  return (
    <section className="w-full py-2">
      <SkeletonGroup label="正在加载客户档案详情">
        <div className="h-3 w-24 rounded-full bg-black/[0.04]" />

        <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="h-7 w-48 rounded-full bg-black/[0.06]" />
            <div className="mt-3 h-3 w-40 rounded-full bg-black/[0.04]" />
          </div>
          <div className="flex flex-wrap gap-2">
            {Array.from({ length: 4 }).map((_, index) => (
              <div key={index} className="h-7 w-20 rounded-full bg-black/[0.04]" />
            ))}
          </div>
        </div>

        <div className="mt-5 flex gap-5 border-b border-black/[0.05] pb-2.5">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="h-3 w-16 rounded-full bg-black/[0.05]" />
          ))}
        </div>

        <div className="mt-4 grid gap-4 lg:grid-cols-12">
          <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5 lg:col-span-8">
            <div className="h-4 w-20 rounded-full bg-black/[0.05]" />
            <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
              {Array.from({ length: 12 }).map((_, index) => (
                <div key={index} className="space-y-2">
                  <div className="h-2.5 w-16 rounded-full bg-black/[0.04]" />
                  <div className="h-3 w-24 rounded-full bg-black/[0.05]" />
                </div>
              ))}
            </div>
          </div>
          <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5 lg:col-span-4">
            <div className="h-4 w-20 rounded-full bg-black/[0.05]" />
            <div className="mt-3 space-y-2">
              {Array.from({ length: 5 }).map((_, index) => (
                <div key={index} className="h-10 rounded-xl bg-apple-canvas" />
              ))}
            </div>
          </div>
          <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5 lg:col-span-12">
            <div className="h-4 w-24 rounded-full bg-black/[0.05]" />
            <div className="mt-3 h-10 border-b border-black/[0.05] bg-apple-canvas/60" />
            <div className="divide-y divide-black/[0.04]">
              {Array.from({ length: 5 }).map((_, index) => (
                <div key={index} className="flex items-center gap-4 px-3 py-3">
                  <div className="h-3 w-32 rounded-full bg-black/[0.05]" />
                  <div className="h-3 flex-1 rounded-full bg-black/[0.04]" />
                  <div className="h-3 w-16 rounded-full bg-black/[0.04]" />
                </div>
              ))}
            </div>
          </div>
        </div>
      </SkeletonGroup>
    </section>
  );
}
