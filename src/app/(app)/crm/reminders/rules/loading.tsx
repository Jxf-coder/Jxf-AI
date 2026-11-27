import { SkeletonGroup } from "@/components/ui/skeleton";

/** 提醒规则加载骨架：页头 + 规则卡片 */
export default function ReminderRulesLoading() {
  return (
    <section className="w-full py-2">
      <SkeletonGroup label="正在加载提醒规则">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="h-7 w-28 rounded-full bg-black/[0.06]" />
            <div className="mt-3 h-3 w-96 max-w-full rounded-full bg-black/[0.04]" />
          </div>
          <div className="h-9 w-28 rounded-xl bg-black/[0.05]" />
        </div>

        <div className="mt-5 grid gap-3 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, index) => (
            <div
              key={index}
              className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5"
            >
              <div className="flex items-center justify-between">
                <div className="h-4 w-24 rounded-full bg-black/[0.06]" />
                <div className="h-5 w-14 rounded-full bg-apple-canvas" />
              </div>
              <div className="mt-2 h-3 w-full rounded-full bg-black/[0.04]" />
              <div className="mt-4 space-y-3">
                <div className="h-10 rounded-xl bg-apple-canvas" />
                <div className="h-10 rounded-xl bg-apple-canvas" />
                <div className="h-10 rounded-xl bg-apple-canvas" />
              </div>
              <div className="mt-4 flex gap-2">
                <div className="h-9 w-20 rounded-xl bg-black/[0.06]" />
                <div className="h-9 w-24 rounded-xl bg-black/[0.04]" />
              </div>
            </div>
          ))}
        </div>
      </SkeletonGroup>
    </section>
  );
}
