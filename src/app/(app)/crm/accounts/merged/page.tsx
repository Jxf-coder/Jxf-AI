import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { card, headerRow, pageSubtitle, pageTitle, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { canAccessMergeArchive } from "@/lib/crm/merge-archive-access";
import { loadMergedArchives } from "@/lib/crm/merge-archive";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";

import { MergedArchivesClient } from "./MergedArchivesClient";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

function readParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function buildHref(query: string, onlyUnchecked: boolean, page: number): string | null {
  if (page < 1) {
    return null;
  }
  const params = new URLSearchParams();
  if (query.trim()) {
    params.set("q", query.trim());
  }
  if (onlyUnchecked) {
    params.set("unchecked", "1");
  }
  if (page > 1) {
    params.set("page", String(page));
  }
  const suffix = params.toString();
  return suffix ? `/crm/accounts/merged?${suffix}` : "/crm/accounts/merged";
}

export default async function MergedArchivesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  // 仅白名单用户可访问；其余账号直接 404，避免暴露页面存在
  if (!canAccessMergeArchive(context.userId)) {
    notFound();
  }

  const raw = await searchParams;
  const query = readParam(raw.q);
  const onlyUnchecked = readParam(raw.unchecked) === "1";
  const pageParam = Number.parseInt(readParam(raw.page), 10);
  const page = Number.isFinite(pageParam) && pageParam > 0 ? pageParam : 1;

  const result = await withUserContext(context, (client) =>
    loadMergedArchives(client, context.tenantId, {
      query,
      onlyUnchecked,
      page,
      pageSize: PAGE_SIZE,
    }),
  );

  return (
    <section className={pageWrap}>
      <div className={headerRow}>
        <div className="min-w-0">
          <h1 className={pageTitle}>已合并档案核对</h1>
          <p className={pageSubtitle}>
            查看合并后被归档的源档案、合并时间、目标档案与原归属人，核对合并是否正确。
            仅做核对标记，不删除任何档案与合并记录。
          </p>
        </div>
      </div>

      <div className={`${card} mt-5`}>
        <MergedArchivesClient
          rows={result.rows}
          total={result.total}
          page={result.page}
          pageCount={result.pageCount}
          query={query}
          onlyUnchecked={onlyUnchecked}
          prevHref={buildHref(query, onlyUnchecked, result.page - 1)}
          nextHref={
            result.page < result.pageCount
              ? buildHref(query, onlyUnchecked, result.page + 1)
              : null
          }
        />
      </div>
    </section>
  );
}
