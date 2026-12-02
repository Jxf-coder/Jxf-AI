/**
 * 技能注册表与执行记录。
 *
 * 约束：
 * - skills 是唯一真相源：内置技能 tenant_id 为 null，租户自建技能按租户隔离；
 * - department_packs.skill_ids 与 ai_employees.skill_keys 写入前必须通过
 *   assertSkillKeys 校验，禁止悬空字符串；
 * - 执行记录（skill_runs）与业务写入同事务落库，失败不伪造成功。
 */

import type { PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import { withUserContext, type UserContext } from "@/lib/db/user-context";
import { normalizeContract, type SkillContract } from "@/lib/skills/contract";
import { executeSkillRun } from "@/lib/skills/executor";
import { MAX_PROMPT_INPUT } from "@/lib/skills/prompt";
import {
  SkillInputError,
  departmentResource,
  toSkillView,
  type SkillStatus,
  type SkillView,
} from "@/lib/skills/shared";
import {
  publishSkillAfterEdit,
  saveSkillDraft,
  type SaveSkillDraftInput,
} from "@/lib/skills/versions";
import { requireContextPermission } from "@/lib/permissions/server";

export { buildSkillPrompt, summarizeSkillOutput } from "@/lib/skills/prompt";
export {
  SkillInputError,
  type SkillOrigin,
  type SkillStatus,
  type SkillView,
} from "@/lib/skills/shared";

export interface SkillRunView {
  id: string;
  skillKey: string;
  kind: string;
  status: "running" | "done" | "failed";
  input: Record<string, unknown>;
  output: Record<string, unknown>;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  createdByName: string | null;
}

export interface SkillBindingView {
  departments: { id: string; name: string; skillKeys: string[] }[];
  employees: { id: string; name: string; status: string; skillKeys: string[] }[];
  catalog: { key: string; name: string; category: string }[];
}

/** AI 员工编辑用：当前操作者可分配的 Skill 选项 */
export interface SkillOptionView {
  key: string;
  name: string;
  category: string;
  summary: string;
}

const DEFAULT_CATEGORY = "tool";

function toRunView(row: Record<string, unknown>): SkillRunView {
  return {
    id: String(row.id),
    skillKey: String(row.skill_key),
    kind: String(row.kind),
    status: String(row.status) as SkillRunView["status"],
    input: (row.input as Record<string, unknown>) ?? {},
    output: (row.output as Record<string, unknown>) ?? {},
    error: (row.error as string | null) ?? null,
    createdAt: (row.created_at as Date).toISOString(),
    finishedAt: (row.finished_at as Date | null)?.toISOString() ?? null,
    createdByName: (row.created_by_name as string | null) ?? null,
  };
}

export function normalizeSkillKeys(keys: unknown): string[] {
  if (!Array.isArray(keys)) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of keys) {
    if (typeof raw !== "string") continue;
    const key = raw.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(key) || seen.has(key)) continue;
    seen.add(key);
    result.push(key);
  }
  return result;
}

/** 校验技能 key 是否全部存在且处于 active；返回无效 key */
export async function findInvalidSkillKeys(
  client: PoolClient,
  context: Pick<UserContext, "tenantId">,
  keys: string[],
): Promise<string[]> {
  if (keys.length === 0) {
    return [];
  }
  const { rows } = await client.query<{ key: string }>(
    `select key from skills
      where key = any($1::text[])
        and status = 'active'
        and (tenant_id is null or tenant_id = $2)`,
    [keys, context.tenantId],
  );
  const found = new Set(rows.map((row) => row.key));
  return keys.filter((key) => !found.has(key));
}

async function assertSkillKeys(
  client: PoolClient,
  context: Pick<UserContext, "tenantId">,
  keys: string[],
): Promise<void> {
  const invalid = await findInvalidSkillKeys(client, context, keys);
  if (invalid.length > 0) {
    throw new SkillInputError(`以下技能不存在或已停用：${invalid.join("、")}`);
  }
}

