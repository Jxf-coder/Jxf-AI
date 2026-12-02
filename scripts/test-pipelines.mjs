/**
 * 自动化产线验收：定义、首步派活、链式推进、可选步骤、产物传递与定时触发。
 *
 * 会创建真实 work_item 与 queued run；请在测试前停止 worker 避免被领取：
 *   docker stop jxf-ai-worker-app-1
 *   npm run test:pipelines
 *   docker start jxf-ai-worker-app-1
 */
import { Client } from "pg";

import {
  archivePipeline as archivePipelineDefinition,
  createPipeline,
  getPipelineRunDetail,
  listPipelineRuns,
  listPipelines,
  publishPipeline,
  runPipeline,
} from "../src/lib/pipelines.ts";
import { advancePipelineRuns, applyPrevious, sweepScheduledPipelines } from "../src/lib/pipeline-runner.ts";
import {
  decidePipelineGate,
  listPendingPipelineGates,
} from "../src/lib/pipeline-gates.ts";
import {
  createAutomationTask,
  listAutomationTasks,
  setAutomationTaskEnabled,
  sweepAutomationTasks,
  updateAutomationTask,
} from "../src/lib/automation.ts";
import { listEmployeeAssets } from "../src/lib/employee-assets.ts";
import { capturePipelineRunExperience } from "../src/lib/knowledge/experience/collectors.ts";
import { archivePipelineRunDeliverables } from "../src/lib/knowledge/pipeline-archive.ts";
import { reviewWorkItem } from "../src/lib/work-items.ts";
import {
  dispatchPipelineEvents,
  publishPipelineEvent,
  setPipelineEventSubscription,
} from "../src/lib/pipeline-events.ts";
import {
  disableWebhook,
  hashWebhookToken,
  lookupWebhookPipeline,
  rotateWebhookToken,
  verifyWebhookToken,
} from "../src/lib/pipelines-webhook.ts";
import { POST as webhookPost } from "../src/app/api/webhooks/pipelines/[id]/route.ts";

const TENANT = process.env.JXF_TENANT_ID;
const HOST = process.env.SEED_DB_HOST ?? "127.0.0.1";
const PORT = process.env.SEED_DB_PORT ?? process.env.POSTGRES_PORT ?? "5432";
const DB = process.env.POSTGRES_DB;
const OWNER_URL = `postgresql://${process.env.JXF_OWNER_USER}:${process.env.JXF_OWNER_PASSWORD}@${HOST}:${PORT}/${DB}`;

let passed = 0;
let failed = 0;

function check(name, condition, detail = "") {
  if (condition) {
    passed += 1;
    console.log(`[PASS] ${name}`);
    return;
  }
  failed += 1;
  console.error(`[FAIL] ${name}${detail ? ` :: ${detail}` : ""}`);
}

async function loadActor(client, level) {
  const { rows } = await client.query(
    `select m.user_id, m.id as membership_id, m.department_id, d.name as department_name, m.access_level
       from memberships m
       join departments d on d.id = m.department_id
      where m.tenant_id = $1 and m.status = 'active' and m.access_level = $2
      order by m.created_at
      limit 1`,
    [TENANT, level],
  );
  return rows[0] ?? null;
}

async function buildContext(client, actor) {
  const version = await client.query("select app.user_permission_version($1) as version", [
    actor.user_id,
  ]);
  return {
    userId: actor.user_id,
    tenantId: TENANT,
    activeMembership: {
      id: actor.membership_id,
      departmentId: actor.department_id,
      departmentName: actor.department_name,
      level: actor.access_level,
      title: "",
    },
    activeMemberships: [],
    activeMembershipId: actor.membership_id,
    activeDepartmentId: actor.department_id,
    activeDepartmentName: actor.department_name,
    membershipDepartmentIds: [actor.department_id],
    departmentIds: [actor.department_id],
    subtreeDepartmentIds: [actor.department_id],
    accessLevel: actor.access_level,
    permissionVersion: Number(version.rows[0]?.version ?? 0),
  };
}

