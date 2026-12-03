/**
 * 员工汇报：按员工 + 时间窗聚合 work_items，生成草稿后人工提交。
 *
 * 边界：
 * - 只读聚合，不复制交付物正文；
 * - 同一员工同一 period_start 只保留一份汇报，提交后冻结；
 * - 可见范围跟随部门 RLS 与员工可见性。
 */

import { auditInTx } from "@/lib/audit";
import { withUserContext, type UserContext } from "@/lib/db/user-context";
import { PermissionDeniedError } from "@/lib/permissions/guard";

import { PipelineInputError } from "./pipelines";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 366;

/** 入口守卫：无有效任用直接拒绝；数据范围仍由 RLS 的 can_read / can_write 决定 */
function assertActiveMember(context: UserContext): void {
  if (!context.accessLevel) {
    throw new PermissionDeniedError({ allowed: false, reason: "当前账号没有有效任用" });
  }
}

export type EmployeeReportStatus = "draft" | "submitted";

/** 汇报引用的部门级知识侧数据：回归结果与知识缺口只统计，不重复计算 */
export interface EmployeeReportKnowledge {
  /** 周期内最近一次检索回归；未运行时为 null */
  regression: {
    buildTag: string;
    total: number;
    passed: number;
    retained: number;
    ranAt: string;
  } | null;
  /** 周期内新增的知识缺口总数 */
  gapsCreated: number;
  /** 其中仍未补（open）的数量 */
  gapsOpen: number;
}

export interface EmployeeReportStats {
  total: number;
  done: number;
  returned: number;
  failed: number;
  cancelled: number;
  running: number;
  waitingReview: number;
  avgDoneMinutes: number;
  failureReasons: Array<{ reason: string; count: number }>;
  knowledge: EmployeeReportKnowledge;
}

const EMPTY_KNOWLEDGE: EmployeeReportKnowledge = {
  regression: null,
  gapsCreated: 0,
  gapsOpen: 0,
};

export interface EmployeeReportView {
  id: string;
  employeeId: string;
  employeeName: string;
  periodStart: string;
  periodEnd: string;
  summary: string;
  stats: EmployeeReportStats;
  status: EmployeeReportStatus;
  createdAt: string;
  submittedAt: string | null;
}

export interface GenerateEmployeeReportInput {
  employeeId: string;
  periodStart: string;
  periodEnd: string;
}

interface EmployeeReportRow {
  id: string;
  employee_id: string;
  employee_name: string | null;
  period_start: string;
  period_end: string;
  summary: string;
  stats: unknown;
  status: string;
  created_at: Date;
  submitted_at: Date | null;
}

const EMPTY_STATS: EmployeeReportStats = {
  total: 0,
  done: 0,
  returned: 0,
  failed: 0,
  cancelled: 0,
  running: 0,
  waitingReview: 0,
  avgDoneMinutes: 0,
  failureReasons: [],
  knowledge: { ...EMPTY_KNOWLEDGE },
};

function normalizeStats(raw: unknown): EmployeeReportStats {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...EMPTY_STATS };
  }
  const record = raw as Record<string, unknown>;
  const number = (key: keyof EmployeeReportStats): number =>
    typeof record[key] === "number" ? (record[key] as number) : 0;
  const reasons = Array.isArray(record.failureReasons)
    ? record.failureReasons
        .filter(
          (item): item is { reason: string; count: number } =>
            Boolean(item) &&
            typeof item === "object" &&
            typeof (item as { reason?: unknown }).reason === "string" &&
            typeof (item as { count?: unknown }).count === "number",
        )
        .slice(0, 5)
    : [];
  const knowledgeRaw =
    record.knowledge && typeof record.knowledge === "object" && !Array.isArray(record.knowledge)
      ? (record.knowledge as Record<string, unknown>)
      : {};
  const regressionRaw =
    knowledgeRaw.regression &&
    typeof knowledgeRaw.regression === "object" &&
    !Array.isArray(knowledgeRaw.regression)
      ? (knowledgeRaw.regression as Record<string, unknown>)
      : null;
  const knowledge: EmployeeReportKnowledge = {
    regression:
      regressionRaw &&
      typeof regressionRaw.buildTag === "string" &&
      typeof regressionRaw.total === "number" &&
      typeof regressionRaw.passed === "number" &&
      typeof regressionRaw.retained === "number" &&
      typeof regressionRaw.ranAt === "string"
        ? {
            buildTag: regressionRaw.buildTag,
            total: regressionRaw.total,
            passed: regressionRaw.passed,
            retained: regressionRaw.retained,
            ranAt: regressionRaw.ranAt,
          }
        : null,
    gapsCreated:
      typeof knowledgeRaw.gapsCreated === "number" ? knowledgeRaw.gapsCreated : 0,
    gapsOpen: typeof knowledgeRaw.gapsOpen === "number" ? knowledgeRaw.gapsOpen : 0,
  };
  return {
    total: number("total"),
    done: number("done"),
    returned: number("returned"),
    failed: number("failed"),
    cancelled: number("cancelled"),
    running: number("running"),
    waitingReview: number("waitingReview"),
    avgDoneMinutes: number("avgDoneMinutes"),
    failureReasons: reasons,
    knowledge,
  };
}

