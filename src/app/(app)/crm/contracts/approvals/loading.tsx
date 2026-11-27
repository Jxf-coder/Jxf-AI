import { SkeletonGroup } from "@/components/ui/skeleton";

/** 合同审批加载骨架：页头 + 列表 */
export default function ContractApprovalsLoading() {
  return (
    <section className="w-full py-2">
      <SkeletonGroup label="正在加载合同审批">
        <div className="h-7 w-28 rounded-full bg-black/[0.06]" />
        <div className="mt-3 h-3 w-80 max-w-full rounded-full bg-black/[0.04]" />

        <div className="mt-4 overflow-hidden rounded-2xl border border-hairline bg-white shadow-card">
          <div className="h-10 border-b border-black/[0.05] bg-apple-canvas/60" />
          <div className="divide-y divide-black/[0.04]">
            {Array.from({ length: 7 }).map((_, row) => (
              <div key={row} className="flex items-center gap-4 px-3 py-3">
                <div className="h-3 w-32 rounded-full bg-black/[0.05]" />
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
