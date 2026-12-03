import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";

import {
  headerRow,
  linkBtn,
  pageSubtitle,
  pageTitle,
  pageWrap,
} from "@/components/knowledge/tokens";
import { Alert } from "@/components/ui/alert";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { PIPELINE_EVENT_LABELS, PIPELINE_EVENT_TYPES } from "@/lib/pipeline-events";
import { getPipeline, listPipelineRuns } from "@/lib/pipelines";
import { authorize } from "@/lib/permissions/authorize";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { PipelineDetailClient } from "./PipelineDetailClient";

export const dynamic = "force-dynamic";

export default async function PipelineDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  const header = (
    <header className={headerRow}>
      <div>
        <Link className={`${linkBtn} text-[11px]`} href="/pipelines">
          ← 自动化产线
        </Link>
        <h1 className={`${pageTitle} mt-1`}>产线详情</h1>
        <p className={pageSubtitle}>
          这一页只属于单条产线：步骤、触发配置与它自己的运行记录。运行仍只派第一步。
        </p>
      </div>
    </header>
  );

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        {header}
        <Alert tone="warning" className="mt-5">
          当前账号没有有效任用，无法使用产线。
        </Alert>
      </section>
    );
  }

  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    notFound();
  }

  const permissions = await withUserContext(context, (client) =>
    resolveContextPermissions(client, context),
  );
  if (!authorize(permissions, "pipeline:use").allowed) {
    return (
      <section className={pageWrap}>
        {header}
        <Alert tone="warning" className="mt-5">
          缺少「运行产线」权限，请联系管理员授权。
        </Alert>
      </section>
    );
  }
  const canManage = authorize(permissions, "pipeline:manage").allowed;

  const pipeline = await getPipeline(context, id);
  if (!pipeline) {
    notFound();
  }
  const runs = await listPipelineRuns(context, 50, pipeline.id);

  return (
    <section className={pageWrap}>
      {header}
      <div className="mt-5">
        <PipelineDetailClient
          pipeline={pipeline}
          runs={runs}
          canManage={canManage}
          eventOptions={PIPELINE_EVENT_TYPES.map((value) => ({
            value,
            label: PIPELINE_EVENT_LABELS[value],
          }))}
        />
      </div>
    </section>
  );
}
