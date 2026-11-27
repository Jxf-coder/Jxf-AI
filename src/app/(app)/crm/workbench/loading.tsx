import { SkeletonGroup } from "@/components/ui/skeleton";

/** 工作台加载骨架：页头 + Bento 卡片 + 趋势图占位 */
export default function WorkbenchLoading() {
  return (
    <section className="w-full py-2">
      <SkeletonGroup label="正在加载工作台">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="h-7 w-24 rounded-full bg-black/[0.06]" />
            <div className="mt-3 h-3 w-[26rem] max-w-full rounded-full bg-black/[0.04]" />
          </div>
          <div className="h-9 w-32 rounded-xl bg-black/[0.05]" />
        </div>

        <div className="mt-5 grid gap-4 lg:grid-cols-12">
          <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5 lg:col-span-12">
            <div className="h-4 w-20 rounded-full bg-black/[0.05]" />
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              {Array.from({ length: 9 }).map((_, index) => (
                <div key={index} className="h-10 rounded-xl bg-apple-canvas" />
              ))}
            </div>
          </div>

          <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5 lg:col-span-7">
            <div className="h-4 w-20 rounded-full bg-black/[0.05]" />
            <div className="mt-4 grid gap-4 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center">
              <div className="h-28 w-28 rounded-full bg-apple-canvas" />
              <div className="grid grid-cols-2 gap-2.5">
                {Array.from({ length: 4 }).map((_, index) => (
                  <div key={index} className="h-16 rounded-xl bg-apple-canvas" />
                ))}
              </div>
            </div>
            <div className="mt-4 space-y-2 border-t border-black/[0.05] pt-3">
              {Array.from({ length: 4 }).map((_, index) => (
                <div key={index} className="h-3 w-full rounded-full bg-black/[0.04]" />
              ))}
            </div>
          </div>

          <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5 lg:col-span-5">
            <div className="h-4 w-20 rounded-full bg-black/[0.05]" />
            <div className="mt-3 space-y-3">
              {Array.from({ length: 5 }).map((_, index) => (
                <div key={index} className="space-y-2">
                  <div className="h-3 w-full rounded-full bg-black/[0.04]" />
                  <div className="h-1.5 w-full rounded-full bg-apple-canvas" />
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5 lg:col-span-5">
            <div className="h-4 w-20 rounded-full bg-black/[0.05]" />
            <div className="mt-3 grid grid-cols-2 gap-2.5">
              {Array.from({ length: 4 }).map((_, index) => (
                <div key={index} className="h-16 rounded-xl bg-apple-canvas" />
              ))}
            </div>
          </div>

          <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5 lg:col-span-7">
            <div className="h-4 w-20 rounded-full bg-black/[0.05]" />
            <div className="mt-3 flex gap-1.5">
              {Array.from({ length: 3 }).map((_, index) => (
                <div key={index} className="h-5 w-20 rounded-full bg-apple-canvas" />
              ))}
            </div>
            <div className="mt-3 divide-y divide-black/[0.04]">
              {Array.from({ length: 5 }).map((_, index) => (
                <div key={index} className="flex items-center justify-between py-3">
                  <div className="h-3 w-40 rounded-full bg-black/[0.05]" />
                  <div className="h-3 w-16 rounded-full bg-black/[0.04]" />
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5 lg:col-span-12">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-2">
                <div className="h-4 w-20 rounded-full bg-black/[0.05]" />
                <div className="h-6 w-40 rounded-full bg-black/[0.06]" />
              </div>
              <div className="flex gap-1">
                {Array.from({ length: 6 }).map((_, index) => (
                  <div key={index} className="h-7 w-16 rounded-full bg-apple-canvas" />
                ))}
              </div>
            </div>
            <div className="mt-4 h-[240px] w-full rounded-xl bg-apple-canvas/70" />
          </div>
        </div>
      </SkeletonGroup>
    </section>
  );
}