export async function listSkills(context: UserContext): Promise<SkillView[]> {
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:use", departmentResource(context));
    const { rows } = await client.query(
      `select s.id, s.key, s.name, s.icon, s.category, s.summary, s.hint,
              s.status, s.origin, s.version, s.updated_at, s.config, v.snapshot
         from skills s
        left join skill_versions v
          on v.skill_id = s.id
         and v.version = s.version
         and v.status = 'published'
        where s.status <> 'retired'
          and (s.tenant_id is null or s.tenant_id = $1)
        order by s.category, s.name`,
      [context.tenantId],
    );
    return rows.map(toSkillView);
  });
}

/**
 * AI 员工编辑用的可选 Skill。
 *
 * 受工作台权限开关约束：只有具备 skill:use 的等级才能拿到选项；
 * L1 管理员工时可选全部已注册且 active 的技能。
 */
export async function listSkillOptions(context: UserContext): Promise<SkillOptionView[]> {
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:use", departmentResource(context));
    const { rows } = await client.query<{
      key: string;
      name: string;
      category: string;
      summary: string;
    }>(
      `select key, name, category, summary
         from skills
        where status = 'active'
          and (tenant_id is null or tenant_id = $1)
        order by category, name`,
      [context.tenantId],
    );
    return rows.map((row) => ({
      key: row.key,
      name: row.name,
      category: row.category,
      summary: row.summary,
    }));
  });
}

export async function getSkill(context: UserContext, key: string): Promise<SkillView | null> {
  const normalized = key.trim().toLowerCase();
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:use", departmentResource(context));
    const { rows } = await client.query(
      `select id, key, name, icon, category, summary, hint, status, origin, version, updated_at
         from skills
        where key = $1 and status <> 'retired'
          and (tenant_id is null or tenant_id = $2)
        limit 1`,
      [normalized, context.tenantId],
    );
    return rows[0] ? toSkillView(rows[0]) : null;
  });
}

export interface SkillDetailView {
  skill: SkillView;
  /** 当前已发布版本快照里的提示词；无快照时回退到 skills 行 */
  promptBody: string;
  /** 当前已发布版本快照里的契约；无快照时回退到 skills.config */
  contract: SkillContract;
}

/** 详情页读取：技能卡片字段 + 已发布提示词 + 已发布契约 */
export async function getSkillDetail(
  context: UserContext,
  key: string,
): Promise<SkillDetailView | null> {
  const normalized = key.trim().toLowerCase();
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:use", departmentResource(context));
    const { rows } = await client.query<
      Record<string, unknown> & { prompt_body: string; config: unknown; snapshot: unknown }
    >(
      `select s.id, s.key, s.name, s.icon, s.category, s.summary, s.hint, s.status, s.origin,
              s.version, s.updated_at, s.prompt_body, s.config, v.snapshot
         from skills s
         left join skill_versions v
           on v.skill_id = s.id
          and v.version = s.version
          and v.status = 'published'
        where s.key = $1 and s.status <> 'retired'
          and (s.tenant_id is null or s.tenant_id = $2)
        limit 1`,
      [normalized, context.tenantId],
    );
    const row = rows[0];
    if (!row) {
      return null;
    }
    const snapshot =
      row.snapshot !== null && typeof row.snapshot === "object" && !Array.isArray(row.snapshot)
        ? (row.snapshot as Record<string, unknown>)
        : null;
    return {
      skill: toSkillView(row),
      promptBody:
        typeof snapshot?.prompt_body === "string" ? snapshot.prompt_body : String(row.prompt_body ?? ""),
      contract: normalizeContract(snapshot?.config ?? row.config),
    };
  });
}

export interface CreateSkillInput {
  key: string;
  name: string;
  icon?: string;
  category?: string;
  summary?: string;
  hint?: string;
  promptBody?: string;
}

