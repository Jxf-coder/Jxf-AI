/**
 * 统计页的轻量占比条：只用 div 宽度表达比例，不引入图表库。
 * 服务端组件可直接使用，不需要 "use client"。
 */
export function ShareBar({ value, max }: { value: number; max: number }) {
  const width = max > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0;
  return (
    <span className="inline-flex h-1.5 w-28 overflow-hidden rounded-full bg-apple-canvas align-middle">
      <span className="h-full rounded-full bg-apple-blue" style={{ width: `${width}%` }} />
    </span>
  );
}

/** 统计表统一表头：小号、灰色、大写、字距，与全站数据表一致 */
export const statsTh =
  "whitespace-nowrap px-3 py-2.5 text-left text-[10.5px] font-semibold uppercase tracking-[0.08em] text-zinc-400";
export const statsThRight = `${statsTh} text-right`;

/** 统计表数据行：发丝线分隔 + 悬停提亮，不位移 */
export const statsRow = "group border-b border-black/[0.04] transition-colors last:border-0 hover:bg-apple-hover-tint";
export const statsTd = "px-3 py-2.5 text-[12px] tabular-nums text-zinc-700";
export const statsTdStrong = "px-3 py-2.5 text-[12px] font-medium text-zinc-900";

/** 合计行：浅灰底 + 上发丝线，和明细行区分但不抢焦点 */
export const statsFootRow = "border-t border-black/[0.08] bg-apple-canvas/60 text-[12px] font-semibold text-zinc-900";

/**
 * 统计口径摘要：用一张统一面板 + 发丝线分格展示核心指标，
 * 避免把每个数字都做成独立描边卡片。
 */
export function StatsSummary({
  items,
}: {
  items: { label: string; value: string; hint?: string }[];
}) {
  return (
    <div className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-black/[0.05] bg-black/[0.05] sm:grid-cols-4">
      {items.map((item) => (
        <div key={item.label} className="min-w-0 bg-white px-4 py-3">
          <p className="truncate text-[11px] text-zinc-500">{item.label}</p>
          <p className="mt-1 truncate text-[18px] font-semibold tabular-nums tracking-tight text-zinc-900">
            {item.value}
          </p>
          {item.hint ? <p className="mt-0.5 truncate text-[10.5px] text-zinc-400">{item.hint}</p> : null}
        </div>
      ))}
    </div>
  );
}
