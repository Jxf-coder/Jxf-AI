import { headers } from "next/headers";
import { Suspense } from "react";

import { aiStatus } from "@/lib/ai/openai";
import { requireSession } from "@/lib/auth/session";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveUploadTarget } from "@/lib/knowledge/upload-target";
import { authorize } from "@/lib/permissions/authorize";
import { resolveContextPermissions } from "@/lib/permissions/server";
import type { ResolvedPermissions } from "@/types/permission";

import { KnowledgeTabPanel } from "./_components/KnowledgeTabPanel";
import { DEFAULT_TAB, isKnowledgeTab, type KnowledgeTab } from "./_components/tab-defs";

export const dynamic = "force-dynamic";

/**
 * 知识库页签内容。
 *
 * 外壳（目录 / 统计条 / 页签栏）在 knowledge/layout.tsx 中常驻，
 * 这里只负责当前页签的数据与内容，因此切换页签不会重复查询 stats 与 tree。
 */
export default async function KnowledgePage({
  searchParams,
}: {
  searchParams: Promise<{
    tab?: string;
    status?: string;
    kind?: string;
    category?: string;
    product?: string;
    q?: string;
    problems?: string;
    gapStatus?: string;
    missing?: string;
    doc?: string;
    card?: string;
    treeQ?: string;
    treeFolder?: string;
    folder?: string;
    /** 上传目标的产品类别 id（与卡片筛选的 category 文本区分） */
    productCategory?: string;
  }>;
}) {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);
  const ai = aiStatus();

  const params = await searchParams;
  const tab: KnowledgeTab = isKnowledgeTab(params.tab) ? params.tab : DEFAULT_TAB;

  const access = await withUserContext(context, async (client) => {
    let actor: ResolvedPermissions | null = null;
    try {
      actor = await resolveContextPermissions(client, context);
    } catch {
      actor = null;
    }
    return {
      canRead: actor ? authorize(actor, "knowledge:read").allowed : false,
      canWrite: actor ? authorize(actor, "knowledge:write").allowed : false,
    };
  });

  // 布局已负责无权限提示；这里直接短路，避免无谓的取数
  if (!access.canRead) {
    return null;
  }

  const uploadTarget = await resolveUploadTarget(context, {
    folder: params.folder,
    category: params.productCategory,
  });

  return (
    <Suspense
      fallback={
        <SkeletonGroup label="正在加载知识库内容">
          <Skeleton className="h-44 rounded-2xl border border-hairline bg-white/60" />
        </SkeletonGroup>
      }
    >
      <KnowledgeTabPanel
        context={context}
        canWrite={access.canWrite}
        aiEnabled={ai.chatEnabled}
        tab={tab}
        params={{
          doc: params.doc,
          card: params.card,
          folder: params.folder,
          productCategory: params.productCategory,
          gapStatus: params.gapStatus,
          missing: params.missing,
          status: params.status,
          kind: params.kind,
          category: params.category,
          product: params.product,
          q: params.q,
          problems: params.problems,
        }}
        uploadTarget={uploadTarget}
      />
    </Suspense>
  );
}