async function workItem(owner, id) {
  const { rows } = await owner.query(
    `select id, status, brief, current_run_id, deliverable->>'text' as text
       from work_items where id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

async function finishWorkItem(owner, id, status, text = "") {
  await owner.query(
    `update work_items
        set status = $2::work_item_status,
            deliverable = case when $3::text = '' then deliverable else jsonb_build_object('text', $3::text) end,
            updated_at = now()
      where id = $1`,
    [id, status, text],
  );
}

/**
 * 冻结刚创建的执行（queued → done），避免并行运行的 worker 在断言前改写工作项状态。
 * 只影响本次测试创建的工作项对应的 run。
 */
async function freezeRun(owner, workItemId) {
  await owner.query(
    `update runs
        set status = 'done', finished_at = now()
      where id = (select current_run_id from work_items where id = $1)
        and status = 'queued'`,
    [workItemId],
  );
}

async function main() {
  if (!TENANT || !DB || !process.env.JXF_OWNER_USER || !process.env.JXF_APP_USER) {
    throw new Error("缺少数据库环境变量，请用 npm run test:pipelines 执行");
  }

  const owner = new Client({ connectionString: OWNER_URL, application_name: "jxf-pipelines-test" });
  await owner.connect();

  const l1Actor = await loadActor(owner, "L1");
  const l2Actor = await loadActor(owner, "L2");
  if (!l1Actor) {
    throw new Error("需要至少一位有效 L1");
  }

  const stamp = Date.now();
  let employeeId = null;
  const pipelineIds = [];
  const workItemIds = [];
  const runIds = [];
  const eventIds = [];
  const automationTaskIds = [];
  /** 经验队列清理：source_id 指向测试产线运行 / 工作项 */
  const experienceSourceIds = [];
  /** 产线归档卡清理 */
  const archivedCardIds = [];
  let hooks = null;

  try {
    const employee = await owner.query(
      `insert into ai_employees (tenant_id, slug, name, status, created_by)
       values ($1, $2, $3, 'active', $4)
       returning id`,
      [TENANT, `pipeline-test-${stamp}`, `产线测试员工 ${stamp}`, l1Actor.user_id],
    );
    employeeId = employee.rows[0].id;
    await owner.query(
      `insert into ai_employee_grants (tenant_id, ai_employee_id, department_id, capability, created_by)
       values ($1, $2, $3, 'use', $4)`,
      [TENANT, employeeId, l1Actor.department_id, l1Actor.user_id],
    );

    const l1 = await buildContext(owner, l1Actor);
    hooks = { resolveContext: async () => l1 };

    // ------------------------------------------------------------------
    // 0. 数据层：发布态回填与新列默认值
    // ------------------------------------------------------------------
    const backfill = await owner.query(
      `select count(*)::int as total,
              count(*) filter (where published_at is not null)::int as published
         from pipelines`,
    );
    check(
      "存量产线已回填发布态",
      backfill.rows[0]?.total === backfill.rows[0]?.published,
      JSON.stringify(backfill.rows[0]),
    );
    const columnDefaults = await owner.query(
      `select column_name, column_default, is_nullable
         from information_schema.columns
        where table_schema = 'public' and table_name = 'pipelines'
          and column_name in ('params', 'published_at', 'archived_at', 'definition_version', 'config')`,
    );
    check(
      "pipelines 新列齐全",
      columnDefaults.rowCount === 5,
      JSON.stringify(columnDefaults.rows.map((row) => row.column_name)),
    );
    const runColumns = await owner.query(
      `select column_name
         from information_schema.columns
        where table_schema = 'public' and table_name = 'pipeline_runs'
          and column_name in ('params', 'next_retry_at', 'step_attempts', 'is_preview', 'blocked_step_index')`,
    );
    check(
      "pipeline_runs 新列齐全",
      runColumns.rowCount === 5,
      JSON.stringify(runColumns.rows.map((row) => row.column_name)),
    );

    // ------------------------------------------------------------------
    // 1. 链式推进：首步派发 → 完成 → 带产物派下一步 → 可选步骤失败跳过
    // ------------------------------------------------------------------
    const chainTitles = [`整理数据 ${stamp}`, `生成摘要 ${stamp}`, `输出终稿 ${stamp}`];
    const pipeline = await createPipeline(l1, {
      name: `产线测试 ${stamp}`,
      description: "自动化测试创建的临时产线",
      scheduleIntervalMinutes: null,
      params: {
        type: "object",
        properties: { topic: { type: "string", title: "主题" } },
      },
      config: { executionMode: "auto", defaultTimeoutMinutes: 15 },
      steps: [
        { title: chainTitles[0], brief: "整理{{param.topic}}并输出要点", aiEmployeeId: employeeId, aiEmployeeName: "产线测试员工" },
        {
          title: chainTitles[1],
          brief: "基于{{param.topic}}与上一步结果生成三层摘要：{{previous}}",
          aiEmployeeId: employeeId,
          aiEmployeeName: "产线测试员工",
          optional: true,
        },
        { title: chainTitles[2], brief: "基于摘要输出 200 字终稿", aiEmployeeId: employeeId, aiEmployeeName: "产线测试员工" },
      ],
    });
    pipelineIds.push(pipeline.id);
    check("L1 可创建产线", pipeline.steps.length === 3 && pipeline.enabled);
    check("可选步骤标记已保存", pipeline.steps[1]?.optional === true);

    const listed = await listPipelines(l1);
    check("L1 可见新建产线", listed.some((item) => item.id === pipeline.id));

    check("草稿产线默认未发布", pipeline.status === "draft" && pipeline.publishedAt === null);
    check(
      "参数 Schema 已保存",
      pipeline.params?.properties?.topic?.type === "string",
      JSON.stringify(pipeline.params),
    );
    check(
      "执行配置已保存",
      pipeline.config.executionMode === "auto" && pipeline.config.defaultTimeoutMinutes === 15,
      JSON.stringify(pipeline.config),
    );
    check(
      "步骤策略已归一",
      pipeline.steps[0]?.gate === "none" &&
        pipeline.steps[0]?.onFailure === "stop" &&
        pipeline.steps[0]?.maxAttempts === 1,
      JSON.stringify(pipeline.steps[0]),
    );

    let invalidParams = false;
    try {
      await createPipeline(l1, {
        name: `非法参数产线 ${stamp}`,
        params: { type: "object", properties: { bad: { $ref: "#/definitions/x" } } },
        steps: [
          { title: "非法参数步骤", brief: "x", aiEmployeeId: employeeId, aiEmployeeName: "产线测试员工" },
        ],
      });
    } catch {
      invalidParams = true;
    }
    check("非法参数 Schema 被拒绝", invalidParams);

    const publishedView = await publishPipeline(l1, pipeline.id);
    check(
      "发布推进定义版本",
      publishedView.status === "published" && publishedView.definitionVersion === 2,
      JSON.stringify({ status: publishedView.status, version: publishedView.definitionVersion }),
    );
    const republished = await publishPipeline(l1, pipeline.id);
    check("重复发布不重复推进版本", republished.definitionVersion === 2);
    const archivedView = await archivePipelineDefinition(l1, pipeline.id);
    check(
      "归档标记生效",
      archivedView.status === "archived" && archivedView.archivedAt !== null,
      JSON.stringify({ status: archivedView.status, archivedAt: archivedView.archivedAt }),
    );
    const restoredPublish = await publishPipeline(l1, pipeline.id);
    check(
      "重新发布解除归档",
      restoredPublish.status === "published" && restoredPublish.archivedAt === null,
    );

    const requiredParamPipeline = await createPipeline(l1, {
      name: `必填参数产线 ${stamp}`,
      params: {
        type: "object",
        properties: { topic: { type: "string", title: "主题" } },
        required: ["topic"],
      },
      steps: [
        {
          title: `必填参数步骤 ${stamp}`,
          brief: "整理{{param.topic}}",
          aiEmployeeId: employeeId,
          aiEmployeeName: "产线测试员工",
        },
      ],
    });
    pipelineIds.push(requiredParamPipeline.id);
    await publishPipeline(l1, requiredParamPipeline.id);

    let missingParam = false;
    try {
      await runPipeline(l1, requiredParamPipeline.id);
    } catch (error) {
      missingParam = error instanceof Error && /运行参数不合法/.test(error.message);
    }
    check("必填运行参数缺失被拒绝", missingParam);

    const result = await runPipeline(l1, pipeline.id, {
      params: { topic: "本季度销售数据" },
    });
    check(
      "运行只派第一步",
      result.workItemIds.length === 1 && result.nextStepIndex === 1 && result.failedStep === null,
    );
    check("运行触发方式为手动", result.trigger === "manual");
    workItemIds.push(...result.workItemIds);
    for (const id of result.workItemIds) {
      await freezeRun(owner, id);
    }

    const runDetail = await getPipelineRunDetail(l1, result.runId);
    check(
      "运行详情返回参数快照与逐步状态",
      runDetail?.params.topic === "本季度销售数据" &&
        runDetail.steps.length === pipeline.steps.length &&
        Boolean(runDetail.steps[0]?.workItemStatus),
      JSON.stringify({ params: runDetail?.params, steps: runDetail?.steps.length }),
    );

    // 卡点唯一索引：同一步骤只允许一个 pending
    await owner.query(
      `insert into pipeline_run_gates (tenant_id, department_id, pipeline_run_id, step_index, step_title)
       values ($1, $2, $3, 0, $4)`,
      [TENANT, l1Actor.department_id, result.runId, "卡点步骤"],
    );
    let duplicateGate = false;
    try {
      await owner.query(
        `insert into pipeline_run_gates (tenant_id, department_id, pipeline_run_id, step_index, step_title)
         values ($1, $2, $3, 0, $4)`,
        [TENANT, l1Actor.department_id, result.runId, "重复卡点"],
      );
    } catch {
      duplicateGate = true;
    }
    check("同一步骤只允许一个待处理卡点", duplicateGate);

    // 定时任务：间隔越界被约束拒绝，合法值可创建
    let invalidTask = false;
    try {
      await owner.query(
        `insert into automation_tasks
           (tenant_id, department_id, name, employee_id, prompt, schedule_interval_minutes, created_by)
         values ($1, $2, $3, $4, '巡检', 1, $5)`,
        [TENANT, l1Actor.department_id, `越界任务 ${stamp}`, employeeId, l1Actor.user_id],
      );
    } catch {
      invalidTask = true;
    }
    check("定时任务间隔越界被拒绝", invalidTask);
    const task = await owner.query(
      `insert into automation_tasks
         (tenant_id, department_id, name, employee_id, prompt, schedule_interval_minutes, created_by)
       values ($1, $2, $3, $4, '巡检', 5, $5)
       returning id`,
      [TENANT, l1Actor.department_id, `定时任务 ${stamp}`, employeeId, l1Actor.user_id],
    );
    check("定时任务可创建", task.rowCount === 1);
    if (task.rows[0]?.id) {
      await owner.query("delete from automation_tasks where id = $1", [task.rows[0].id]);
    }

    let runs = await listPipelineRuns(l1);
    let target = runs.find((item) => item.id === result.runId);
    const counted =
      (target?.activeCount ?? 0) +
      (target?.reviewCount ?? 0) +
      (target?.doneCount ?? 0) +
      (target?.failedCount ?? 0);
    check(
      "运行记录聚合到已派出的 1 个步骤",
      target?.workItemIds.length === 1 && counted === 1,
      JSON.stringify({ counted, target }),
    );

    let first = await workItem(owner, result.workItemIds[0]);
    check(
      "第一步工作项已进入队列",
      ["queued", "running"].includes(first?.status ?? "") && Boolean(first?.current_run_id),
      first?.status ?? "missing",
    );
    check(
      "步骤说明已注入运行参数",
      first?.brief.includes("本季度销售数据") === true && first?.brief.includes("{{param.topic}}") === false,
      first?.brief ?? "",
    );
    const paramSnapshot = await owner.query(
      "select params, is_preview from pipeline_runs where id = $1",
      [result.runId],
    );
    check(
      "运行记录保存参数快照",
      paramSnapshot.rows[0]?.params?.topic === "本季度销售数据" &&
        paramSnapshot.rows[0]?.is_preview === false,
      JSON.stringify(paramSnapshot.rows[0]),
    );
    if (first?.current_run_id) {
      runIds.push(first.current_run_id);
    }

    await finishWorkItem(owner, result.workItemIds[0], "done", "第一步交付：销售额 120 万");
    const advanced = await advancePipelineRuns(owner, hooks, { runIds: [result.runId] });
    check("上一步完成后推进下一步", advanced[0]?.action === "dispatched" && advanced[0]?.step === chainTitles[1]);

    let runRow = await owner.query(
      "select work_item_ids, next_step_index from pipeline_runs where id = $1",
      [result.runId],
    );
    check("运行记录推进到第 2 步", runRow.rows[0]?.next_step_index === 2);

    const secondId = runRow.rows[0].work_item_ids[1];
    workItemIds.push(secondId);
    await freezeRun(owner, secondId);
    const second = await workItem(owner, secondId);
    check("第二步引用了上一步交付", second?.brief.includes("销售额 120 万") === true, second?.brief ?? "");
    check(
      "后续步骤继续注入运行参数",
      second?.brief.includes("本季度销售数据") === true,
      second?.brief ?? "",
    );
    check("第二步未残留占位符", second?.brief.includes("{{previous}}") === false);
    if (second?.current_run_id) {
      runIds.push(second.current_run_id);
    }

    // 可选步骤失败 → 跳过并继续第 3 步
    await finishWorkItem(owner, secondId, "failed");
    const skipped = await advancePipelineRuns(owner, hooks, { runIds: [result.runId] });
    check("可选步骤失败后跳过并继续", skipped[0]?.action === "skipped" && skipped[0]?.step === chainTitles[2]);

    runRow = await owner.query(
      "select work_item_ids, next_step_index, skipped_steps, failed_step, finished_at from pipeline_runs where id = $1",
      [result.runId],
    );
    const thirdId = runRow.rows[0].work_item_ids[2];
    workItemIds.push(thirdId);
    await freezeRun(owner, thirdId);
    check("跳过步骤已记录", (runRow.rows[0].skipped_steps ?? []).includes(chainTitles[1]));
    check("整条产线未被标记失败", runRow.rows[0].failed_step === null);

    await finishWorkItem(owner, thirdId, "done", "终稿");
    const completed = await advancePipelineRuns(owner, hooks, { runIds: [result.runId] });
    // worker 可能刚好在跑最后一步：此时本轮返回 waiting 也正确（不会重复派活）
    check(
      "最后一步后不再派发新步骤",
      completed[0]?.action === "completed" || completed[0]?.action === "waiting",
      completed[0]?.action ?? "missing",
    );

    runs = await listPipelineRuns(l1);
    target = runs.find((item) => item.id === result.runId);
    // worker 可能在并行执行后续工作项，状态可能是 running / waiting_review；
    // 这里只验证「可选步骤的失败没有被误判为整条产线失败」
    check(
      "跳过步骤已展示且未误判为失败",
      target?.skippedSteps.includes(chainTitles[1]) === true && target?.status !== "partial",
      target ? `status=${target.status}` : "missing",
    );

    // ------------------------------------------------------------------
    // 2. 非可选步骤失败 → 整条产线停止
    // ------------------------------------------------------------------
    const strict = await createPipeline(l1, {
      name: `严格产线 ${stamp}`,
      steps: [
        {
          title: `严格第一步 ${stamp}`,
          brief:
            "第一步：核对合同条款、金额与交付节点，逐条比对附件与正文的一致性；" +
            "发现不一致时必须引用原文位置说明差异，并给出可执行的修订建议，禁止直接改写原文结论。" +
            "完成后输出核对清单与风险点，交付前自查数字是否都能在原文中找到出处。",
          aiEmployeeId: employeeId,
          aiEmployeeName: "产线测试员工",
        },
        {
          title: `严格第二步 ${stamp}`,
          brief:
            "第二步：基于核对清单生成终稿，逐条回应风险点并标注引用位置；" +
            "无法核对的内容必须显式标注待补充，不得编造数字或来源。" +
            "输出前再次检查所有结论是否可由原文直接支撑。",
          aiEmployeeId: employeeId,
          aiEmployeeName: "产线测试员工",
        },
      ],
    });
    pipelineIds.push(strict.id);

    let draftBlocked = false;
    try {
      await runPipeline(l1, strict.id);
    } catch (error) {
      draftBlocked = error instanceof Error && error.message.includes("尚未发布");
    }
    check("草稿产线不能正式运行", draftBlocked);

    const previewRun = await runPipeline(l1, strict.id, { preview: true });
    check(
      "草稿产线可试跑",
      previewRun.preview === true && previewRun.workItemIds.length === 1,
      JSON.stringify(previewRun),
    );
    const previewRow = await owner.query(
      "select is_preview from pipeline_runs where id = $1",
      [previewRun.runId],
    );
    check("试跑记录标记 is_preview", previewRow.rows[0]?.is_preview === true);
    for (const id of previewRun.workItemIds) {
      workItemIds.push(id);
      await freezeRun(owner, id);
      const item = await workItem(owner, id);
      if (item?.current_run_id) {
        runIds.push(item.current_run_id);
      }
    }

    await publishPipeline(l1, strict.id);
    const strictRun = await runPipeline(l1, strict.id);
    workItemIds.push(...strictRun.workItemIds);
    for (const id of strictRun.workItemIds) {
      await freezeRun(owner, id);
    }
    const strictItem = await workItem(owner, strictRun.workItemIds[0]);
    if (strictItem?.current_run_id) {
      runIds.push(strictItem.current_run_id);
    }
    await finishWorkItem(owner, strictRun.workItemIds[0], "failed");
    const stopped = await advancePipelineRuns(owner, hooks, { runIds: [strictRun.runId] });
    check("非可选步骤失败即停止", stopped[0]?.action === "failed");
    const failureReflections = await listEmployeeAssets(l1, employeeId);
    check(
      "失败运行自动生成员工反思草稿",
      failureReflections.some(
        (asset) =>
          asset.kind === "reflection" &&
          asset.status === "draft" &&
          asset.sourceType === "pipeline_run" &&
          asset.sourceId === strictRun.runId,
      ),
      JSON.stringify(failureReflections.map((asset) => asset.title)),
    );
    const strictRow = await owner.query(
      "select failed_step, finished_at, next_step_index from pipeline_runs where id = $1",
      [strictRun.runId],
    );
    check(
      "失败步骤与收口时间已写入",
      strictRow.rows[0]?.failed_step === `严格第一步 ${stamp}` &&
        Boolean(strictRow.rows[0]?.finished_at) &&
        strictRow.rows[0]?.next_step_index === 1,
    );

    // ------------------------------------------------------------------
    // 2.1 失败产线 → 经验队列（worker 异步提炼）
    // ------------------------------------------------------------------
    experienceSourceIds.push(strictRun.runId);
    const pipelineJobs = await owner.query(
      `select id, channel, source_type, status from experience_jobs
        where tenant_id = $1 and source_id = $2`,
      [TENANT, strictRun.runId],
    );
    check(
      "失败产线入队经验 job",
      pipelineJobs.rowCount === 1 && pipelineJobs.rows[0]?.channel === "pipeline",
      JSON.stringify(pipelineJobs.rows),
    );

    await owner.query("begin");
    try {
      await capturePipelineRunExperience(owner, strictRun.runId);
      await owner.query("commit");
    } catch (error) {
      await owner.query("rollback").catch(() => undefined);
      throw error;
    }
    const pipelineJobsAgain = await owner.query(
      `select count(*)::int as count from experience_jobs
        where tenant_id = $1 and source_id = $2`,
      [TENANT, strictRun.runId],
    );
    check("同一 run 重复采集只累计次数、不重复入队", pipelineJobsAgain.rows[0]?.count === 1);

    // ------------------------------------------------------------------
    // 2.2 工作项退回 → 经验队列（证据来自验收备注与交付原文）
    // ------------------------------------------------------------------
    const reviewItem = await owner.query(
      `insert into work_items
         (tenant_id, department_id, title, brief, input, ai_employee_id,
          assigned_by, reviewer_id, status, deliverable)
       values ($1, $2, $3, $4, '{}'::jsonb, $5, $6, $6, 'waiting_review', $7::jsonb)
       returning id`,
      [
        TENANT,
        l1Actor.department_id,
        `验收测试工作项 ${stamp}`,
        "核对交付物是否可引用、数字是否可核对",
        employeeId,
        l1Actor.user_id,
        JSON.stringify({
          text: `交付正文：${"本段用于模拟无法核对的数字与结论。".repeat(20)}`,
        }),
      ],
    );
    const reviewItemId = reviewItem.rows[0].id;
    workItemIds.push(reviewItemId);
    experienceSourceIds.push(reviewItemId);
    await reviewWorkItem(
      l1,
      reviewItemId,
      "return",
      `退回原因：${"交付物缺少可核对来源，必须补充原文引用后再提交。".repeat(6)}`,
    );
    const reviewJobs = await owner.query(
      `select id, channel, source_type from experience_jobs
        where tenant_id = $1 and source_id = $2`,
      [TENANT, reviewItemId],
    );
    check(
      "退回工作项入队经验 job",
      reviewJobs.rowCount === 1 &&
        reviewJobs.rows[0]?.channel === "review" &&
        reviewJobs.rows[0]?.source_type === "work_item_return",
      JSON.stringify(reviewJobs.rows),
    );

    // ------------------------------------------------------------------
    // 2.3 产线收口强制归档：声明目录后把交付物归档为待确认卡片
    // ------------------------------------------------------------------
    const archivePipeline = await createPipeline(l1, {
      name: `归档产线 ${stamp}`,
      archiveFolder: "08-retro",
      steps: [
        {
          title: `归档步骤 ${stamp}`,
          brief: "产出本周复盘交付物",
          aiEmployeeId: employeeId,
          aiEmployeeName: "产线测试员工",
        },
      ],
    });
    pipelineIds.push(archivePipeline.id);
    check("产线归档目录已保存", archivePipeline.archiveFolder === "08-retro");

    let invalidArchive = null;
    try {
      await createPipeline(l1, {
        name: `非法归档产线 ${stamp}`,
        archiveFolder: "02-cards",
        steps: [
          { title: "非法步骤", brief: "x", aiEmployeeId: employeeId, aiEmployeeName: "产线测试员工" },
        ],
      });
    } catch (error) {
      invalidArchive = error;
    }
    check("非法归档目录被拒绝", invalidArchive instanceof Error, String(invalidArchive));

    await publishPipeline(l1, archivePipeline.id);
    const archiveRun = await runPipeline(l1, archivePipeline.id);
    workItemIds.push(...archiveRun.workItemIds);
    for (const id of archiveRun.workItemIds) {
      await freezeRun(owner, id);
    }
    await finishWorkItem(owner, archiveRun.workItemIds[0], "done", "本周复盘结论：交付节奏稳定。");
    const archivedAdvance = await advancePipelineRuns(owner, hooks, { runIds: [archiveRun.runId] });
    check("归档产线正常收口", archivedAdvance[0]?.action === "completed", JSON.stringify(archivedAdvance));

    const archivedCard = await owner.query(
      `select id, folder_key, status, source_channel, route_pending
         from knowledge_cards
        where tenant_id = $1 and dedupe_key = $2`,
      [TENANT, `pipeline_run:${archiveRun.runId}`],
    );
    check(
      "收口后交付物归档到声明目录",
      archivedCard.rowCount === 1 &&
        archivedCard.rows[0]?.folder_key === "08-retro" &&
        archivedCard.rows[0]?.status === "pending" &&
        archivedCard.rows[0]?.source_channel === "pipeline" &&
        archivedCard.rows[0]?.route_pending === false,
      JSON.stringify(archivedCard.rows),
    );
    const archivedCardId = archivedCard.rows[0]?.id;
    if (archivedCardId) {
      archivedCardIds.push(archivedCardId);
    }
    const archiveEvidence = await owner.query(
      `select verified, quote from card_evidence where card_id = $1 and source_kind = 'run'`,
      [archivedCardId],
    );
    check(
      "归档卡带逐字证据",
      archiveEvidence.rowCount >= 1 &&
        archiveEvidence.rows[0]?.verified === true &&
        String(archiveEvidence.rows[0]?.quote ?? "").length > 0,
      JSON.stringify(archiveEvidence.rows),
    );

    const archivedAgain = await archivePipelineRunDeliverables(owner, archiveRun.runId);
    const archivedCount = await owner.query(
      `select count(*)::int as n from knowledge_cards where tenant_id = $1 and dedupe_key = $2`,
      [TENANT, `pipeline_run:${archiveRun.runId}`],
    );
    check(
      "同一运行重复归档不产生第二张卡",
      archivedAgain === null && archivedCount.rows[0]?.n === 1,
      JSON.stringify(archivedCount.rows),
    );

    // ------------------------------------------------------------------
    // 3. 定时触发：到点发起、同窗口不重复
    // ------------------------------------------------------------------
    const scheduled = await createPipeline(l1, {
      name: `定时产线 ${stamp}`,
      scheduleIntervalMinutes: 5,
      steps: [
        { title: `定时第一步 ${stamp}`, brief: "定时任务", aiEmployeeId: employeeId, aiEmployeeName: "产线测试员工" },
        { title: `定时第二步 ${stamp}`, brief: "定时后续", aiEmployeeId: employeeId, aiEmployeeName: "产线测试员工" },
      ],
    });
    pipelineIds.push(scheduled.id);
    check("定时间隔已保存", scheduled.scheduleIntervalMinutes === 5);

    const sweptDraft = await sweepScheduledPipelines(owner, hooks);
    check(
      "未发布产线不被定时触发",
      !sweptDraft.some((item) => item.pipelineId === scheduled.id),
      JSON.stringify(sweptDraft.map((item) => item.pipelineId)),
    );

    await publishPipeline(l1, scheduled.id);
    const swept = await sweepScheduledPipelines(owner, hooks);
    const mine = swept.find((item) => item.pipelineId === scheduled.id);
    check("定时产线到点自动发起", Boolean(mine?.runId) && mine?.error === null, mine?.error ?? "");
    if (mine?.runId) {
      const scheduledRun = await owner.query(
        "select trigger_kind, work_item_ids from pipeline_runs where id = $1",
        [mine.runId],
      );
      check("定时运行记录 trigger=schedule", scheduledRun.rows[0]?.trigger_kind === "schedule");
      for (const id of scheduledRun.rows[0]?.work_item_ids ?? []) {
        workItemIds.push(id);
        await freezeRun(owner, id);
        const item = await workItem(owner, id);
        if (item?.current_run_id) {
          runIds.push(item.current_run_id);
        }
      }
    }
    const sweptAgain = await sweepScheduledPipelines(owner, hooks);
    check("同一时间窗不重复触发", !sweptAgain.some((item) => item.pipelineId === scheduled.id));

    // ------------------------------------------------------------------
    // 4. 产物占位符
    // ------------------------------------------------------------------
    check("占位符替换为交付文本", applyPrevious("基于：{{previous}}", "结论 A") === "基于：结论 A");
    check(
      "无产物时显式说明",
      applyPrevious("基于：{{previous}}", null) === "基于：（上一步没有可用交付物）",
    );
    check("无占位符时原样返回", applyPrevious("直接执行", "无关") === "直接执行");

    // ------------------------------------------------------------------
    // 5. 外部 Webhook
    // ------------------------------------------------------------------
    const rotated = await rotateWebhookToken(l1, pipeline.id);
    check("Webhook 令牌为 64 位十六进制", /^[0-9a-f]{64}$/.test(rotated.token));
    const storedToken = await owner.query(
      "select webhook_enabled, webhook_token_hash, webhook_token_hint from pipelines where id = $1",
      [pipeline.id],
    );
    const tokenRow = storedToken.rows[0];
    check(
      "库内只存令牌哈希与末 4 位",
      tokenRow?.webhook_enabled === true &&
        tokenRow?.webhook_token_hash === hashWebhookToken(rotated.token) &&
        tokenRow?.webhook_token_hash !== rotated.token &&
        tokenRow?.webhook_token_hint === `••••${rotated.token.slice(-4)}`,
    );

    const webhookLookup = await lookupWebhookPipeline(pipeline.id);
    check(
      "Webhook 查询返回启用状态",
      webhookLookup?.webhookEnabled === true && webhookLookup?.enabled === true,
    );
    check("正确令牌校验通过", verifyWebhookToken(webhookLookup, rotated.token));
    check("错误令牌校验失败", !verifyWebhookToken(webhookLookup, "0".repeat(64)));

    const callWebhook = (headers = {}, body = "{}") =>
      webhookPost(
        new Request(`http://127.0.0.1/api/webhooks/pipelines/${pipeline.id}`, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body,
        }),
        { params: Promise.resolve({ id: pipeline.id }) },
      );

    check("缺少令牌返回 401", (await callWebhook()).status === 401);
    check("错误令牌返回 401", (await callWebhook({ "x-jxf-token": "0".repeat(64) })).status === 401);

    const webhookResponse = await callWebhook(
      { "x-jxf-token": rotated.token },
      JSON.stringify({ event: "push" }),
    );
    const webhookBody = await webhookResponse.json();
    check("正确令牌触发运行 202", webhookResponse.status === 202 && Boolean(webhookBody.runId));
    if (webhookBody.runId) {
      const webhookRun = await owner.query(
        "select trigger_kind, trigger_ref, work_item_ids from pipeline_runs where id = $1",
        [webhookBody.runId],
      );
      check(
        "Webhook 运行标注触发来源",
        webhookRun.rows[0]?.trigger_kind === "webhook" &&
          String(webhookRun.rows[0]?.trigger_ref ?? "").startsWith("webhook:"),
      );
      for (const id of webhookRun.rows[0]?.work_item_ids ?? []) {
        workItemIds.push(id);
        await freezeRun(owner, id);
        const item = await workItem(owner, id);
        if (item?.current_run_id) {
          runIds.push(item.current_run_id);
        }
      }
    }

    await disableWebhook(l1, pipeline.id);
    check(
      "停用后 Webhook 返回 404",
      (await callWebhook({ "x-jxf-token": rotated.token })).status === 404,
    );

    // ------------------------------------------------------------------
    // 6. 内部事件总线
    // ------------------------------------------------------------------
    await setPipelineEventSubscription(l1, pipeline.id, "work_item.finished", true);
    const subscribed = await listPipelines(l1);
    check(
      "事件订阅写入产线视图",
      subscribed.find((item) => item.id === pipeline.id)?.eventTypes.includes("work_item.finished") ===
        true,
    );

    const eventId = await publishPipelineEvent(owner, {
      tenantId: TENANT,
      eventType: "work_item.finished",
      payload: { work_item_id: "test", status: "done" },
    });
    eventIds.push(eventId);
    const dispatched = await dispatchPipelineEvents(owner, hooks, { eventIds: [eventId] });
    check(
      "订阅事件触发产线",
      dispatched[0]?.triggered === 1 && dispatched[0]?.status === "processed",
      JSON.stringify(dispatched[0]),
    );
    if (dispatched[0]?.triggered === 1) {
      const eventRow = await owner.query("select run_ids from pipeline_events where id = $1", [
        eventId,
      ]);
      const eventRunId = eventRow.rows[0]?.run_ids?.[0];
      const eventRun = await owner.query(
        "select trigger_kind, trigger_ref, work_item_ids from pipeline_runs where id = $1",
        [eventRunId],
      );
      check(
        "事件运行标注 trigger=event 与事件 ID",
        eventRun.rows[0]?.trigger_kind === "event" &&
          eventRun.rows[0]?.trigger_ref === `event:${eventId}`,
      );
      for (const id of eventRun.rows[0]?.work_item_ids ?? []) {
        workItemIds.push(id);
        await freezeRun(owner, id);
        const item = await workItem(owner, id);
        if (item?.current_run_id) {
          runIds.push(item.current_run_id);
        }
      }
    }

    const unsubscribedId = await publishPipelineEvent(owner, {
      tenantId: TENANT,
      eventType: "knowledge.ingest_done",
      payload: {},
    });
    eventIds.push(unsubscribedId);
    const unsubscribed = await dispatchPipelineEvents(owner, hooks, { eventIds: [unsubscribedId] });
    check(
      "未订阅的事件不触发产线",
      unsubscribed[0]?.triggered === 0 && unsubscribed[0]?.status === "processed",
    );

    // ------------------------------------------------------------------
    // 7. 人工卡点与失败退避重试
    // ------------------------------------------------------------------
    const gateTitles = [`卡点首步 ${stamp}`, `卡点第二步 ${stamp}`];
    const gatePipeline = await createPipeline(l1, {
      name: `卡点产线 ${stamp}`,
      steps: [
        {
          title: gateTitles[0],
          brief: "生成周报",
          aiEmployeeId: employeeId,
          aiEmployeeName: "产线测试员工",
          gate: "manual",
        },
        {
          title: gateTitles[1],
          brief: "基于周报输出复盘",
          aiEmployeeId: employeeId,
          aiEmployeeName: "产线测试员工",
          gate: "manual",
        },
      ],
    });
    pipelineIds.push(gatePipeline.id);
    await publishPipeline(l1, gatePipeline.id);

    const gatedRun = await runPipeline(l1, gatePipeline.id, {});
    check(
      "首步人工卡点不直接派发",
      gatedRun.workItemIds.length === 0 && gatedRun.blockedStepIndex === 0,
      JSON.stringify(gatedRun),
    );

    const pendingGates = await listPendingPipelineGates(l1);
    const firstGate = pendingGates.find((item) => item.runId === gatedRun.runId);
    check(
      "卡点进入待审批列表",
      Boolean(firstGate) && firstGate.stepTitle === gateTitles[0],
      JSON.stringify(pendingGates.map((item) => item.stepTitle)),
    );

    const blockedAdvance = await advancePipelineRuns(owner, hooks, { runIds: [gatedRun.runId] });
    check("runner 在卡点处阻塞", blockedAdvance[0]?.action === "blocked", JSON.stringify(blockedAdvance[0]));
    const gateRowsBefore = await owner.query(
      `select count(*)::int as count from pipeline_run_gates
        where pipeline_run_id = $1 and status = 'pending'`,
      [gatedRun.runId],
    );
    check("重复推进不会重复建卡点", gateRowsBefore.rows[0]?.count === 1, String(gateRowsBefore.rows[0]?.count));

    await decidePipelineGate(l1, firstGate.id, "approve", "测试放行");
    const approvedAdvance = await advancePipelineRuns(owner, hooks, { runIds: [gatedRun.runId] });
    check("放行后 runner 派发首步", approvedAdvance[0]?.action === "dispatched", JSON.stringify(approvedAdvance[0]));
    const gatedRunRow = await owner.query(
      "select work_item_ids, blocked_step_index from pipeline_runs where id = $1",
      [gatedRun.runId],
    );
    check("放行后清空阻塞标记", gatedRunRow.rows[0]?.blocked_step_index === null);
    const firstGateItem = gatedRunRow.rows[0]?.work_item_ids?.[0];
    workItemIds.push(...(gatedRunRow.rows[0]?.work_item_ids ?? []));

    await finishWorkItem(owner, firstGateItem, "done", "首步交付");
    const gate2Advance = await advancePipelineRuns(owner, hooks, { runIds: [gatedRun.runId] });
    check("第二步人工卡点再次阻塞", gate2Advance[0]?.action === "blocked", JSON.stringify(gate2Advance[0]));

    const pendingGates2 = await listPendingPipelineGates(l1);
    const secondGate = pendingGates2.find((item) => item.runId === gatedRun.runId);
    check(
      "第二步卡点进入待审批列表",
      Boolean(secondGate) && secondGate.stepTitle === gateTitles[1],
      JSON.stringify(pendingGates2.map((item) => item.stepTitle)),
    );

    await decidePipelineGate(l1, secondGate.id, "reject", "测试驳回");
    const rejectedRunRow = await owner.query(
      "select failed_step, finished_at, work_item_ids from pipeline_runs where id = $1",
      [gatedRun.runId],
    );
    check(
      "驳回卡点立即收口为失败",
      rejectedRunRow.rows[0]?.failed_step === gateTitles[1] &&
        rejectedRunRow.rows[0]?.finished_at !== null,
      JSON.stringify(rejectedRunRow.rows[0]),
    );
    check(
      "驳回后不派发该步骤",
      (rejectedRunRow.rows[0]?.work_item_ids ?? []).length === 1,
      String((rejectedRunRow.rows[0]?.work_item_ids ?? []).length),
    );
    const gateReflections = await listEmployeeAssets(l1, employeeId);
    check(
      "驳回卡点自动生成员工反思草稿",
      gateReflections.some(
        (asset) =>
          asset.kind === "reflection" &&
          asset.sourceType === "pipeline_run" &&
          asset.sourceId === gatedRun.runId &&
          asset.title.includes("卡点驳回"),
      ),
      JSON.stringify(gateReflections.map((asset) => asset.title)),
    );

    // 失败退避重试：单步产线，最多 2 次，退避 1 小时
    const retryTitle = `重试步骤 ${stamp}`;
    const retryPipeline = await createPipeline(l1, {
      name: `重试产线 ${stamp}`,
      steps: [
        {
          title: retryTitle,
          brief: "重试测试",
          aiEmployeeId: employeeId,
          aiEmployeeName: "产线测试员工",
          onFailure: "retry",
          maxAttempts: 2,
          retryBackoffSeconds: 3600,
        },
      ],
    });
    pipelineIds.push(retryPipeline.id);
    await publishPipeline(l1, retryPipeline.id);

    const retryRun = await runPipeline(l1, retryPipeline.id, {});
    const retryItemId = retryRun.workItemIds[0];
    workItemIds.push(retryItemId);
    await finishWorkItem(owner, retryItemId, "failed", "第一次失败");

    const retryAdvance = await advancePipelineRuns(owner, hooks, { runIds: [retryRun.runId] });
    check(
      "失败步骤进入退避重试",
      retryAdvance[0]?.action === "retry_scheduled",
      JSON.stringify(retryAdvance[0]),
    );
    const retryRow = await owner.query(
      "select step_attempts, next_retry_at, next_step_index, work_item_ids, finished_at from pipeline_runs where id = $1",
      [retryRun.runId],
    );
    check(
      "重试次数与退避时间已写入",
      retryRow.rows[0]?.step_attempts?.["0"] === 1 &&
        retryRow.rows[0]?.next_retry_at !== null &&
        retryRow.rows[0]?.next_step_index === 0 &&
        (retryRow.rows[0]?.work_item_ids ?? []).length === 0 &&
        retryRow.rows[0]?.finished_at === null,
      JSON.stringify(retryRow.rows[0]),
    );

    const retryWaiting = await advancePipelineRuns(owner, hooks, { runIds: [retryRun.runId] });
    check("退避窗口内不派发", retryWaiting[0]?.action === "waiting", JSON.stringify(retryWaiting[0]));

    await owner.query(
      "update pipeline_runs set next_retry_at = now() - interval '1 second' where id = $1",
      [retryRun.runId],
    );
    const retryRedo = await advancePipelineRuns(owner, hooks, { runIds: [retryRun.runId] });
    check("退避到点后重派同一步", retryRedo[0]?.action === "dispatched", JSON.stringify(retryRedo[0]));
    const redoRow = await owner.query(
      "select work_item_ids, step_attempts from pipeline_runs where id = $1",
      [retryRun.runId],
    );
    const redoItems = redoRow.rows[0]?.work_item_ids ?? [];
    workItemIds.push(...redoItems);
    check(
      "重试只保留本次尝试的工作项",
      redoItems.length === 1 && redoRow.rows[0]?.step_attempts?.["0"] === 1,
      JSON.stringify(redoRow.rows[0]),
    );

    await finishWorkItem(owner, redoItems[0], "failed", "第二次失败");
    const retryExhausted = await advancePipelineRuns(owner, hooks, { runIds: [retryRun.runId] });
    const exhaustedRow = await owner.query(
      "select finished_at from pipeline_runs where id = $1",
      [retryRun.runId],
    );
    check(
      "重试耗尽后运行收口",
      retryExhausted[0]?.action === "completed" && exhaustedRow.rows[0]?.finished_at !== null,
      JSON.stringify(retryExhausted[0]),
    );

    const gateAudits = await owner.query(
      "select action from audit_events where target_id = any($1::uuid[])",
      [[gatedRun.runId, retryRun.runId]],
    );
    check(
      "卡点与重试均写审计",
      ["pipeline.gate_requested", "pipeline.gate_approved", "pipeline.gate_rejected", "pipeline.step_retry"].every(
        (action) => gateAudits.rows.some((row) => row.action === action),
      ),
      JSON.stringify(gateAudits.rows.map((row) => row.action)),
    );

    // ------------------------------------------------------------------
    // 8. 定时任务
    // ------------------------------------------------------------------
    const taskName = `定时任务 ${stamp}`;
    const automationTask = await createAutomationTask(l1, {
      name: taskName,
      employeeId,
      prompt: "汇总今日询盘并输出三条跟进建议",
      scheduleIntervalMinutes: 60,
    });
    automationTaskIds.push(automationTask.id);
    check(
      "L1 可创建定时任务",
      automationTask.enabled && automationTask.scheduleIntervalMinutes === 60,
      JSON.stringify(automationTask),
    );

    const taskList = await listAutomationTasks(l1);
    check(
      "定时任务出现在列表",
      taskList.some((item) => item.id === automationTask.id && item.employeeName.length > 0),
    );

    let taskIntervalRejected = false;
    try {
      await createAutomationTask(l1, {
        name: "越界任务",
        employeeId,
        prompt: "x",
        scheduleIntervalMinutes: 1,
      });
    } catch {
      taskIntervalRejected = true;
    }
    check("定时任务间隔越界被拒绝", taskIntervalRejected);

    await updateAutomationTask(l1, automationTask.id, {
      name: `${taskName}改`,
      employeeId,
      prompt: "更新后的提示词",
      scheduleIntervalMinutes: 90,
    });
    const updatedTasks = await listAutomationTasks(l1);
    check(
      "定时任务可编辑",
      updatedTasks.some(
        (item) => item.id === automationTask.id && item.scheduleIntervalMinutes === 90,
      ),
    );

    const firstSweep = await sweepAutomationTasks(owner, hooks, 20, {
      taskIds: [automationTask.id],
    });
    const taskRun = firstSweep.find((item) => item.taskId === automationTask.id);
    check("到点任务生成工作项", Boolean(taskRun?.workItemId), JSON.stringify(firstSweep));
    if (taskRun?.workItemId) {
      workItemIds.push(taskRun.workItemId);
    }

    const taskRow = await owner.query(
      "select last_run_at from automation_tasks where id = $1",
      [automationTask.id],
    );
    check("触发后推进时间窗", taskRow.rows[0]?.last_run_at !== null);

    await setAutomationTaskEnabled(l1, automationTask.id, false);
    await owner.query("update automation_tasks set last_run_at = null where id = $1", [
      automationTask.id,
    ]);
    const disabledSweep = await sweepAutomationTasks(owner, hooks, 20, {
      taskIds: [automationTask.id],
    });
    check("停用任务不再触发", disabledSweep.length === 0, JSON.stringify(disabledSweep));

    const taskAudits = await owner.query(
      "select action from audit_events where target_id = $1",
      [automationTask.id],
    );
    check(
      "定时任务派发写审计",
      taskAudits.rows.some((row) => row.action === "automation_task.run"),
      JSON.stringify(taskAudits.rows.map((row) => row.action)),
    );

    // ------------------------------------------------------------------
    // 9. 审计与权限边界
    // ------------------------------------------------------------------
    const audits = await owner.query(
      "select action from audit_events where target_id = any($1::uuid[])",
      [[...pipelineIds, result.runId].filter(Boolean)],
    );
    check(
      "创建、运行与推进均写审计",
      audits.rows.some((row) => row.action === "pipeline.created") &&
        audits.rows.some((row) => row.action === "pipeline.param_run") &&
        audits.rows.some((row) => row.action === "pipeline.step_dispatched"),
    );

    if (l2Actor) {
      const l2 = await buildContext(owner, l2Actor);
      const denied = await createPipeline(l2, {
        name: `越权 ${stamp}`,
        steps: [{ title: "x", brief: "x", aiEmployeeId: employeeId, aiEmployeeName: "x" }],
      })
        .then(() => false)
        .catch(() => true);
      check("L2 无管理产线权限时创建被拒绝", denied);

      const deniedRotate = await rotateWebhookToken(l2, pipeline.id)
        .then(() => false)
        .catch(() => true);
      check("L2 不能生成 Webhook 令牌", deniedRotate);
    }
  } finally {
    if (archivedCardIds.length > 0) {
      await owner
        .query("delete from card_evidence where card_id = any($1::uuid[])", [archivedCardIds])
        .catch(() => undefined);
      await owner
        .query("delete from knowledge_cards where id = any($1::uuid[])", [archivedCardIds])
        .catch(() => undefined);
    }
    if (experienceSourceIds.length > 0) {
      const jobs = await owner
        .query("select id from experience_jobs where source_id = any($1::uuid[])", [
          experienceSourceIds.filter(Boolean),
        ])
        .catch(() => ({ rows: [] }));
      const jobIds = jobs.rows.map((row) => row.id);
      if (jobIds.length > 0) {
        await owner
          .query(
            "delete from card_evidence where card_id in (select id from knowledge_cards where source_job_id = any($1::uuid[]))",
            [jobIds],
          )
          .catch(() => undefined);
        await owner
          .query("delete from knowledge_cards where source_job_id = any($1::uuid[])", [jobIds])
          .catch(() => undefined);
        await owner.query("delete from experience_jobs where id = any($1::uuid[])", [jobIds]).catch(() => undefined);
      }
    }
    if (eventIds.length > 0) {
      await owner
        .query("delete from pipeline_events where id = any($1::uuid[])", [eventIds.filter(Boolean)])
        .catch(() => undefined);
    }
    if (automationTaskIds.length > 0) {
      await owner
        .query("delete from audit_events where target_id = any($1::uuid[])", [automationTaskIds])
        .catch(() => undefined);
      await owner
        .query("delete from automation_tasks where id = any($1::uuid[])", [automationTaskIds])
        .catch(() => undefined);
    }
    if (pipelineIds.length > 0) {
      await owner
        .query("delete from audit_events where target_id = any($1::uuid[])", [pipelineIds])
        .catch(() => undefined);
    }
    if (workItemIds.length > 0) {
      await owner
        .query("delete from audit_events where target_id = any($1::uuid[])", [workItemIds])
        .catch(() => undefined);
      await owner.query("delete from work_items where id = any($1::uuid[])", [workItemIds]).catch(() => undefined);
    }
    if (runIds.length > 0) {
      await owner.query("delete from audit_events where target_id = any($1::uuid[])", [runIds]).catch(() => undefined);
      await owner.query("delete from runs where id = any($1::uuid[])", [runIds]).catch(() => undefined);
    }
    if (pipelineIds.length > 0) {
      const runRows = await owner
        .query("select id from pipeline_runs where pipeline_id = any($1::uuid[])", [pipelineIds])
        .catch(() => ({ rows: [] }));
      const pipelineRunIds = runRows.rows.map((row) => row.id);
      if (pipelineRunIds.length > 0) {
        await owner
          .query("delete from audit_events where target_id = any($1::uuid[])", [pipelineRunIds])
          .catch(() => undefined);
      }
      await owner.query("delete from pipeline_runs where pipeline_id = any($1::uuid[])", [pipelineIds]).catch(() => undefined);
      await owner.query("delete from pipelines where id = any($1::uuid[])", [pipelineIds]).catch(() => undefined);
    }
    if (employeeId) {
      // 反思草稿随员工级联删除，先清掉其审计留痕
      const assetRows = await owner
        .query("select id from employee_assets where employee_id = $1", [employeeId])
        .catch(() => ({ rows: [] }));
      const assetIds = assetRows.rows.map((row) => row.id);
      if (assetIds.length > 0) {
        await owner
          .query("delete from audit_events where target_id = any($1::uuid[])", [assetIds])
          .catch(() => undefined);
      }
      await owner.query("delete from ai_employee_grants where ai_employee_id = $1", [employeeId]).catch(() => undefined);
      await owner.query("delete from ai_employees where id = $1", [employeeId]).catch(() => undefined);
    }
    await owner.end().catch(() => undefined);
  }

  console.log(`\n[pipelines] passed=${passed} failed=${failed}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`[pipelines] 失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
