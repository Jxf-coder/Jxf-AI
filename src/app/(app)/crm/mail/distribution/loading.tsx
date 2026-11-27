import { SkeletonGroup } from "@/components/ui/skeleton";

/** 邮件分发加载骨架：页头 + 工具栏 + 列表 */
export default function MailDistributionLoading() {
  return (
    <section className="w-full py-2">
      <SkeletonGroup label="正在加载邮件分发">
        <div className="h-7 w-28 rounded-full bg-black/[0.06]" />
        <div className="mt-3 h-3 w-80 max-w-full rounded-full bg-black/[0.04]" />

        <div className="mt-4 overflow-hidden rounded-2xl border border-hairline bg-white shadow-card">
          <div className="flex flex-col gap-2 border-b border-black/[0.05] p-4 lg:flex-row lg:items-center">
            <div className="h-9 w-56 rounded-xl bg-apple-canvas" />
            <div className="h-9 min-w-[12rem] flex-1 rounded-xl bg-apple-canvas" />
            <div className="h-9 w-28 rounded-xl bg-black/[0.05]" />
          </div>
          <div className="h-10 border-b border-black/[0.05] bg-apple-canvas/60" />
          <div className="divide-y divide-black/[0.04]">
            {Array.from({ length: 8 }).map((_, row) => (
              <div key={row} className="flex items-center gap-3 px-4 py-3">
                <div className="h-3.5 w-3.5 rounded bg-black/[0.05]" />
                <div className="h-3 w-36 rounded-full bg-black/[0.05]" />
                <div className="h-3 flex-1 rounded-full bg-black/[0.04]" />
                <div className="h-3 w-20 rounded-full bg-black/[0.04]" />
              </div>
            ))}
          </div>
        </div>
      </SkeletonGroup>
    </section>
  );
}
