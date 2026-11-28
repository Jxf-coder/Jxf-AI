import { headers } from "next/headers";
import type { ReactNode } from "react";

import { InlineMessage } from "@/components/knowledge/InlineMessage";
import {
  badge,
  badgeRow,
  headerRow,
  pageSubtitle,
  pageTitle,
  pageWrap,
} from "@/components/knowledge/tokens";
import { aiStatus } from "@/lib/ai/openai";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { loadKnowledgeStats } from "@/lib/knowledge/stats";
import { loadWorkspaceTree } from "@/lib/knowledge/workspace";
import { authorize } from "@/lib/permissions/authorize";
import { resolveContextPermissions } from "@/lib/permissions/server";
import type { ResolvedPermissions } from "@/types/permission";

import { StatBar } from "./_components/StatBar";
import { TabNav } from "./_components/TabNav";
import { WorkspaceTree } from "./_components/WorkspaceTree";

export const dynamic = "force-dynamic";

/**
 * 知识库持久布局：左侧目录 + 统计条 + 页签栏常驻。
 *
 * 在知识库内部切换页签只替换 children（页签内容），不会重新查询 stats 与 tree；
 * 目录搜索表单是原生 GET，提交或刷新整页时布局会重新取数；
 * 知识库内的写操作走 revalidatePath("/knowledge") + router.refresh()，
 * 组织架构（部门 / 岗位）变更同样会失效该路径，因此重进或刷新时目录与统计自动同步。
 */
export default async function KnowledgeLayout({ children }: { children: ReactNode }) {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  const canRead = await withUserContext(context, async (client) => {
    let actor: ResolvedPermissions | null = null;
    try {
      actor = await resolveContextPermissions(client, context);
    } catch {
      actor = null;
    }
    return actor ? authorize(actor, "knowledge:read").allowed : false;
  });

  const header = (
    <header className={headerRow}>
      <div>
        <h1 className={pageTitle}>知识库</h1>
        <p className={pageSubtitle}>
          上传文档 → 解析分块 → 知识卡确认 → 单轮问答。资料统一进入公司共享，同租户可跨部门查阅。
        </p>
      </div>
    </header>
  );

  if (!canRead) {
    return (
      <section className={pageWrap}>
        {header}
        <InlineMessage tone="error">当前账号没有「知识库查看」权限，请联系 L1 管理员授权。</InlineMessage>
      </section>
    );
  }

  const ai = aiStatus();
  const [stats, tree] = await Promise.all([
    loadKnowledgeStats(context),
    loadWorkspaceTree(context),
  ]);

  const regressionFailed =
    stats.lastRegression && stats.lastRegression.passed < stats.lastRegression.total
      ? stats.lastRegression.total - stats.lastRegression.passed
      : 0;

  return (
    <section className={pageWrap}>
      {header}

      <div className={`${badgeRow} mt-4`}>
        <span className={ai.embeddingEnabled ? badge("ok") : badge("warn")}>
          向量检索 · {ai.embeddingEnabled ? `${ai.embeddingModel} 已启用` : "未配置（仅关键词）"}
        </span>
        <span className={ai.chatEnabled ? badge("ok") : badge("warn")}>
          顾问问答 · {ai.chatEnabled ? ai.chatModel : "未启用"}
        </span>
        <span className={ai.chatEnabled ? badge("ok") : badge("warn")}>
          巡读抽取 · {ai.chatEnabled ? ai.fastModel : "未启用"}
        </span>
      </div>

      <div className="mt-5 grid gap-4 lg:grid-cols-[260px_minmax(0,1fr)] lg:items-start">
        <WorkspaceTree tree={tree} />

        <div className="min-w-0">
          <StatBar stats={stats} />

          <TabNav
            counts={{
              cards: stats.pendingCards,
              gaps: stats.gapsOpen,
              qa: stats.qaFlagged,
              regression: regressionFailed,
            }}
          />

          {children}
        </div>
      </div>
    </section>
  );
}
