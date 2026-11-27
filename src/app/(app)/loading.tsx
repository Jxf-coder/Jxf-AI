import { SkeletonGroup } from "@/components/ui/skeleton";

/**
 * 应用区通用加载骨架。
 *
 * 远程访问（隧道 / 高延迟）时单次 RSC 往返可能超过 1s，
 * 路由级 loading 边界会被预取，点击后立即显示，避免“点完长时间白屏再突然跳转”。
 * CRM 各子路由已有更贴合的专属骨架，最近的 loading 边界优先，不会走到这里。
 */
export default function AppSectionLoading() {
  return (
    <section className="mx-auto w-full max-w-[var(--workspace-max-w)] px-4 py-6 sm:px-6">
      <SkeletonGroup label="页面加载中">
        <div className="h-7 w-32 rounded-full bg-black/[0.06]" />
        <div className="mt-3 h-3 w-[24rem] max-w-full rounded-full bg-black/[0.04]" />

        <div className="mt-6 grid gap-3 sm:grid-cols-3">
          {Array.from({ length: 3 }).map((_, index) => (
            <div
              key={index}
              className="h-20 rounded-2xl border border-hairline bg-white/70 shadow-card"
            />
          ))}
        </div>

        <div className="mt-4 rounded-2xl border border-hairline bg-white/70 p-4 shadow-card sm:p-5">
          <div className="h-4 w-24 rounded-full bg-black/[0.05]" />
          <div className="mt-4 space-y-2.5">
            {Array.from({ length: 6 }).map((_, index) => (
              <div key={index} className="flex items-center justify-between gap-4">
                <div className="h-3 w-48 rounded-full bg-black/[0.04]" />
                <div className="h-3 w-16 rounded-full bg-black/[0.04]" />
              </div>
            ))}
          </div>
        </div>
      </SkeletonGroup>
    </section>
  );
}