export async function createSkill(context: UserContext, input: CreateSkillInput): Promise<SkillView> {
  const key = input.key.trim().toLowerCase();
  const name = input.name.trim();
  if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(key)) {
    throw new SkillInputError("标识符只能使用小写字母、数字与连字符（2–64 位）");
  }
  if (name.length === 0 || name.length > 60) {
    throw new SkillInputError("名称不能为空且不超过 60 字");
  }

  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:create", departmentResource(context));
    const existing = await client.query("select 1 from skills where key = $1", [key]);
    if (existing.rows[0]) {
      throw new SkillInputError("该技能标识符已存在");
    }
    const { rows } = await client.query(
      `insert into skills
        (tenant_id, key, name, icon, category, summary, hint, prompt_body, origin, status, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'tenant', 'active', $9)
       returning id, key, name, icon, category, summary, hint, status, origin, version, updated_at`,
      [
        context.tenantId,
        key,
        name,
        (input.icon ?? "🧩").slice(0, 8),
        input.category ?? DEFAULT_CATEGORY,
        (input.summary ?? "").slice(0, 500),
        (input.hint ?? "").slice(0, 500),
        (input.promptBody ?? "").slice(0, MAX_PROMPT_INPUT),
        context.userId,
      ],
    );
    await client.query(
      `insert into skill_versions (tenant_id, skill_id, version, status, snapshot, note, created_by)
       values ($1, $2, $3, 'published', $4::jsonb, '创建', $5)`,
      [
        context.tenantId,
        rows[0].id,
        rows[0].version,
        JSON.stringify({
          name: rows[0].name,
          icon: rows[0].icon,
          category: rows[0].category,
          summary: rows[0].summary,
          hint: rows[0].hint,
          prompt_body: (input.promptBody ?? "").slice(0, MAX_PROMPT_INPUT),
          config: {},
        }),
        context.userId,
      ],
    );
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "skill.created",
      targetType: "skill",
      targetId: String(rows[0].id),
      departmentId: context.activeDepartmentId,
      payload: { key, name, category: input.category ?? DEFAULT_CATEGORY },
    });
    return toSkillView(rows[0]);
  });
}

/**
 * 兼容入口：编辑保存 = 写草稿 + 立即发布，保持现有页面「保存即生效」。
 * 草稿/发布分离的 UI 接入后，改为直接调用 saveSkillDraft / publishSkill。
 */
export async function updateSkill(
  context: UserContext,
  key: string,
  input: SaveSkillDraftInput,
): Promise<SkillView> {
  await saveSkillDraft(context, key, input);
  return publishSkillAfterEdit(context, key, "编辑保存");
}

export async function setSkillStatus(
  context: UserContext,
  key: string,
  status: SkillStatus,
): Promise<void> {
  if (!["active", "draft", "retired"].includes(status)) {
    throw new SkillInputError("状态不合法");
  }
  const normalized = key.trim().toLowerCase();
  await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:edit", departmentResource(context));
    const { rows } = await client.query<{ id: string }>(
      `update skills set status = $3, updated_at = now()
        where key = $1 and tenant_id = $2
        returning id`,
      [normalized, context.tenantId, status],
    );
    const updated = rows[0];
    if (!updated) {
      throw new SkillInputError("技能不存在，或内置技能不允许停用");
    }
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "skill.status_changed",
      targetType: "skill",
      targetId: updated.id,
      departmentId: context.activeDepartmentId,
      payload: { key: normalized, status },
    });
  });
}

export async function deleteSkill(context: UserContext, key: string): Promise<void> {
  if (context.accessLevel !== "L1") {
    throw new SkillInputError("删除技能仅允许 L1");
  }
  const normalized = key.trim().toLowerCase();
  await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:edit", departmentResource(context));
    const existing = await client.query<{ id: string }>(
      `select id from skills where key = $1 and tenant_id = $2 limit 1`,
      [normalized, context.tenantId],
    );
    const row = existing.rows[0];
    if (!row) {
      throw new SkillInputError("技能不存在，或内置技能不允许删除");
    }
    await client.query(`delete from skills where id = $1`, [row.id]);
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "skill.deleted",
      targetType: "skill",
      targetId: row.id,
      departmentId: context.activeDepartmentId,
      payload: { key: normalized },
    });
  });
}

export async function listSkillRuns(
  context: UserContext,
  skillKey?: string,
  limit = 20,
): Promise<SkillRunView[]> {
  const capped = Math.min(Math.max(limit, 1), 50);
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:use", departmentResource(context));
    const { rows } = await client.query(
      `select r.id, r.skill_key, r.kind, r.status, r.input, r.output, r.error,
              r.created_at, r.finished_at, u.name as created_by_name
         from skill_runs r
         left join users u on u.id = r.created_by
        where r.tenant_id = $1
          and ($2::text is null or r.skill_key = $2)
        order by r.created_at desc
        limit $3`,
      [context.tenantId, skillKey?.trim().toLowerCase() ?? null, capped],
    );
    return rows.map(toRunView);
  });
}

