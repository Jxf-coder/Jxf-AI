import { pageWrap } from "@/components/knowledge/tokens";
import { TableSkeleton } from "@/components/ui/table-skeleton";

export default function MergedArchivesLoading() {
  return (
    <section className={pageWrap}>
      <div className="mb-6 space-y-2">
        <div className="h-7 w-40 rounded-full bg-black/[0.05]" />
        <div className="h-3 w-96 max-w-full rounded-full bg-black/[0.04]" />
      </div>
      <div className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-6">
        <TableSkeleton rows={8} columns={8} label="正在读取已合并档案" />
      </div>
    </section>
  );
}
