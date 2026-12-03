/**
 * 团队模块：AI 员工之间的委派与交接。
 *
 * 决策（第一版）：
 * - 只允许同部门交接，跨部门后续再评估；
 * - 合法性：目标必须是来源员工的直属下级，或同一上级下的平级；
 * - 审批：L1 / L2 / 原派发人，不新增权限键；
 * - 交接仍落成 work_items 父子链，不引入消息总线；
 * - 所有写入走 withUserContext，沿用部门写 RLS 与审计留痕。
 */

import type { PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import { parseReviewConfig } from "@/lib/ai-employees";
import type { UserContext } from "@/lib/db/user-context";
import { withUserContext } from "@/lib/db/user-context";
import { PermissionDeniedError } from "@/lib/permissions/guard";
import { acceptRun } from "@/lib/runtime/accept";

import {
  normalizeReviewPolicy,
  type HandoffPolicy,
  type TeamReviewPolicy,
} from "./org";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_NOTE_CHARS = 500;
const MAX_SUMMARY_CHARS = 1500;
const MAX_BRIEF_CHARS = 4000;
const MAX_TITLE_CHARS = 80;

export type HandoffRelation = "subordinate" | "peer";

export interface HandoffCandidate {
  id: string;
  name: string;
  relation: HandoffRelation;
}

export interface HandoffRequestResult {
  status: "pending" | "approved";
  workItemId: string | null;
  runId: string | null;
}

export interface HandoffDecisionResult {
  status: "approved" | "rejected";
  workItemId: string | null;
  runId: string | null;
}

interface SourceWorkItemRow {
  id: string;
  department_id: string;
  title: string;
  assigned_by: string;
  status: string;
  ai_employee_id: string | null;
  deliverable_text: string | null;
  handoff_status: string;
  handoff_target_employee_id: string | null;
  manager_employee_id: string | null;
  review_policy: unknown;
  employee_status: string | null;
}

interface TargetEmployeeRow {
  id: string;
  name: string;
  status: string;
  department_id: string | null;
  manager_employee_id: string | null;
  model_config: Record<string, unknown> | null;
}

interface PreparedHandoff {
  source: SourceWorkItemRow;
  target: TargetEmployeeRow;
  summary: string;
  policy: TeamReviewPolicy;
}

function isHandoffPolicy(value: unknown): value is HandoffPolicy {
  return value === "always" || value === "risk_based" || value === "never";
}

/** 交接权限：L1 / L2 / 原派发人 */
function assertHandoffAuthority(context: UserContext, assignedBy: string): void {
  if (context.accessLevel === "L1" || context.accessLevel === "L2") {
    return;
  }
  if (context.userId === assignedBy) {
    return;
  }
  throw new PermissionDeniedError({
    allowed: false,
    reason: "只有 L1 / L2 或原派发人可以发起与审批交接",
  });
}

function assertUuid(value: string, label: string): void {
  if (!UUID_PATTERN.test(value)) {
    throw new Error(`${label}不合法`);
  }
}

async function loadSourceForUpdate(
  client: PoolClient,
  workItemId: string,
): Promise<SourceWorkItemRow> {
  const { rows } = await client.query<SourceWorkItemRow>(
    `select w.id, w.department_id, w.title, w.assigned_by, w.status, w.ai_employee_id,
            w.deliverable->>'text' as deliverable_text,
            w.handoff_status, w.handoff_target_employee_id,
            e.manager_employee_id, e.review_policy, e.status as employee_status
       from work_items w
       left join ai_employees e on e.id = w.ai_employee_id
      where w.id = $1
      for update of w`,
    [workItemId],
  );
  const row = rows[0];
  if (!row) {
    throw new Error("工作项不存在或无权访问");
  }
  return row;
}

async function loadTarget(
  client: PoolClient,
  tenantId: string,
  targetEmployeeId: string,
  departmentId: string,
  sourceEmployeeId: string,
  sourceManagerId: string | null,
): Promise<{ target: TargetEmployeeRow; relation: HandoffRelation }> {
  const { rows } = await client.query<TargetEmployeeRow>(
    `select id, name, status, department_id, manager_employee_id, model_config
       from ai_employees
      where id = $1 and tenant_id = $2`,
    [targetEmployeeId, tenantId],
  );
  const target = rows[0];
  if (!target || target.status !== "active") {
    throw new Error("目标员工不存在、未上线或无权访问");
  }
  if (target.id === sourceEmployeeId) {
    throw new Error("不能把工作交接给自己");
  }
  if (target.department_id !== departmentId) {
    throw new Error("第一版只允许同部门交接");
  }

  if (target.manager_employee_id === sourceEmployeeId) {
    return { target, relation: "subordinate" };
  }
  if (sourceManagerId && target.manager_employee_id === sourceManagerId) {
    return { target, relation: "peer" };
  }
  throw new Error("交接目标只能是直属下级或同一上级下的平级");
}

function summarizeDeliverable(text: string | null): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  if (!flat) {
    return "（上一步没有交付文本）";
  }
  return flat.length > MAX_SUMMARY_CHARS ? `${flat.slice(0, MAX_SUMMARY_CHARS)}…` : flat;
}