/* buildSkillPrompt / summarizeSkillOutput 已移到 src/lib/skills/prompt.ts，并在文件顶部重导出 */

/**
 * 兼容入口：保持既有调用方不变；真实执行在 src/lib/skills/executor.ts。
 * 失败时抛出 SkillInputError，由页面 / action 统一提示。
 */
export async function runPromptSkill(
  context: UserContext,
  key: string,
  input: Record<string, unknown>,
): Promise<{ runId: string; output: string; attempts: number }> {
  const result = await executeSkillRun(context, key, input);
  if (result.status !== "done") {
    throw new SkillInputError(result.message ?? "技能执行失败");
  }
  return { runId: result.runId, output: result.text, attempts: result.attempts ?? 1 };
}

export async function listSkillBindings(context: UserContext): Promise<SkillBindingView> {
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:edit", departmentResource(context));

    const departments = await client.query<{ id: string; name: string; skill_ids: string[] }>(
      `select d.id, d.name, coalesce(p.skill_ids, '{}'::text[]) as skill_ids
         from departments d
         left join department_packs p on p.department_id = d.id
        where d.tenant_id = $1
        order by d.sort_order, d.name`,
      [context.tenantId],
    );
    const employees = await client.query<{ id: string; name: string; status: string; skill_keys: string[] }>(
      `select id, name, status, skill_keys
         from ai_employees
        where tenant_id = $1
        order by created_at`,
      [context.tenantId],
    );
    const catalog = await client.query<{ key: string; name: string; category: string }>(
      `select key, name, category from skills
        where status = 'active'
          and (tenant_id is null or tenant_id = $1)
        order by category, name`,
      [context.tenantId],
    );

    return {
      departments: departments.rows.map((row) => ({
        id: row.id,
        name: row.name,
        skillKeys: row.skill_ids ?? [],
      })),
      employees: employees.rows.map((row) => ({
        id: row.id,
        name: row.name,
        status: row.status,
        skillKeys: row.skill_keys ?? [],
      })),
      catalog: catalog.rows,
    };
  });
}

export async function setDepartmentSkills(
  context: UserContext,
  departmentId: string,
  keys: string[],
): Promise<void> {
  if (context.accessLevel !== "L1") {
    throw new SkillInputError("部门能力包仅允许 L1 修改");
  }
  const normalized = normalizeSkillKeys(keys);
  await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:edit", {
      kind: "department",
      id: departmentId,
      departmentId,
    });
    await assertSkillKeys(client, context, normalized);
    await client.query(
      `insert into department_packs (department_id, skill_ids, updated_by, updated_at)
       values ($1, $2::text[], $3, now())
       on conflict (department_id) do update
         set skill_ids = excluded.skill_ids,
             updated_by = excluded.updated_by,
             updated_at = now()`,
      [departmentId, normalized, context.userId],
    );
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "department.skills_updated",
      targetType: "department",
      targetId: departmentId,
      departmentId,
      payload: { skillKeys: normalized },
    });
  });
}

export async function setEmployeeSkills(
  context: UserContext,
  employeeId: string,
  keys: string[],
): Promise<void> {
  if (context.accessLevel !== "L1") {
    throw new SkillInputError("AI 员工技能绑定仅允许 L1 修改");
  }
  const normalized = normalizeSkillKeys(keys);
  await withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:edit", departmentResource(context));
    await assertSkillKeys(client, context, normalized);
    const { rowCount } = await client.query(
      `update ai_employees set skill_keys = $2::text[] where id = $1 and tenant_id = $3`,
      [employeeId, normalized, context.tenantId],
    );
    if (rowCount === 0) {
      throw new SkillInputError("AI 员工不存在或无权操作");
    }
    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "ai_employee.skills_updated",
      targetType: "ai_employee",
      targetId: employeeId,
      departmentId: context.activeDepartmentId,
      payload: { skillKeys: normalized },
    });
  });
}
