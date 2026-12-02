/**
 * 技能版本与发布（Skill 模块切片 4）。
 *
 * 状态机（与 0118 迁移的部分唯一索引一致）：
 * - `skills.version` 只表示最近已发布版本号；
 * - 草稿固定占 `skills.version + 1`，保存只覆盖 draft；
 * - 发布：draft → published，旧 published → archived，再推进 `skills.version`；
 * - 回滚：复制目标历史快照为 `version + 1` 并直接发布，不修改历史行。
 */
import type { PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import { withUserContext, type UserContext } from "@/lib/db/user-context";
import { normalizeContract } from "@/lib/skills/contract";
import { assertSkillContract } from "@/lib/skills/guard";
import { MAX_PROMPT_INPUT } from "@/lib/skills/prompt";
import {
  SkillInputError,
  departmentResource,
  toSkillView,
  type SkillView,
} from "@/lib/skills/shared";
import { requireContextPermission } from "@/lib/permissions/server";

export interface SaveSkillDraftInput {
  name?: string;
  icon?: string;
  category?: string;
  summary?: string;
  hint?: string;
  promptBody?: string;
  /** 读取时的 `updatedAt`；不一致说明已被他人修改 */
  expectedUpdatedAt?: string;
}

export interface SkillVersionView {
  id: string;
  version: number;
  status: "draft" | "published" | "archived";
  note: string | null;
  createdAt: string;
  createdByName: string | null;
}

interface SkillRow {
  id: string;
  version: number;
  name: string;
  icon: string;
  category: string;
  summary: string;
  hint: string;
  prompt_body: string;
  config: unknown;
  updated_at: Date;
}

interface VersionRow {
  id: string;
  version: number;
  snapshot: unknown;
}

const SKILL_COLUMNS = `id, version, name, icon, category, summary, hint, prompt_body, config, updated_at`;
const SKILL_RETURNING = `id, key, name, icon, category, summary, hint, status, origin, version, updated_at`;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function snapshotOf(row: {
  name: string;
  icon: string;
  category: string;
  summary: string;
  hint: string;
  prompt_body: string;
  config: unknown;
}): Record<string, unknown> {
  return {
    name: row.name,
    icon: row.icon,
    category: row.category,
    summary: row.summary,
    hint: row.hint,
    prompt_body: row.prompt_body,
    config: row.config,
  };
}

function snapshotText(snapshot: Record<string, unknown>, key: string, fallback: string): string {
  const value = snapshot[key];
  return typeof value === "string" ? value : fallback;
}

/**
 * 保存草稿：更新 skills 行（不推进 version），覆盖 `version + 1` 的 draft 快照。
 * 使用 `for update` + `expectedUpdatedAt` 防并发覆盖。
 */
export async function saveSkillDraft(
  context: UserContext,
  key: string,
  input: SaveSkillDraftInput,
): Promise<SkillView> {
  const normalized = key.trim().toLowerCase();

  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:edit", departmentResource(context));

    const existing = await client.query<SkillRow>(
      `select ${SKILL_COLUMNS} from skills
        where key = $1 and tenant_id = $2
        for update`,
      [normalized, context.tenantId],
    );
    const row = existing.rows[0];
    if (!row) {
      throw new SkillInputError("技能不存在，或内置技能不允许在界面修改");
    }
    if (input.expectedUpdatedAt && row.updated_at.toISOString() !== input.expectedUpdatedAt) {
      throw new SkillInputError("技能已被他人更新，请刷新后重试");
    }

    // 保存不修改契约，但必须保证线上契约仍可执行；工具解析只对 L1 生效
    const published = await client.query<{ snapshot: unknown }>(
      `select snapshot from skill_versions
        where skill_id = $1 and status = 'published'
        limit 1`,
      [row.id],
    );
    const publishedSnapshot = isPlainObject(published.rows[0]?.snapshot)
      ? published.rows[0].snapshot
      : null;
    await assertSkillContract(context, normalizeContract(publishedSnapshot?.config ?? row.config));

    const updated = await client.query<SkillRow>(
      `update skills
          set name = coalesce($3, name),
              icon = coalesce($4, icon),
              category = coalesce($5, category),
              summary = coalesce($6, summary),
              hint = coalesce($7, hint),
              prompt_body = coalesce($8, prompt_body),
              updated_at = now()
        where id = $1 and tenant_id = $2
        returning ${SKILL_COLUMNS}`,
      [
        row.id,
        context.tenantId,
        input.name?.trim() || null,
        input.icon?.slice(0, 8) || null,
        input.category || null,
        input.summary?.slice(0, 500) ?? null,
        input.hint?.slice(0, 500) ?? null,
        input.promptBody?.slice(0, MAX_PROMPT_INPUT) ?? null,
      ],
    );
    const next = updated.rows[0];
    if (!next) {
      throw new SkillInputError("技能不存在，或内置技能不允许在界面修改");
    }

    // 同一技能只保留一条 draft；版本号固定为已发布版本 + 1
    await client.query(`delete from skill_versions where skill_id = $1 and status = 'draft'`, [
      row.id,
    ]);
    const draftVersion = row.version + 1;
    await client.query(
      `insert into skill_versions (tenant_id, skill_id, version, status, snapshot, created_by)
       values ($1, $2, $3, 'draft', $4::jsonb, $5)`,
      [context.tenantId, row.id, draftVersion, JSON.stringify(snapshotOf(next)), context.userId],
    );

    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "skill.draft_saved",
      targetType: "skill",
      targetId: row.id,
      departmentId: context.activeDepartmentId,
      payload: { key: normalized, draftVersion },
    });

    return toSkillView({
      ...next,
      key: normalized,
      status: "active",
      origin: "tenant",
    });
  });
}

