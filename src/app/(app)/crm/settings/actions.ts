"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { pinyin } from "pinyin-pro";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import {
  CRM_DICTIONARY_CODE_MAX,
  crmDictionaryCodePrefix,
  findCrmDictionaryType,
} from "@/lib/crm/dictionary";
import { normalizeDedupDomain, validateDedupDomain } from "@/lib/crm/dedup";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";

type ActionResult = { ok: true; message: string } | { ok: false; message: string };

const CLAIM_MODES = new Set(["self", "assign"]);

/** 取显示名称的拼音首字母：「经销商」→ jxs；非中文连续串按整段取首字母 */
function initialsFromLabel(label: string): string {
  const syllables = pinyin(label, {
    toneType: "none",
    type: "array",
    nonZh: "consecutive",
  });
  return syllables
    .map((syllable) => syllable.trim().charAt(0))
    .join("")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, CRM_DICTIONARY_CODE_MAX - 3);
}

/** 产品与产品名称的配对后缀：优先取显示名里的 BD 编号，保证两者自动生成的编码一致 */
function productPairSuffix(label: string): string {
  const match = /bd[\s_-]*(\d+)/i.exec(label);
  return match ? `bd${match[1]}` : "";
}

/** 默认编码：类型别名 + 首字母，如经销商 → ct_jxs；纯符号时退回随机短码 */
function defaultDictionaryCode(dictType: string, label: string): string {
  const prefix = crmDictionaryCodePrefix(dictType);
  const pairSuffix =
    dictType === "product" || dictType === "product_name" ? productPairSuffix(label) : "";
  const initials =
    pairSuffix || initialsFromLabel(label) || Date.now().toString(36).slice(-4);
  return `${prefix}${initials}`.slice(0, CRM_DICTIONARY_CODE_MAX);
}

function assertDictionaryCode(code: string): void {
  if (!code || code.length > CRM_DICTIONARY_CODE_MAX) {
    throw new Error(`选项编码必填且不超过 ${CRM_DICTIONARY_CODE_MAX} 个字符`);
  }
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(code)) {
    throw new Error("选项编码只能使用小写字母、数字、下划线和短横线");
  }
}

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function toInt(value: unknown, field: string, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    throw new Error(`${field}必须是整数`);
  }
  if (parsed < min || parsed > max) {
    throw new Error(`${field}需在 ${min} 到 ${max} 之间`);
  }
  return parsed;
}

function refresh(): void {
  revalidatePath("/crm/settings");
  revalidatePath("/crm/accounts");
  revalidatePath("/crm/archives");
}

