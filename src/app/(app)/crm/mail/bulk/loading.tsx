import { SkeletonGroup } from "@/components/ui/skeleton";

/** 邮件群发加载骨架：页头 + 配置面板 + 正文编辑 */
export default function BulkMailLoading() {
  return (
    <section className="w-full py-2">
      <SkeletonGroup label="正在加载邮件群发">
        <div className="h-7 w-28 rounded-full bg-black/[0.06]" />
        <div className="mt-3 h-3 w-80 max-w-full rounded-full bg-black/[0.04]" />

        <div className="mt-4 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
          <div className="flex flex-wrap gap-2">
            <div className="h-9 w-28 rounded-xl bg-black/[0.06]" />
            <div className="h-9 w-16 rounded-xl bg-black/[0.04]" />
            <div className="ml-auto h-6 w-24 rounded-full bg-black/[0.04]" />
          </div>
          <div className="mt-4 h-10 w-full rounded-2xl bg-apple-canvas" />
          <div className="mt-3 h-10 w-full rounded-2xl bg-apple-canvas" />
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, index) => (
              <div key={index} className="h-10 rounded-2xl bg-apple-canvas" />
            ))}
          </div>
        </div>

        <div className="mt-3 grid gap-3 lg:grid-cols-12">
          <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5 lg:col-span-9">
            <div className="h-8 w-40 rounded-xl bg-apple-canvas" />
            <div className="mt-3 h-[280px] w-full rounded-xl bg-apple-canvas" />
          </div>
          <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5 lg:col-span-3">
            <div className="h-3 w-20 rounded-full bg-black/[0.05]" />
            <div className="mt-3 h-16 w-full rounded-xl bg-apple-canvas" />
          </div>
        </div>
      </SkeletonGroup>
    </section>
  );
}
