import { SkeletonGroup } from "@/components/ui/skeleton";

/** 邮件中心加载骨架：页头 + 账号栏 + 邮件列表 */
export default function MailCenterLoading() {
  return (
    <section className="w-full py-2">
      <SkeletonGroup label="正在加载邮件中心">
        <div className="h-7 w-28 rounded-full bg-black/[0.06]" />
        <div className="mt-3 h-3 w-[28rem] max-w-full rounded-full bg-black/[0.04]" />

        <div className="mt-5 grid items-start gap-4 lg:grid-cols-[228px_minmax(0,1fr)]">
          <div className="rounded-2xl border border-hairline bg-white p-3 shadow-card">
            <div className="h-9 w-full rounded-xl bg-black/[0.06]" />
            <div className="mt-2 h-9 w-full rounded-xl bg-black/[0.04]" />
            <div className="mt-2 h-9 w-full rounded-xl bg-black/[0.04]" />
            <div className="mt-4 h-2.5 w-16 rounded-full bg-black/[0.05]" />
            <div className="mt-2 space-y-1.5">
              {Array.from({ length: 6 }).map((_, index) => (
                <div key={index} className="h-8 w-full rounded-full bg-black/[0.04]" />
              ))}
            </div>
          </div>

          <div className="min-w-0">
            <div className="rounded-2xl border border-hairline bg-white p-3 shadow-card">
              <div className="flex flex-wrap gap-2">
                <div className="h-9 w-[200px] rounded-2xl bg-apple-canvas" />
                <div className="h-9 min-w-[200px] flex-1 rounded-2xl bg-apple-canvas" />
                <div className="h-9 w-20 rounded-xl bg-black/[0.05]" />
                <div className="h-9 w-24 rounded-xl bg-black/[0.05]" />
              </div>
            </div>

            <div className="mt-3 overflow-hidden rounded-2xl border border-hairline bg-white shadow-card">
              <div className="h-10 border-b border-black/[0.05] bg-apple-canvas/60" />
              <div className="divide-y divide-black/[0.04]">
                {Array.from({ length: 8 }).map((_, row) => (
                  <div key={row} className="flex items-center gap-3 px-3 py-3">
                    <div className="h-3.5 w-3.5 rounded bg-black/[0.05]" />
                    <div className="h-3 w-40 rounded-full bg-black/[0.05]" />
                    <div className="h-3 flex-1 rounded-full bg-black/[0.04]" />
                    <div className="h-3 w-16 rounded-full bg-black/[0.04]" />
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </SkeletonGroup>
    </section>
  );
}