/** 自定义选项新增 / 修改：租户级配置，库策略只允许 L1 写入 */
export async function saveDictionaryItem(input: {
  id?: string;
  dictType: string;
  code: string;
  label: string;
  labelEn?: string;
  sort: number;
  enabled: boolean;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const id = text(input.id);
    const dictType = text(input.dictType);
    const rawCode = text(input.code).toLowerCase();
    const label = text(input.label);
    const labelEn = text(input.labelEn).slice(0, 120);
    const sort = toInt(input.sort ?? 0, "排序", 0, 9999);
    const enabled = Boolean(input.enabled);

    if (!dictType || dictType.length > 40) {
      throw new Error("选项类型必填且不超过 40 字符");
    }
    if (!label || label.length > 80) {
      throw new Error("显示名称必填且不超过 80 字符");
    }
    if (context.accessLevel !== "L1") {
      throw new Error("自定义选项是租户级配置，只有 L1 可以保存");
    }

    let message = "选项已新增";

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:dict_manage", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });

      if (!id) {
        const code = rawCode || defaultDictionaryCode(dictType, label);
        assertDictionaryCode(code);
        try {
          await client.query(
            `insert into trade_dictionaries (tenant_id, dict_type, code, label, label_en, sort, enabled)
             values ($1, $2, $3, $4, $5, $6, $7)`,
            [context.tenantId, dictType, code, label, labelEn || null, sort, enabled],
          );
        } catch (error) {
          if ((error as { code?: string }).code === "23505") {
            throw new Error("同一类型下该编码已存在");
          }
          throw error;
        }

        await auditInTx(client, context, {
          actorUserId: context.userId,
          departmentId: context.activeDepartmentId,
          action: "crm.dictionary_created",
          targetType: "trade_dictionary",
          payload: { dictType, code, label, labelEn, sort, enabled },
        });
        message = rawCode ? "选项已新增" : `选项已新增，编码为 ${code}`;
        return;
      }

      const existing = await client.query<{ dict_type: string; code: string }>(
        "select dict_type, code from trade_dictionaries where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      const row = existing.rows[0];
      if (!row) {
        throw new Error("选项不存在或无权修改");
      }

      const previousType = row.dict_type;
      const previousCode = row.code;
      const meta = findCrmDictionaryType(previousType);

      // 引用面：该编码在客户档案对应列里被多少条记录使用
      let usage = 0;
      if (meta) {
        const used = await client.query<{ total: number }>(
          `select count(*)::int as total
             from crm_accounts
            where tenant_id = $1 and ${meta.column} = $2`,
          [context.tenantId, previousCode],
        );
        usage = used.rows[0]?.total ?? 0;
      }

      if (dictType !== previousType && usage > 0) {
        throw new Error(`该选项已有 ${usage} 条客户档案使用，不能更换选项类型`);
      }

      let code = rawCode || previousCode;
      if (!rawCode && dictType !== previousType) {
        const oldPrefix = crmDictionaryCodePrefix(previousType);
        const rest = previousCode.startsWith(oldPrefix)
          ? previousCode.slice(oldPrefix.length)
          : previousCode;
        code = `${crmDictionaryCodePrefix(dictType)}${rest}`.slice(0, CRM_DICTIONARY_CODE_MAX);
      }
      assertDictionaryCode(code);

      const codeChanged = code !== previousCode;
      let affected = 0;

      try {
        const updated = await client.query(
          `update trade_dictionaries
              set dict_type = $1, code = $2, label = $3, label_en = $4, sort = $5, enabled = $6, updated_at = now()
            where id = $7 and tenant_id = $8`,
          [dictType, code, label, labelEn || null, sort, enabled, id, context.tenantId],
        );
        if (updated.rowCount === 0) {
          throw new Error("选项不存在或无权修改");
        }
        if (codeChanged && meta) {
          const cascade = await client.query(
            `update crm_accounts
                set ${meta.column} = $1
              where tenant_id = $2 and ${meta.column} = $3`,
            [code, context.tenantId, previousCode],
          );
          affected = cascade.rowCount ?? 0;
        }
      } catch (error) {
        if ((error as { code?: string }).code === "23505") {
          throw new Error("同一类型下该编码已存在");
        }
        throw error;
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "crm.dictionary_updated",
        targetType: "trade_dictionary",
        targetId: id,
        payload: {
          dictType,
          code,
          label,
          labelEn,
          sort,
          enabled,
          previousDictType: previousType,
          previousCode,
          affectedAccounts: affected,
        },
      });

      message =
        affected > 0
          ? `选项已更新，${affected} 条客户档案的编码已同步为 ${code}`
          : "选项已更新";
    });

    refresh();
    return { ok: true, message };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 自定义选项删除：只允许删除没有任何客户档案引用的项，引用中的请先停用 */