async function prepareHandoff(
  client: PoolClient,
  tenantId: string,
  source: SourceWorkItemRow,
  targetEmployeeId: string,
  options: { allowPending?: boolean } = {},
): Promise<PreparedHandoff> {
  if (source.status !== "done") {
    throw new Error("只有验收通过的工作项可以交接");
  }
  if (!source.ai_employee_id) {
    throw new Error("来源工作项没有 AI 员工，无法确定交接关系");
  }
  if (!options.allowPending && !["none", "rejected"].includes(source.handoff_status)) {
    throw new Error(
      source.handoff_status === "pending" ? "已有待审批的交接" : "该工作项已经交接",
    );
  }

  const { target } = await loadTarget(
    client,
    tenantId,
    targetEmployeeId,
    source.department_id,
    source.ai_employee_id,
    source.manager_employee_id,
  );

  const policy = normalizeReviewPolicy(source.review_policy);
  const summary = summarizeDeliverable(source.deliverable_text);
  if ((source.deliverable_text ?? "").trim().length < policy.minChars) {
    throw new Error(`上一步交付不足 ${policy.minChars} 字，暂不能交接`);
  }

  return { source, target, summary, policy };
}

interface ChildDraft {
  childWorkItemId: string;
  title: string;
  brief: string;
  tier: string;
  targetEmployeeId: string;
}

async function insertHandoffChild(
  client: PoolClient,
  context: UserContext,
  tenantId: string,
  prepared: PreparedHandoff,
  note: string,
): Promise<ChildDraft> {
  const { source, target, summary } = prepared;
  const title = `交接 · ${source.title}`.slice(0, MAX_TITLE_CHARS);
  const brief = [
    `【交接来源】${source.title}`,
    `【上一步交付摘要】${summary}`,
    `【交接说明】${note || "无"}`,
  ]
    .join("\n")
    .slice(0, MAX_BRIEF_CHARS);

  const tier = target.model_config?.tier === "fast" ? "fast" : "deep";
  const review = parseReviewConfig(target.model_config ?? null);

  const { rows } = await client.query<{ id: string }>(
    `insert into work_items
       (tenant_id, department_id, title, brief, input, ai_employee_id,
        assigned_by, reviewer_id, priority, parent_work_item_id, origin)
     values ($1, $2, $3, $4, $5::jsonb, $6, $7, $7, 'normal', $8, 'handoff')
     returning id`,
    [
      tenantId,
      source.department_id,
      title,
      brief,
      JSON.stringify({ tier, review }),
      target.id,
      context.userId,
      source.id,
    ],
  );
  const childWorkItemId = rows[0].id;

  await auditInTx(client, context, {
    actorUserId: context.userId,
    action: "work_item.assigned",
    targetType: "work_item",
    targetId: childWorkItemId,
    departmentId: source.department_id,
    payload: {
      ai_employee_id: target.id,
      title,
      review_mode: review.mode,
      parent_work_item_id: source.id,
      origin: "handoff",
    },
  });

  return { childWorkItemId, title, brief, tier, targetEmployeeId: target.id };
}

