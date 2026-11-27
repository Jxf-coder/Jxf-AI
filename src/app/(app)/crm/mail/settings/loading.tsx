import { SkeletonGroup } from "@/components/ui/skeleton";

/** 邮件设置加载骨架：分区页签 + 账号列表 + 右侧详情 */
export default function MailSettingsLoading() {
  return (
    <section className="w-full py-2">
      <SkeletonGroup label="正在加载邮件设置">
        <div className="h-7 w-28 rounded-full bg-black/[0.06]" />
        <div className="mt-3 h-3 w-80 max-w-full rounded-full bg-black/[0.04]" />

        <div className="mt-5 flex flex-wrap gap-4 border-b border-black/[0.06] pb-2.5">
          {Array.from({ length: 7 }).map((_, index) => (
            <div key={index} className="h-3 w-14 rounded-full bg-black/[0.05]" />
          ))}
        </div>

        <div className="mt-4 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
          <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
            <div className="h-9 min-w-0 flex-1 rounded-2xl bg-apple-canvas" />
            <div className="h-9 w-40 rounded-xl bg-apple-canvas" />
            <div className="h-9 w-28 rounded-xl bg-apple-canvas" />
            <div className="h-9 w-24 rounded-xl bg-black/[0.06]" />
          </div>
          <div className="mt-3 h-10 border-b border-black/[0.05] bg-apple-canvas/60" />
          <div className="divide-y divide-black/[0.04]">
            {Array.from({ length: 6 }).map((_, row) => (
              <div key={row} className="flex items-center gap-3 px-2 py-4">
                <div className="h-9 w-9 rounded-full bg-apple-canvas" />
                <div className="min-w-0 flex-1">
                  <div className="h-3 w-48 rounded-full bg-black/[0.06]" />
                  <div className="mt-1.5 h-2.5 w-32 rounded-full bg-black/[0.04]" />
                </div>
                <div className="h-3 w-20 rounded-full bg-black/[0.04]" />
                <div className="h-8 w-28 rounded-lg bg-apple-canvas" />
              </div>
            ))}
          </div>
        </div>
      </SkeletonGroup>
    </section>
  );
}
