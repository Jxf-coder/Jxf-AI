import { SkeletonGroup } from "@/components/ui/skeleton";

/** 出货情况明细加载骨架：页头 + 6 列筛选 + 明细表 */
export default function ContractShipmentsLoading() {
  return (
    <section className="w-full py-2">
      <SkeletonGroup label="正在加载出货明细">
        <div className="h-7 w-32 rounded-full bg-black/[0.06]" />
        <div className="mt-3 h-3 w-80 max-w-full rounded-full bg-black/[0.04]" />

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