/** 子项入队：复用既有运行时；失败只标记子项失败，不改来源工作项 */
async function startChildRun(
  context: UserContext,
  departmentId: string,
  child: ChildDraft,
): Promise<{ workItemId: string; runId: string }> {
  const scoped: UserContext = { ...context, activeDepartmentId: departmentId };
  try {
    const accepted = await acceptRun(scoped, {
      kind: "task",
      input: {
        workItemId: child.childWorkItemId,
        question: child.brief,
        title: child.title,
        modelTier: child.tier,
      },
      aiEmployeeId: child.targetEmployeeId,
      clientTurnId: `work-${child.childWorkItemId}`,
      title: child.title,
    });

    await withUserContext(scoped, (client) =>
      client.query(
        `update work_items
            set current_run_id = $2, status = 'queued', updated_at = now()
          where id = $1`,
        [child.childWorkItemId, accepted.runId],
      ),
    );

    return { workItemId: child.childWorkItemId, runId: accepted.runId };
  } catch (error) {
    await withUserContext(scoped, (client) =>
      client.query(
        `update work_items set status = 'failed', updated_at = now() where id = $1`,
        [child.childWorkItemId],
      ),
    ).catch(() => undefined);
    throw error;
  }
}

/** 可交接目标：直属下级，或同一上级下的平级，且与来源同部门、对当前用户可见 */
export async function listHandoffCandidates(
  context: UserContext,
  workItemId: string,
): Promise<HandoffCandidate[]> {
  assertUuid(workItemId, "工作项标识");

  return withUserContext(context, async (client) => {
    const source = await loadSourceForUpdate(client, workItemId);
    assertHandoffAuthority(context, source.assigned_by);
    if (source.status !== "done" || !source.ai_employee_id) {
      return [];
    }

    const { rows } = await client.query<TargetEmployeeRow & { relation: HandoffRelation }>(
      `select id, name, status, department_id, manager_employee_id, model_config
         from ai_employees
        where tenant_id = $1
          and status = 'active'
          and department_id = $2
          and id <> $3
          and (
            manager_employee_id = $3
            or ($4::uuid is not null and manager_employee_id = $4)
          )
        order by name`,
      [
        context.tenantId,
        source.department_id,
        source.ai_employee_id,
        source.manager_employee_id,
      ],
    );

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      relation: row.manager_employee_id === source.ai_employee_id ? "subordinate" : "peer",
    }));
  });
}

export interface HandoffApprovalView {
  workItemId: string;
  title: string;
  departmentId: string;
  departmentName: string | null;
  sourceEmployeeName: string | null;
  targetEmployeeName: string | null;
  assignedByName: string | null;
  note: string | null;
  createdAt: string;
}

/**
 * 待审批交接列表：RLS 先限定可见工作项，再按审批权限收窄。
 * L1 / L2 看本部门可读范围，其他成员只看自己发起的工作项。
 */
export async function listPendingHandoffs(
  context: UserContext,
  limit = 50,
): Promise<HandoffApprovalView[]> {
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 200);
  const isAuthority = context.accessLevel === "L1" || context.accessLevel === "L2";
  return withUserContext(context, async (client) => {
    const { rows } = await client.query<{
      id: string;
      title: string;
      department_id: string;
      department_name: string | null;
      source_employee_name: string | null;
      target_employee_name: string | null;
      assigned_by_name: string | null;
      handoff_note: string | null;
      created_at: Date;
    }>(
      `select w.id, w.title, w.department_id, d.name as department_name,
              se.name as source_employee_name, te.name as target_employee_name,
              u.name as assigned_by_name, w.handoff_note, w.created_at
         from work_items w
         left join ai_employees se on se.id = w.ai_employee_id
         left join ai_employees te on te.id = w.handoff_target_employee_id
         left join departments d on d.id = w.department_id
         left join users u on u.id = w.assigned_by
        where w.handoff_status = 'pending'
          and ($1::boolean or w.assigned_by = $2)
        order by w.created_at asc
        limit $3`,
      [isAuthority, context.userId, safeLimit],
    );
    return rows.map((row) => ({
      workItemId: row.id,
      title: row.title,
      departmentId: row.department_id,
      departmentName: row.department_name,
      sourceEmployeeName: row.source_employee_name,
      targetEmployeeName: row.target_employee_name,
      assignedByName: row.assigned_by_name,
      note: row.handoff_note,
      createdAt: row.created_at.toISOString(),
    }));
  });
}

