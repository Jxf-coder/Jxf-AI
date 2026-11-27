import { SkeletonGroup } from "@/components/ui/skeleton";

/** 客户查询加载骨架：页头 + 筛选行 + 列表 */
export default function AccountsLoading() {
  return (
    <section className="w-full py-2">
      <SkeletonGroup label="正在加载客户查询">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="h-7 w-24 rounded-full bg-black/[0.06]" />
            <div className="mt-3 h-3 w-80 max-w-full rounded-full bg-black/[0.04]" />
          </div>
          <div className="flex items-center gap-2">
            <div className="h-6 w-20 rounded-full bg-black/[0.04]" />
            <div className="h-9 w-24 rounded-xl bg-black/[0.06]" />
          </div>
        </div>

        <div className="mt-4 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
            {Array.from({ length: 6 }).map((_, index) => (
              <div key={index} className="h-10 rounded-2xl bg-apple-canvas" />
            ))}
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <div className="h-9 w-20 rounded-xl bg-black/[0.04]" />
            <div className="h-9 w-24 rounded-xl bg-black/[0.06]" />
          </div>
        </div>

        <div className="mt-3 overflow-hidden rounded-2xl border border-hairline bg-white shadow-card">
          <div className="h-10 border-b border-black/[0.05] bg-apple-canvas/60" />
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