/** 发布当前草稿：旧已发布归档，草稿转正，`skills.version` 指向新版本 */
async function publishWithClient(
  client: PoolClient,
  context: UserContext,
  normalized: string,
  note?: string,
): Promise<SkillView> {
  const skill = await client.query<{ id: string; version: number; config: unknown }>(
    `select id, version, config from skills
      where key = $1 and tenant_id = $2
      for update`,
    [normalized, context.tenantId],
  );
  const row = skill.rows[0];
  if (!row) {
    throw new SkillInputError("技能不存在，或内置技能不允许发布");
  }

  const draft = await client.query<VersionRow>(
    `select id, version, snapshot from skill_versions
      where skill_id = $1 and status = 'draft'
      order by version desc
      limit 1
      for update`,
    [row.id],
  );
  const currentDraft = draft.rows[0];
  if (!currentDraft) {
    throw new SkillInputError("没有待发布的草稿");
  }
  if (currentDraft.version !== row.version + 1) {
    throw new SkillInputError("草稿版本与已发布版本不一致，请重新保存");
  }

  // 发布前校验草稿快照的契约：坏契约不能进入线上执行
  const draftSnapshot = isPlainObject(currentDraft.snapshot) ? currentDraft.snapshot : {};
  await assertSkillContract(context, normalizeContract(draftSnapshot.config ?? row.config));

  await client.query(
    `update skill_versions set status = 'archived'
      where skill_id = $1 and status = 'published'`,
    [row.id],
  );
  await client.query(
    `update skill_versions
        set status = 'published', note = coalesce($2, note)
      where id = $1`,
    [currentDraft.id, note?.slice(0, 500) ?? null],
  );
  const updated = await client.query<Record<string, unknown>>(
    `update skills
        set version = $2, updated_at = now()
      where id = $1
      returning ${SKILL_RETURNING}`,
    [row.id, currentDraft.version],
  );

  await auditInTx(client, context, {
    actorUserId: context.userId,
    action: "skill.published",
    targetType: "skill",
    targetId: row.id,
    departmentId: context.activeDepartmentId,
    payload: { key: normalized, version: currentDraft.version },
  });

  return toSkillView(updated.rows[0]);
}

/** 显式发布：需要 `skill:publish` */
export async function publishSkill(
  context: UserContext,
  key: string,
  note?: string,
): Promise<SkillView> {
  const normalized = key.trim().toLowerCase();
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:publish", departmentResource(context));
    return publishWithClient(client, context, normalized, note);
  });
}

/**
 * 编辑保存后的立即发布：权限仍按 `skill:edit`，
 * 避免只有编辑权、没有发布权的角色在保存时被拦截。
 */
export async function publishSkillAfterEdit(
  context: UserContext,
  key: string,
  note?: string,
): Promise<SkillView> {
  const normalized = key.trim().toLowerCase();
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:edit", departmentResource(context));
    return publishWithClient(client, context, normalized, note);
  });
}