/** 发起交接：always / risk_based 落待审批，never 直接建子项并执行 */
export async function requestHandoff(
  context: UserContext,
  workItemId: string,
  targetEmployeeId: string,
  note = "",
): Promise<HandoffRequestResult> {
  assertUuid(workItemId, "工作项标识");
  assertUuid(targetEmployeeId, "目标员工标识");
  const trimmedNote = note.trim().slice(0, MAX_NOTE_CHARS);

  const prepared = await withUserContext(context, async (client) => {
    const source = await loadSourceForUpdate(client, workItemId);
    assertHandoffAuthority(context, source.assigned_by);
    const ready = await prepareHandoff(client, context.tenantId, source, targetEmployeeId);

    // risk_based 首版没有可用的风险元数据，保守按 always 处理
    const handoffPolicy: HandoffPolicy =
      isHandoffPolicy(ready.policy.handoff) ? ready.policy.handoff : "always";

    if (handoffPolicy !== "never") {
      await client.query(
        `update work_items
            set handoff_status = 'pending',
                handoff_note = $2,
                handoff_target_employee_id = $3,
                updated_at = now()
          where id = $1`,
        [source.id, trimmedNote || null, targetEmployeeId],
      );
      await auditInTx(client, context, {
        actorUserId: context.userId,
        action: "team.handoff_requested",
        targetType: "work_item",
        targetId: source.id,
        departmentId: source.department_id,
        payload: {
          target_employee_id: targetEmployeeId,
          policy: handoffPolicy,
          note: trimmedNote || null,
        },
      });
      return { source, child: null as ChildDraft | null };
    }

    const child = await insertHandoffChild(client, context, context.tenantId, ready, trimmedNote);
    await client.query(
      `update work_items
          set handoff_status = 'approved',
              handoff_note = $2,
              handoff_target_employee_id = $3,
              updated_at = now()
        where id = $1`,
      [source.id, trimmedNote || null, targetEmployeeId],
    );
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "team.handoff_approved",
      targetType: "work_item",
      targetId: source.id,
      departmentId: source.department_id,
      payload: {
        target_employee_id: targetEmployeeId,
        child_work_item_id: child.childWorkItemId,
        policy: handoffPolicy,
      },
    });
    return { source, child };
  });

  if (!prepared.child) {
    return { status: "pending", workItemId: null, runId: null };
  }

  const started = await startChildRun(context, prepared.source.department_id, prepared.child);
  return { status: "approved", workItemId: started.workItemId, runId: started.runId };
}

/** 审批交接：批准后按来源部门建子项并入队；驳回只记录状态与审计 */
export async function decideHandoff(
  context: UserContext,
  workItemId: string,
  decision: "approve" | "reject",
  note = "",
): Promise<HandoffDecisionResult> {
  assertUuid(workItemId, "工作项标识");
  const trimmedNote = note.trim().slice(0, MAX_NOTE_CHARS);

  const prepared = await withUserContext(context, async (client) => {
    const source = await loadSourceForUpdate(client, workItemId);
    assertHandoffAuthority(context, source.assigned_by);
    if (source.handoff_status !== "pending" || !source.handoff_target_employee_id) {
      throw new Error("没有待审批的交接");
    }
    if (source.status !== "done") {
      throw new Error("来源工作项状态已变化，交接无法继续");
    }

    if (decision === "reject") {
      await client.query(
        `update work_items
            set handoff_status = 'rejected', updated_at = now()
          where id = $1`,
        [source.id],
      );
      await auditInTx(client, context, {
        actorUserId: context.userId,
        action: "team.handoff_rejected",
        targetType: "work_item",
        targetId: source.id,
        departmentId: source.department_id,
        payload: {
          target_employee_id: source.handoff_target_employee_id,
          note: trimmedNote || null,
        },
      });
      return { source, child: null as ChildDraft | null };
    }

    const ready = await prepareHandoff(
      client,
      context.tenantId,
      source,
      source.handoff_target_employee_id,
      { allowPending: true },
    );
    const child = await insertHandoffChild(client, context, context.tenantId, ready, trimmedNote);
    await client.query(
      `update work_items
          set handoff_status = 'approved', updated_at = now()
        where id = $1`,
      [source.id],
    );
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "team.handoff_approved",
      targetType: "work_item",
      targetId: source.id,
      departmentId: source.department_id,
      payload: {
        target_employee_id: source.handoff_target_employee_id,
        child_work_item_id: child.childWorkItemId,
        note: trimmedNote || null,
      },
    });
    return { source, child };
  });

  if (decision === "reject") {
    return { status: "rejected", workItemId: null, runId: null };
  }
  if (!prepared.child) {
    throw new Error("交接审批未生成子工作项");
  }

  const started = await startChildRun(context, prepared.source.department_id, prepared.child);
  return { status: "approved", workItemId: started.workItemId, runId: started.runId };
}