function toReportView(row: EmployeeReportRow): EmployeeReportView {
  return {
    id: row.id,
    employeeId: row.employee_id,
    employeeName: row.employee_name ?? "（员工不可见）",
    periodStart: String(row.period_start).slice(0, 10),
    periodEnd: String(row.period_end).slice(0, 10),
    summary: row.summary,
    stats: normalizeStats(row.stats),
    status: row.status === "submitted" ? "submitted" : "draft",
    createdAt: row.created_at.toISOString(),
    submittedAt: row.submitted_at ? row.submitted_at.toISOString() : null,
  };
}

function validatePeriod(start: string, end: string): void {
  if (!DATE.test(start) || !DATE.test(end)) {
    throw new PipelineInputError("汇报时间窗必须是 YYYY-MM-DD");
  }
  const startDate = new Date(`${start}T00:00:00Z`);
  const endDate = new Date(`${end}T00:00:00Z`);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    throw new PipelineInputError("汇报时间窗不正确");
  }
  const days = Math.round((endDate.getTime() - startDate.getTime()) / 86_400_000);
  if (days < 0 || days > MAX_RANGE_DAYS) {
    throw new PipelineInputError(`汇报时间窗需在 0–${MAX_RANGE_DAYS} 天之间`);
  }
}

export async function listEmployeeReports(
  context: UserContext,
  employeeId: string,
): Promise<EmployeeReportView[]> {
  assertActiveMember(context);
  return withUserContext(context, async (client) => {
    const { rows } = await client.query<EmployeeReportRow>(
      `select r.id, r.employee_id, e.name as employee_name,
              r.period_start::text as period_start, r.period_end::text as period_end,
              r.summary, r.stats, r.status, r.created_at, r.submitted_at
         from employee_reports r
         join ai_employees e on e.id = r.employee_id
        where r.tenant_id = $1 and r.employee_id = $2
        order by r.period_start desc
        limit 20`,
      [context.tenantId, employeeId],
    );
    return rows.map(toReportView);
  });
}

