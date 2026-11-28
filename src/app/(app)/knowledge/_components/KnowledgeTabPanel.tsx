import dynamic from "next/dynamic";

import { InlineMessage } from "@/components/knowledge/InlineMessage";
import type { UserContext } from "@/lib/db/user-context";
import { withUserContext } from "@/lib/db/user-context";
import { formatFileSizeLimit, maxFileBytes } from "@/lib/knowledge/ingest";
import {
  isUuid,
  loadCardDetail,
  loadDocumentContent,
  loadKnowledgeGraph,
} from "@/lib/knowledge/workspace";
import { listNeedsOcrDocuments } from "@/lib/knowledge/ocr";
import { listShareRequests } from "@/lib/knowledge/share";
import type { UploadTarget, UploadTargetError } from "@/lib/knowledge/upload-target";

import type { KnowledgeTab } from "./tab-defs";

/**
 * 页签内容按需加载：每个页签模块单独成 chunk，只有当前页签会被编译/下发。
 * 八个页签互不依赖，默认页签不再连带加载其余七个页签的组件与客户端依赖。
 */
const ScoutTab = dynamic(() => import("./ScoutTab").then((mod) => mod.ScoutTab));
const WorkspaceEditor = dynamic(() => import("./WorkspaceEditor").then((mod) => mod.WorkspaceEditor));
const GraphView = dynamic(() => import("./GraphView").then((mod) => mod.GraphView));
const CardsTab = dynamic(() => import("./CardsTab").then((mod) => mod.CardsTab));
const GapsTab = dynamic(() => import("./GapsTab").then((mod) => mod.GapsTab));
const RegressionTab = dynamic(() => import("./RegressionTab").then((mod) => mod.RegressionTab));
const QaTab = dynamic(() => import("./QaTab").then((mod) => mod.QaTab));
const RouteStatsTab = dynamic(() => import("./RouteStatsTab").then((mod) => mod.RouteStatsTab));
const ExperienceJobsTab = dynamic(() => import("./ExperienceJobsTab").then((mod) => mod.ExperienceJobsTab));
const MetaTab = dynamic(() => import("./MetaTab").then((mod) => mod.MetaTab));

interface RunRow {
  id: string;
  kind: string;
  status: "draft" | "running" | "done" | "failed" | "revoked";
  goal: string | null;
  counts: Record<string, number>;
  created_at: Date;
  department_name: string;
  creator_name: string | null;
}

export interface KnowledgeTabPanelProps {
  context: UserContext;
  canWrite: boolean;
  aiEnabled: boolean;
  tab: KnowledgeTab;
  params: {
    doc?: string;
    card?: string;
    folder?: string;
    /** 上传目标的产品类别 id（与卡片筛选的 category 文本区分） */
    productCategory?: string;
    gapStatus?: string;
    missing?: string;
    status?: string;
    kind?: string;
    category?: string;
    product?: string;
    q?: string;
    problems?: string;
  };
  uploadTarget: UploadTarget | UploadTargetError | null;
}

/**
 * 页签内容：只有当前页签需要的查询在这里执行（OCR 待办 / 共享审批 / 入库批次 / 图谱 / 文档详情），
 * 由页面外层 Suspense 流式补齐，不阻塞左侧目录与统计条。
 */
export async function KnowledgeTabPanel({
  context,
  canWrite,
  aiEnabled,
  tab,
  params,
  uploadTarget,
}: KnowledgeTabPanelProps) {
  const isScout = tab === "scout";
  const isL1 = context.accessLevel === "L1";

  if (!isScout) {
    return (
      <>
        {tab === "qa" ? <QaTab context={context} aiEnabled={aiEnabled} /> : null}

        {tab === "gaps" ? (
          <GapsTab context={context} canWrite={canWrite} statusParam={params.gapStatus} />
        ) : null}

        {tab === "regression" ? (
          <RegressionTab context={context} canWrite={canWrite} />
        ) : null}

        {tab === "routes" ? <RouteStatsTab context={context} /> : null}

        {tab === "jobs" ? <ExperienceJobsTab context={context} /> : null}

        {tab === "cards" ? <CardsTab context={context} searchParams={params} /> : null}

        {tab === "meta" ? (
          <MetaTab context={context} canWrite={canWrite} missingOnly={params.missing === "1"} />
        ) : null}
      </>
    );
  }

  const [needsOcr, shareRequests, runs, document, card, graph] = await Promise.all([
    listNeedsOcrDocuments(context),
    isL1 ? listShareRequests(context) : Promise.resolve([]),
    withUserContext(context, (client) =>
      client.query<RunRow>(
        `select r.id, r.kind, r.status, r.goal, r.counts, r.created_at,
                dep.name as department_name, u.name as creator_name
           from ingest_runs r
           join departments dep on dep.id = r.department_id
           left join users u on u.id = r.created_by
          order by r.created_at desc
          limit 30`,
      ),
    ).then((result) => result.rows),
    isUuid(params.doc) ? loadDocumentContent(context, params.doc) : null,
    isUuid(params.card) ? loadCardDetail(context, params.card) : null,
    // 图谱只在既没有选中文档、也没有选中卡片时才是默认视图
    !params.doc && !params.card ? loadKnowledgeGraph(context) : null,
  ]);

  const wantsDocument = Boolean(params.doc);
  const wantsCard = Boolean(params.card);
  return (
    <>
      <details
        open={Boolean(params.folder || params.productCategory)}
        className="mb-4 rounded-2xl border border-hairline bg-white px-4 py-3 shadow-card"
      >
        <summary className="cursor-pointer text-[13px] font-medium text-zinc-800 transition-colors hover:text-zinc-950">
          上传文档与入库批次
          {needsOcr.length > 0 ? ` · 待 OCR ${needsOcr.length}` : ""}
          {shareRequests.length > 0 ? ` · 共享待审 ${shareRequests.length}` : ""}
        </summary>
        <div className="mt-3">
          <ScoutTab
            canWrite={canWrite}
            needsOcr={needsOcr}
            target={uploadTarget}
            isL1={isL1}
            maxFileLabel={formatFileSizeLimit(maxFileBytes())}
            shareRequests={shareRequests}
            runs={runs.map((run) => ({
              id: run.id,
              status: run.status,
              goal: run.goal,
              counts: run.counts,
              createdAt: run.created_at.toISOString(),
              creatorName: run.creator_name,
            }))}
          />
        </div>
      </details>

      {document ? (
        <WorkspaceEditor
          key={document.id}
          mode="document"
          document={document}
          canWrite={canWrite}
          aiEnabled={aiEnabled}
        />
      ) : card ? (
        <WorkspaceEditor key={card.id} mode="card" card={card} canWrite={canWrite} />
      ) : wantsDocument || wantsCard ? (
        <InlineMessage tone="error">找不到该条目，或当前部门无权查看。</InlineMessage>
      ) : graph ? (
        <GraphView data={graph} />
      ) : null}
    </>
  );
}