export async function deleteDictionaryItem(input: { id: string }): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(input.id);

    if (!id) {
      throw new Error("缺少选项");
    }
    if (context.accessLevel !== "L1") {
      throw new Error("自定义选项是租户级配置，只有 L1 可以删除");
    }

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:dict_manage", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });

      const existing = await client.query<{ dict_type: string; code: string; label: string }>(
        "select dict_type, code, label from trade_dictionaries where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      const row = existing.rows[0];
      if (!row) {
        throw new Error("选项不存在或无权删除");
      }

      const meta = findCrmDictionaryType(row.dict_type);
      if (meta) {
        const used = await client.query<{ total: number }>(
          `select count(*)::int as total
             from crm_accounts
            where tenant_id = $1 and ${meta.column} = $2`,
          [context.tenantId, row.code],
        );
        const usage = used.rows[0]?.total ?? 0;
        if (usage > 0) {
          throw new Error(`该选项仍有 ${usage} 条客户档案在用，不能删除；可以先停用`);
        }
      }

      await client.query("delete from trade_dictionaries where id = $1 and tenant_id = $2", [
        id,
        context.tenantId,
      ]);

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "crm.dictionary_deleted",
        targetType: "trade_dictionary",
        targetId: id,
        payload: { dictType: row.dict_type, code: row.code, label: row.label },
      });
    });

    refresh();
    return { ok: true, message: "选项已删除" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/**
 * 停用自定义选项：有客户引用时可先把引用批量迁移到另一个启用项，再停用。
 * 迁移只改客户档案；报价/合同的等级快照属于历史事实，保持原值。
 */
export async function disableDictionaryItem(input: {
  id: string;
  /** 迁移目标编码；不传表示仅停用，历史客户保留旧编码 */
  migrateToCode?: string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(input.id);
    const migrateToCode = text(input.migrateToCode).toLowerCase();

    if (!id) {
      throw new Error("缺少选项");
    }
    if (context.accessLevel !== "L1") {
      throw new Error("自定义选项是租户级配置，只有 L1 可以停用");
    }

    let message = "选项已停用";
    let affected = 0;

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:dict_manage", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });

      const existing = await client.query<{
        dict_type: string;
        code: string;
        label: string;
        enabled: boolean;
      }>(
        "select dict_type, code, label, enabled from trade_dictionaries where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      const row = existing.rows[0];
      if (!row) {
        throw new Error("选项不存在或无权修改");
      }
      if (!row.enabled) {
        message = "选项已停用";
        return;
      }

      const meta = findCrmDictionaryType(row.dict_type);

      if (migrateToCode) {
        if (!meta) {
          throw new Error("该类型不支持迁移客户数据");
        }
        if (migrateToCode === row.code.toLowerCase()) {
          throw new Error("迁移目标不能是同一项");
        }
        const target = await client.query<{ code: string; label: string }>(
          `select code, label
             from trade_dictionaries
            where tenant_id = $1 and dict_type = $2 and lower(code) = $3
              and enabled and id <> $4`,
          [context.tenantId, row.dict_type, migrateToCode, id],
        );
        const targetRow = target.rows[0];
        if (!targetRow) {
          throw new Error("迁移目标不存在或已停用");
        }
        const cascade = await client.query(
          `update crm_accounts
              set ${meta.column} = $1
            where tenant_id = $2 and ${meta.column} = $3`,
          [targetRow.code, context.tenantId, row.code],
        );
        affected = cascade.rowCount ?? 0;
        // 区域与国家对客户档案是同一口径，迁移时保持两列一致
        if (meta.column === "region") {
          await client.query(
            `update crm_accounts set country = $1 where tenant_id = $2 and country = $3`,
            [targetRow.code, context.tenantId, row.code],
          );
        }
        message =
          affected > 0
            ? `已停用，${affected} 条客户档案迁移到「${targetRow.label}」`
            : "选项已停用";
      } else if (meta) {
        const used = await client.query<{ total: number }>(
          `select count(*)::int as total
             from crm_accounts
            where tenant_id = $1 and ${meta.column} = $2`,
          [context.tenantId, row.code],
        );
        const usage = used.rows[0]?.total ?? 0;
        if (usage > 0) {
          message = `已停用；${usage} 条历史客户仍保留该编码，列表会显示编码本身`;
        }
      }

      await client.query(
        "update trade_dictionaries set enabled = false, updated_at = now() where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "crm.dictionary_updated",
        targetType: "trade_dictionary",
        targetId: id,
        payload: {
          dictType: row.dict_type,
          code: row.code,
          label: row.label,
          enabled: false,
          migrateToCode: migrateToCode || null,
          affectedAccounts: affected,
        },
      });
    });

    refresh();
    return { ok: true, message };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 编号规则：前缀按编号类型维护，只影响之后生成的新编号 */
export async function saveCodeRule(input: {
  codeType: string;
  prefix: string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const codeType = text(input.codeType);
    const prefix = text(input.prefix).toUpperCase();
    if (!codeType) {
      throw new Error("缺少编号类型");
    }
    if (!prefix || prefix.length > 4) {
      throw new Error("编号前缀必填且不超过 4 个字符");
    }
    if (!/^[A-Z0-9]+$/.test(prefix)) {
      throw new Error("编号前缀只能使用字母或数字");
    }
    if (context.accessLevel !== "L1") {
      throw new Error("编号规则是租户级配置，只有 L1 可以保存");
    }

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:dict_manage", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });

      await client.query("select app.save_trade_code_rule($1, $2)", [codeType, prefix]);

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "crm.code_rule_saved",
        targetType: "trade_code_rule",
        payload: { codeType, prefix },
      });
    });

    refresh();
    return { ok: true, message: "编号规则已保存，从下一个编号开始生效" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 部门公共池策略：L1 或本部门 L2 */
export async function savePoolPolicy(input: {
  departmentId: string;
  holderCap: number;
  managerHolderCap: number;
  keyGradeThreshold: number;
  keyPendingTtlDays: number;
  claimMode: string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const departmentId = text(input.departmentId);
    if (!departmentId) {
      throw new Error("请选择部门");
    }
    const holderCap = toInt(input.holderCap, "成员私海上限", 0, 100000);
    const managerHolderCap = toInt(input.managerHolderCap, "主管私海上限", 0, 100000);
    const keyGradeThreshold = toInt(input.keyGradeThreshold, "重点池阈值", 0, 100);
    const keyPendingTtlDays = toInt(input.keyPendingTtlDays, "候选有效期", 1, 90);
    const claimMode = text(input.claimMode);
    if (!CLAIM_MODES.has(claimMode)) {
      throw new Error("领取方式只支持自助或分配");
    }

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:pool_policy", {
        kind: "department",
        id: departmentId,
        departmentId,
      });

      const department = await client.query<{ name: string }>(
        "select name from departments where id = $1 and tenant_id = $2",
        [departmentId, context.tenantId],
      );
      if (department.rowCount === 0) {
        throw new Error("部门不存在");
      }

      await client.query(
        `insert into crm_pool_policies
           (tenant_id, department_id, holder_cap, manager_holder_cap,
            key_grade_threshold, key_pending_ttl_days, claim_mode, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (tenant_id, department_id) do update
           set holder_cap = excluded.holder_cap,
               manager_holder_cap = excluded.manager_holder_cap,
               key_grade_threshold = excluded.key_grade_threshold,
               key_pending_ttl_days = excluded.key_pending_ttl_days,
               claim_mode = excluded.claim_mode,
               updated_by = excluded.updated_by,
               updated_at = now()`,
        [
          context.tenantId,
          departmentId,
          holderCap,
          managerHolderCap,
          keyGradeThreshold,
          keyPendingTtlDays,
          claimMode,
          context.userId,
        ],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: "crm.pool_policy_saved",
        targetType: "department",
        targetId: departmentId,
        payload: {
          departmentName: department.rows[0]?.name ?? null,
          holderCap,
          managerHolderCap,
          keyGradeThreshold,
          keyPendingTtlDays,
          claimMode,
        },
      });
    });

    refresh();
    return { ok: true, message: "公共池策略已保存" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 个体私海上限：覆盖部门策略，可带有效期；上限留空表示按部门策略 */
export async function saveHolderCap(input: {
  userId: string;
  holderCap: number | null;
  reason: string;
  validUntil: string;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const userId = text(input.userId);
    if (!userId) {
      throw new Error("请选择成员");
    }
    const holderCap =
      input.holderCap === null || String(input.holderCap).trim() === ""
        ? null
        : toInt(input.holderCap, "私海上限", 0, 100000);
    const reason = text(input.reason);
    if (reason.length > 200) {
      throw new Error("原因不超过 200 字符");
    }
    const validUntil = text(input.validUntil);

    await withUserContext(context, async (client) => {
      const member = await client.query<{ department_id: string; name: string | null }>(
        `select m.department_id, u.name
           from memberships m
           join users u on u.id = m.user_id
          where m.user_id = $1 and m.tenant_id = $2 and m.status = 'active'
          order by m.created_at
          limit 1`,
        [userId, context.tenantId],
      );
      const target = member.rows[0];
      if (!target) {
        throw new Error("目标成员不存在或没有有效任用");
      }

      await requireContextPermission(client, context, "crm:holder_cap", {
        kind: "membership",
        id: context.activeMembershipId ?? undefined,
        departmentId: target.department_id,
      });

      await client.query(
        `insert into crm_holder_caps
           (tenant_id, user_id, holder_cap, reason, valid_from, valid_until, updated_by)
         values ($1, $2, $3, $4, now(), $5::timestamptz, $6)
         on conflict (tenant_id, user_id) do update
           set holder_cap = excluded.holder_cap,
               reason = excluded.reason,
               valid_from = now(),
               valid_until = excluded.valid_until,
               updated_by = excluded.updated_by,
               updated_at = now()`,
        [context.tenantId, userId, holderCap, reason || null, validUntil || null, context.userId],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: target.department_id,
        action: "crm.holder_cap_saved",
        targetType: "user",
        targetId: userId,
        payload: { memberName: target.name, holderCap, reason, validUntil: validUntil || null },
      });
    });

    refresh();
    return { ok: true, message: "个体上限已保存" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

export async function removeHolderCap(input: { userId: string }): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const userId = text(input.userId);
    if (!userId) {
      throw new Error("成员 ID 缺失");
    }

    await withUserContext(context, async (client) => {
      const member = await client.query<{ department_id: string; name: string | null }>(
        `select m.department_id, u.name
           from memberships m
           join users u on u.id = m.user_id
          where m.user_id = $1 and m.tenant_id = $2
          order by m.created_at
          limit 1`,
        [userId, context.tenantId],
      );
      const target = member.rows[0];
      if (!target) {
        throw new Error("目标成员不存在");
      }

      await requireContextPermission(client, context, "crm:holder_cap", {
        kind: "membership",
        id: context.activeMembershipId ?? undefined,
        departmentId: target.department_id,
      });

      const removed = await client.query(
        "delete from crm_holder_caps where tenant_id = $1 and user_id = $2",
        [context.tenantId, userId],
      );
      if (removed.rowCount === 0) {
        throw new Error("该成员没有个体上限配置");
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: target.department_id,
        action: "crm.holder_cap_removed",
        targetType: "user",
        targetId: userId,
        payload: { memberName: target.name },
      });
    });

    refresh();
    return { ok: true, message: "已清除个体上限，回落到部门策略" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 免尾缀域名错误：唯一冲突与记录不存在给中文提示，其余交给统一权限文案 */
function dedupDomainErrorMessage(error: unknown): string {
  const code = (error as { code?: string } | null)?.code;
  if (code === "23505") {
    return "该域名已在免尾缀清单中";
  }
  if (code === "P0002") {
    return "域名不存在或已被删除";
  }
  return toPermissionMessage(error);
}

/** 免尾缀域名新增 / 启停：只影响之后的查重，不改历史数据 */
export async function saveDedupDomain(input: {
  id?: string;
  domain: string;
  enabled: boolean;
}): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const domain = normalizeDedupDomain(text(input.domain));
    const invalid = validateDedupDomain(domain);
    if (invalid) {
      throw new Error(invalid);
    }
    if (context.accessLevel !== "L1") {
      throw new Error("邮箱免尾缀清单是租户级配置，只有 L1 可以维护");
    }

    let savedDomain = domain;
    let savedEnabled = Boolean(input.enabled);

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:dict_manage", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });

      const result = await client.query<{
        result: { id: string; domain: string; enabled: boolean } | null;
      }>("select app.crm_dedup_domain_save($1, $2, $3) as result", [
        text(input.id) || null,
        domain,
        Boolean(input.enabled),
      ]);
      const saved = result.rows[0]?.result;
      if (!saved) {
        throw new Error("保存失败，请稍后重试");
      }
      savedDomain = saved.domain;
      savedEnabled = saved.enabled;

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: input.id ? "crm.dedup_domain_updated" : "crm.dedup_domain_created",
        targetType: "trade_dedup_domain",
        targetId: saved.id,
        payload: { domain: saved.domain, enabled: saved.enabled },
      });
    });

    refresh();
    const message = input.id
      ? `已${savedEnabled ? "启用" : "停用"} ${savedDomain}`
      : `已加入免尾缀清单：${savedDomain}`;
    return { ok: true, message };
  } catch (error) {
    return { ok: false, message: dedupDomainErrorMessage(error) };
  }
}