/** 回滚：复制目标历史快照为新版本并直接发布，不改历史行 */
export async function rollbackSkill(
  context: UserContext,
  key: string,
  targetVersion: number,
): Promise<SkillView> {
  const normalized = key.trim().toLowerCase();
  if (!Number.isInteger(targetVersion) || targetVersion < 1) {
    throw new SkillInputError("目标版本不合法");
  }

  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:publish", departmentResource(context));

    const skill = await client.query<SkillRow>(
      `select ${SKILL_COLUMNS} from skills
        where key = $1 and tenant_id = $2
        for update`,
      [normalized, context.tenantId],
    );
    const row = skill.rows[0];
    if (!row) {
      throw new SkillInputError("技能不存在，或内置技能不允许回滚");
    }

    const target = await client.query<VersionRow>(
      `select id, version, snapshot from skill_versions
        where skill_id = $1 and version = $2 and status in ('published', 'archived')
        limit 1`,
      [row.id, targetVersion],
    );
    const source = target.rows[0];
    if (!source) {
      throw new SkillInputError("目标版本不存在或不可回滚");
    }
    const snapshot = isPlainObject(source.snapshot) ? source.snapshot : {};
    await assertSkillContract(context, normalizeContract(snapshot.config ?? row.config));
    const nextVersion = row.version + 1;

    await client.query(`delete from skill_versions where skill_id = $1 and status = 'draft'`, [
      row.id,
    ]);
    await client.query(
      `update skill_versions set status = 'archived'
        where skill_id = $1 and status = 'published'`,
      [row.id],
    );
    await client.query(
      `insert into skill_versions (tenant_id, skill_id, version, status, snapshot, note, created_by)
       values ($1, $2, $3, 'published', $4::jsonb, $5, $6)`,
      [
        context.tenantId,
        row.id,
        nextVersion,
        JSON.stringify(snapshot),
        `回滚自 v${targetVersion}`,
        context.userId,
      ],
    );

    const updated = await client.query<Record<string, unknown>>(
      `update skills
          set name = $2,
              icon = $3,
              category = $4,
              summary = $5,
              hint = $6,
              prompt_body = $7,
              config = $8::jsonb,
              version = $9,
              updated_at = now()
        where id = $1
        returning ${SKILL_RETURNING}`,
      [
        row.id,
        snapshotText(snapshot, "name", row.name),
        snapshotText(snapshot, "icon", row.icon),
        snapshotText(snapshot, "category", row.category),
        snapshotText(snapshot, "summary", row.summary),
        snapshotText(snapshot, "hint", row.hint),
        snapshotText(snapshot, "prompt_body", row.prompt_body),
        JSON.stringify(isPlainObject(snapshot.config) ? snapshot.config : row.config),
        nextVersion,
      ],
    );

    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "skill.rolled_back",
      targetType: "skill",
      targetId: row.id,
      departmentId: context.activeDepartmentId,
      payload: { key: normalized, fromVersion: targetVersion, toVersion: nextVersion },
    });

    return toSkillView(updated.rows[0]);
  });
}

/** 版本历史：仅可见技能；按版本倒序 */
export async function listSkillVersions(
  context: UserContext,
  key: string,
  limit = 20,
): Promise<SkillVersionView[]> {
  const normalized = key.trim().toLowerCase();
  const capped = Math.min(Math.max(limit, 1), 50);

  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:use", departmentResource(context));
    const { rows } = await client.query<{
      id: string;
      version: number;
      status: "draft" | "published" | "archived";
      note: string | null;
      created_at: Date;
      created_by_name: string | null;
    }>(
      `select v.id, v.version, v.status, v.note, v.created_at, u.name as created_by_name
         from skill_versions v
         join skills s on s.id = v.skill_id
         left join users u on u.id = v.created_by
        where s.key = $1
          and (s.tenant_id is null or s.tenant_id = $2)
        order by v.version desc
        limit $3`,
      [normalized, context.tenantId, capped],
    );
    return rows.map((row) => ({
      id: row.id,
      version: row.version,
      status: row.status,
      note: row.note,
      createdAt: row.created_at.toISOString(),
      createdByName: row.created_by_name,
    }));
  });
}

export interface SkillVersionDetailView extends SkillVersionView {
  snapshot: Record<string, unknown>;
}

/** 读取单个版本快照；用于版本历史里的「查看快照」 */
export async function getSkillVersion(
  context: UserContext,
  key: string,
  version: number,
): Promise<SkillVersionDetailView | null> {
  const normalized = key.trim().toLowerCase();
  if (!Number.isInteger(version) || version < 1) {
    return null;
  }

  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:use", departmentResource(context));
    const { rows } = await client.query<{
      id: string;
      version: number;
      status: "draft" | "published" | "archived";
      note: string | null;
      snapshot: unknown;
      created_at: Date;
      created_by_name: string | null;
    }>(
      `select v.id, v.version, v.status, v.note, v.snapshot, v.created_at,
              u.name as created_by_name
         from skill_versions v
         join skills s on s.id = v.skill_id
         left join users u on u.id = v.created_by
        where s.key = $1 and v.version = $2
          and (s.tenant_id is null or s.tenant_id = $3)
        limit 1`,
      [normalized, version, context.tenantId],
    );
    const row = rows[0];
    if (!row) {
      return null;
    }
    return {
      id: row.id,
      version: row.version,
      status: row.status,
      note: row.note,
      createdAt: row.created_at.toISOString(),
      createdByName: row.created_by_name,
      snapshot: isPlainObject(row.snapshot) ? row.snapshot : {},
    };
  });
}
