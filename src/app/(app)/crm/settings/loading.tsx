import { SkeletonGroup } from "@/components/ui/skeleton";

/** CRM 设置加载骨架：页头 + 分段控件 + Bento 卡片 */
export default function CrmSettingsLoading() {
  return (
    <section className="w-full py-2">
      <SkeletonGroup label="正在加载 CRM 设置">
        <div className="h-7 w-24 rounded-full bg-black/[0.06]" />
        <div className="mt-3 h-3 w-96 max-w-full rounded-full bg-black/[0.04]" />

        <div className="mt-5 flex gap-1 rounded-xl bg-apple-canvas p-1">
          {Array.from({ length: 3 }).map((_, index) => (
            <div key={index} className="h-8 w-24 rounded-lg bg-white/70" />
          ))}
        </div>

        <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, index) => (
            <div
              key={index}
              className="rounded-2xl border border-hairline bg-white p-4 shadow-card"
            >
              <div className="h-4 w-24 rounded-full bg-black/[0.06]" />
              <div className="mt-2 h-3 w-16 rounded-full bg-black/[0.04]" />
              <div className="mt-10 h-6 w-16 rounded-full bg-black/[0.06]" />
            </div>
          ))}
        </div>
      </SkeletonGroup>
    </section>
  );
}