/** 删除免尾缀域名：删除后该域名的邮箱重新参与跨客户查重 */
export async function deleteDedupDomain(input: { id: string }): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const id = text(input.id);
    if (!id) {
      throw new Error("缺少域名标识");
    }
    if (context.accessLevel !== "L1") {
      throw new Error("邮箱免尾缀清单是租户级配置，只有 L1 可以维护");
    }

    let removedDomain = "";
    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:dict_manage", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });

      const existing = await client.query<{ domain: string }>(
        "select domain from trade_dedup_domains where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      const row = existing.rows[0];
      if (!row) {
        throw new Error("域名不存在或已被删除");
      }
      removedDomain = row.domain;

      await client.query("select app.crm_dedup_domain_delete($1)", [id]);

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "crm.dedup_domain_deleted",
        targetType: "trade_dedup_domain",
        targetId: id,
        payload: { domain: removedDomain },
      });
    });

    refresh();
    return { ok: true, message: `已删除 ${removedDomain}，该域名邮箱将重新参与查重` };
  } catch (error) {
    return { ok: false, message: dedupDomainErrorMessage(error) };
  }
}

export interface PaymentAccountInput {
  id?: string;
  method: string;
  currency: string;
  beneficiary: string;
  bankName: string;
  bankAddress: string;
  accountNumber: string;
  swiftCode: string;
  paypalEmail: string;
  wuReceiverName: string;
  wuReceiverCountry: string;
  wuReceiverPhone: string;
  isDefault: boolean;
}