export async function generateEmployeeReport(
  context: UserContext,
  input: GenerateEmployeeReportInput,
): Promise<EmployeeReportView> {
  assertActiveMember(context);
  const employeeId = String(input.employeeId ?? "").trim();
  if (!UUID.test(employeeId)) {
    throw new PipelineInputError("请选择 AI 员工");
  }
  const periodStart = String(input.periodStart ?? "").trim();
  const periodEnd = String(input.periodEnd ?? "").trim();
  validatePeriod(periodStart, periodEnd);
  const departmentId = context.activeDepartmentId;
  if (!departmentId) {
    throw new PipelineInputError("当前账号没有有效部门上下文");
  }

  return withUserContext(context, async (client) => {
    const employee = await client.query<{ id: string }>(
      `select id from ai_employees where id = $1`,
      [employeeId],
    );
    if (employee.rowCount === 0) {
      throw new PipelineInputError("AI 员工不存在或无权访问");
    }

    const aggregate = await client.query<{
      total: number;
      done: number;
      returned: number;
      failed: number;
      cancelled: number;
      running: number;
      waiting_review: number;
      avg_done_minutes: number;
    }>(
      `select count(*)::int as total,
              count(*) filter (where status = 'done')::int as done,
              count(*) filter (where status = 'returned')::int as returned,
              count(*) filter (where status = 'failed')::int as failed,
              count(*) filter (where status = 'cancelled')::int as cancelled,
              count(*) filter (where status in ('queued', 'running'))::int as running,
              count(*) filter (where status = 'waiting_review')::int as waiting_review,
              coalesce(
                round(avg(extract(epoch from (updated_at - created_at)) / 60)
                      filter (where status = 'done'))::int,
                0
              ) as avg_done_minutes
         from work_items
        where tenant_id = $1
          and ai_employee_id = $2
          and created_at >= $3::date
          and created_at < ($4::date + interval '1 day')`,
      [context.tenantId, employeeId, periodStart, periodEnd],
    );
    const row = aggregate.rows[0];

    // 失败原因：优先取人工验收填写的 review_note；为空时回落到同一工作项所在
    // 产线运行自动生成的反思标题（卡点驳回 / 执行失败：步骤），避免大量落入「未填写原因」。
    const reasons = await client.query<{ reason: string; count: number }>(
      `with failed as (
         select w.id,
                w.ai_employee_id,
                w.review_note,
                (
                  select a.title
                    from employee_assets a
                    join pipeline_runs pr on pr.id = a.source_id
                   where a.kind = 'reflection'
                     and a.source_type = 'pipeline_run'
                     and a.employee_id = w.ai_employee_id
                     and w.id = any(pr.work_item_ids)
                   order by a.created_at desc
                   limit 1
                ) as reflection_title
           from work_items w
          where w.tenant_id = $1
            and w.ai_employee_id = $2
            and w.created_at >= $3::date
            and w.created_at < ($4::date + interval '1 day')
            and w.status in ('returned', 'failed')
       )
       select coalesce(nullif(btrim(review_note), ''), reflection_title, '未填写原因') as reason,
              count(*)::int as count
         from failed
        group by 1
        order by count desc, reason
        limit 5`,
      [context.tenantId, employeeId, periodStart, periodEnd],
    );

    const regression = await client.query<{
      build_tag: string;
      total: number;
      passed: number;
      retained: string;
      created_at: Date;
    }>(
      `select build_tag, total, passed, retained, created_at
         from regression_runs
        where tenant_id = $1
          and department_id = $2
          and created_at >= $3::date
          and created_at < ($4::date + interval '1 day')
        order by created_at desc
        limit 1`,
      [context.tenantId, departmentId, periodStart, periodEnd],
    );

    const gaps = await client.query<{ created: number; open: number }>(
      `select count(*)::int as created,
              count(*) filter (where status = 'open')::int as open
         from knowledge_gaps
        where tenant_id = $1
          and department_id = $2
          and created_at >= $3::date
          and created_at < ($4::date + interval '1 day')`,
      [context.tenantId, departmentId, periodStart, periodEnd],
    );
    const regressionRow = regression.rows[0];

    const stats: EmployeeReportStats = {
      total: row?.total ?? 0,
      done: row?.done ?? 0,
      returned: row?.returned ?? 0,
      failed: row?.failed ?? 0,
      cancelled: row?.cancelled ?? 0,
      running: row?.running ?? 0,
      waitingReview: row?.waiting_review ?? 0,
      avgDoneMinutes: row?.avg_done_minutes ?? 0,
      failureReasons: reasons.rows,
      knowledge: {
        regression: regressionRow
          ? {
              buildTag: regressionRow.build_tag,
              total: Number(regressionRow.total ?? 0),
              passed: Number(regressionRow.passed ?? 0),
              retained: Number(regressionRow.retained ?? 0),
              ranAt: regressionRow.created_at.toISOString(),
            }
          : null,
        gapsCreated: Number(gaps.rows[0]?.created ?? 0),
        gapsOpen: Number(gaps.rows[0]?.open ?? 0),
      },
    };

    const summaryParts = [
      `${periodStart} 至 ${periodEnd}：共派发 ${stats.total} 件，完成 ${stats.done} 件，退回 ${stats.returned} 件，失败 ${stats.failed} 件，待验收 ${stats.waitingReview} 件。`,
      `完成件平均处理 ${stats.avgDoneMinutes} 分钟。`,
    ];
    if (stats.failureReasons.length > 0) {
      summaryParts.push(
        `主要问题：${stats.failureReasons.map((item) => `${item.reason}（${item.count}）`).join("、")}。`,
      );
    }
    const knowledge = stats.knowledge;
    summaryParts.push(
      knowledge.regression
        ? `知识回归：${knowledge.regression.passed}/${knowledge.regression.total} 通过，保留率 ${(knowledge.regression.retained * 100).toFixed(1)}%。`
        : "知识回归：本周期未运行。",
    );
    summaryParts.push(
      `知识缺口：新增 ${knowledge.gapsCreated} 条，未补 ${knowledge.gapsOpen} 条。`,
    );

    let inserted: EmployeeReportRow | undefined;
    try {
      const { rows } = await client.query<EmployeeReportRow>(
        `with inserted as (
           insert into employee_reports
             (tenant_id, department_id, employee_id, period_start, period_end,
              summary, stats, status, created_by)
           values ($1, $2, $3, $4::date, $5::date, $6, $7::jsonb, 'draft', $8)
           returning *
         )
         select r.id, r.employee_id, e.name as employee_name,
                r.period_start::text as period_start, r.period_end::text as period_end,
                r.summary, r.stats, r.status, r.created_at, r.submitted_at
           from inserted r
           join ai_employees e on e.id = r.employee_id`,
        [
          context.tenantId,
          departmentId,
          employeeId,
          periodStart,
          periodEnd,
          summaryParts.join(" "),
          JSON.stringify(stats),
          context.userId,
        ],
      );
      inserted = rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        throw new PipelineInputError("该起始日期已有汇报，请换一个起始日期或查看已有汇报");
      }
      throw error;
    }
    if (!inserted) {
      throw new PipelineInputError("汇报生成失败");
    }
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "employee_report.generated",
      targetType: "employee_report",
      targetId: inserted.id,
      departmentId,
      payload: {
        employee_id: employeeId,
        period_start: periodStart,
        period_end: periodEnd,
        total: stats.total,
      },
    });
    return toReportView(inserted);
  });
}

export async function submitEmployeeReport(
  context: UserContext,
  reportId: string,
): Promise<void> {
  assertActiveMember(context);
  await withUserContext(context, async (client) => {
    const updated = await client.query(
      `update employee_reports
          set status = 'submitted', submitted_at = now()
        where id = $1 and tenant_id = $2 and status = 'draft'`,
      [reportId, context.tenantId],
    );
    if (updated.rowCount === 0) {
      throw new PipelineInputError("汇报不存在或已提交");
    }
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "employee_report.submitted",
      targetType: "employee_report",
      targetId: reportId,
      departmentId: context.activeDepartmentId,
    });
  });
}
