import { SkeletonGroup } from "@/components/ui/skeleton";

/** 邮件归并撤销加载骨架：两栏（操作区 + 最近记录） */
export default function MailUnmergeLoading() {
  return (
    <section className="w-full py-2">
      <SkeletonGroup label="正在加载邮件归并撤销">
        <div className="h-7 w-40 rounded-full bg-black/[0.06]" />
        <div className="mt-3 h-3 w-[26rem] max-w-full rounded-full bg-black/[0.04]" />

        <div className="mt-4 grid gap-3 lg:grid-cols-2">
          <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
            <div className="h-24 w-full rounded-2xl bg-apple-canvas" />
            <div className="mt-4 h-3 w-20 rounded-full bg-black/[0.05]" />
            <div className="mt-2 flex gap-2">
              <div className="h-10 flex-1 rounded-2xl bg-apple-canvas" />
              <div className="h-10 w-20 rounded-xl bg-black/[0.06]" />
            </div>
          </div>
          <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
            <div className="flex items-center justify-between">
              <div className="h-4 w-28 rounded-full bg-black/[0.06]" />
              <div className="h-8 w-52 rounded-full bg-apple-canvas" />
            </div>
            <div className="mt-3 h-10 w-full rounded-2xl bg-apple-canvas" />
            <div className="mt-3 divide-y divide-black/[0.04]">
              {Array.from({ length: 5 }).map((_, row) => (
                <div key={row} className="flex items-center justify-between py-3">
                  <div className="h-3 w-40 rounded-full bg-black/[0.05]" />
                  <div className="h-5 w-28 rounded-full bg-apple-canvas" />
                </div>
              ))}
            </div>
          </div>
        </div>
      </SkeletonGroup>
    </section>
  );
}