/** 固定收款账户：租户级配置，只有 L1 可维护；合同保存时只做只读快照 */
export async function savePaymentAccount(input: PaymentAccountInput): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    if (context.accessLevel !== "L1") {
      throw new Error("收款账户是租户级配置，只有 L1 可以维护");
    }
    const id = text(input.id);
    const method = text(input.method);
    if (!method) {
      throw new Error("付款方式必填");
    }
    const currency = text(input.currency).toUpperCase();
    if (currency && !/^[A-Z]{3}$/.test(currency)) {
      throw new Error("币种需为 3 位代码");
    }
    const payload = {
      method,
      currency: currency || null,
      beneficiary: text(input.beneficiary) || null,
      bankName: text(input.bankName) || null,
      bankAddress: text(input.bankAddress) || null,
      accountNumber: text(input.accountNumber) || null,
      swiftCode: text(input.swiftCode) || null,
      paypalEmail: text(input.paypalEmail) || null,
      wuReceiverName: text(input.wuReceiverName) || null,
      wuReceiverCountry: text(input.wuReceiverCountry) || null,
      wuReceiverPhone: text(input.wuReceiverPhone) || null,
      isDefault: Boolean(input.isDefault),
    };

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:dict_manage", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });

      if (payload.isDefault) {
        await client.query(
          "update company_payment_accounts set is_default = false, updated_at = now() where tenant_id = $1",
          [context.tenantId],
        );
      }

      if (id) {
        const updated = await client.query(
          `update company_payment_accounts
              set method = $1, currency = $2, beneficiary = $3, bank_name = $4,
                  bank_address = $5, account_number = $6, swift_code = $7,
                  paypal_email = $8, wu_receiver_name = $9, wu_receiver_country = $10,
                  wu_receiver_phone = $11, is_default = $12, updated_at = now()
            where id = $13 and tenant_id = $14`,
          [
            payload.method,
            payload.currency,
            payload.beneficiary,
            payload.bankName,
            payload.bankAddress,
            payload.accountNumber,
            payload.swiftCode,
            payload.paypalEmail,
            payload.wuReceiverName,
            payload.wuReceiverCountry,
            payload.wuReceiverPhone,
            payload.isDefault,
            id,
            context.tenantId,
          ],
        );
        if (updated.rowCount === 0) {
          throw new Error("收款账户不存在或无权修改");
        }
      } else {
        await client.query(
          `insert into company_payment_accounts
             (tenant_id, method, currency, beneficiary, bank_name, bank_address,
              account_number, swift_code, paypal_email, wu_receiver_name,
              wu_receiver_country, wu_receiver_phone, is_default)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            context.tenantId,
            payload.method,
            payload.currency,
            payload.beneficiary,
            payload.bankName,
            payload.bankAddress,
            payload.accountNumber,
            payload.swiftCode,
            payload.paypalEmail,
            payload.wuReceiverName,
            payload.wuReceiverCountry,
            payload.wuReceiverPhone,
            payload.isDefault,
          ],
        );
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: id ? "crm.payment_account_updated" : "crm.payment_account_created",
        targetType: "company_payment_account",
        targetId: id || null,
        payload: { method, currency: currency || null },
      });
    });

    refresh();
    return { ok: true, message: id ? "收款账户已更新" : "收款账户已新增" };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? toPermissionMessage(error) : "保存收款账户失败",
    };
  }
}

export async function deletePaymentAccount(input: { id: string }): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(input.id);
    if (!id) {
      throw new Error("缺少账户标识");
    }
    if (context.accessLevel !== "L1") {
      throw new Error("收款账户是租户级配置，只有 L1 可以维护");
    }

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:dict_manage", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });
      const deleted = await client.query(
        "delete from company_payment_accounts where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      if (deleted.rowCount === 0) {
        throw new Error("收款账户不存在或已被删除");
      }
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "crm.payment_account_deleted",
        targetType: "company_payment_account",
        targetId: id,
      });
    });

    refresh();
    return { ok: true, message: "收款账户已删除" };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? toPermissionMessage(error) : "删除收款账户失败",
    };
  }
}

export interface TermTemplateInput {
  id?: string;
  name: string;
  sections: Record<string, string>;
  isDefault: boolean;
  legalApproved: boolean;
}

/** 英文合同条款模板：只允许 L1 维护，条款正文保存为纯文本 */
export async function saveTermTemplate(input: TermTemplateInput): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    if (context.accessLevel !== "L1") {
      throw new Error("合同条款模板只有 L1 可以维护");
    }
    const id = text(input.id);
    const name = text(input.name);
    if (!name || name.length > 120) {
      throw new Error("模板名称必填且不超过 120 字符");
    }
    const sections: Record<string, string> = {};
    for (const [key, value] of Object.entries(input.sections ?? {})) {
      const sectionKey = text(key).slice(0, 40);
      const content = text(value).slice(0, 4000);
      if (sectionKey && content) {
        sections[sectionKey] = content;
      }
    }
    if (Object.keys(sections).length === 0) {
      throw new Error("至少填写一段合同条款");
    }
    const isDefault = Boolean(input.isDefault);

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:dict_manage", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });

      if (isDefault) {
        await client.query(
          "update contract_term_templates set is_default = false, updated_at = now() where tenant_id = $1",
          [context.tenantId],
        );
      }

      if (id) {
        const updated = await client.query(
          `update contract_term_templates
              set name = $1, sections = $2::jsonb, is_default = $3,
                  legal_approved = $4, updated_at = now()
            where id = $5 and tenant_id = $6`,
          [name, JSON.stringify(sections), isDefault, Boolean(input.legalApproved), id, context.tenantId],
        );
        if (updated.rowCount === 0) {
          throw new Error("条款模板不存在或无权修改");
        }
      } else {
        await client.query(
          `insert into contract_term_templates
             (tenant_id, name, sections, is_default, legal_approved)
           values ($1, $2, $3::jsonb, $4, $5)`,
          [context.tenantId, name, JSON.stringify(sections), isDefault, Boolean(input.legalApproved)],
        );
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: id ? "crm.term_template_updated" : "crm.term_template_created",
        targetType: "contract_term_template",
        targetId: id || null,
        payload: { name, isDefault },
      });
    });

    refresh();
    return { ok: true, message: id ? "条款模板已更新" : "条款模板已新增" };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? toPermissionMessage(error) : "保存条款模板失败",
    };
  }
}

export async function deleteTermTemplate(input: { id: string }): Promise<ActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(input.id);
    if (!id) {
      throw new Error("缺少模板标识");
    }
    if (context.accessLevel !== "L1") {
      throw new Error("合同条款模板只有 L1 可以维护");
    }

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:dict_manage", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });
      const deleted = await client.query(
        "delete from contract_term_templates where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      if (deleted.rowCount === 0) {
        throw new Error("条款模板不存在或已被删除");
      }
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "crm.term_template_deleted",
        targetType: "contract_term_template",
        targetId: id,
      });
    });

    refresh();
    return { ok: true, message: "条款模板已删除" };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? toPermissionMessage(error) : "删除条款模板失败",
    };
  }
}
