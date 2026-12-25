"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import {
  LETTERHEAD_LOGO_MAX_BYTES,
  LETTERHEAD_LOGO_MIME_EXTENSION,
  LETTERHEAD_SEAL_MAX_BYTES,
  type CompanyLetterheadStatus,
} from "@/lib/crm/letterheads";
import { normalizeWebsite } from "@/lib/crm/website";
import { resolveUserContext, withUserContext, type UserContext } from "@/lib/db/user-context";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";
import { deleteObject } from "@/lib/storage/local";
import { isCompanyLogoKey, isCompanySealKey } from "@/lib/storage/layout";

export interface LetterheadLogoInput {
  key: string;
  mime: string;
  name: string;
  size: number;
}

export interface LetterheadInput {
  /** 传 id 为编辑，不传为新增 */
  id?: string;
  /** 抬头名称 / 标识 */
  name: string;
  /** 英文公司名称 */
  companyName: string;
  address: string;
  /** 公司网址：可带或不带协议头，保存时统一规范化 */
  website: string;
  status: CompanyLetterheadStatus;
  isDefault: boolean;
  /** 新上传的 LOGO；不传表示沿用当前 LOGO */
  logo?: LetterheadLogoInput | null;
  /** 显式移除当前 LOGO */
  removeLogo?: boolean;
  /** 新上传的公司公章；不传表示沿用当前公章 */
  seal?: LetterheadLogoInput | null;
  /** 显式移除当前公章 */
  removeSeal?: boolean;
}

export type LetterheadActionResult =
  | { ok: true; message: string }
  | { ok: false; message: string };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function text(value: unknown, max: number): string {
  return (typeof value === "string" ? value.trim() : "").slice(0, max);
}

function toActionMessage(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: string }).code;
    if (code === "23505") {
      return "抬头名称已存在，请换一个名称";
    }
    if (code === "42501") {
      return "无权限维护企业抬头";
    }
    return toPermissionMessage(error);
  }
  return "操作失败，请稍后重试";
}

/** 企业抬头属于租户级资料：沿用 org:manage 的权限口径（当前仅 L1 通过） */
async function requireOrgManage(client: PoolClient, context: UserContext): Promise<void> {
  await requireContextPermission(client, context, "org:manage", {
    kind: "department",
    id: context.activeDepartmentId ?? undefined,
    departmentId: context.activeDepartmentId ?? null,
  });
}

/** 校验表单字段；LOGO 只接受本人租户 company-logos 目录下的文件 */
function normalizeInput(context: UserContext, input: LetterheadInput) {
  const name = text(input.name, 60);
  if (!name) {
    throw new Error("抬头名称必填且不超过 60 字符");
  }
  const companyName = text(input.companyName, 160);
  if (!companyName) {
    throw new Error("英文公司名称必填且不超过 160 字符");
  }
  const address = text(input.address, 240);
  // 网址统一规范化：空值落 null，非法/非 http(s) 协议直接报错
  const website = normalizeWebsite(text(input.website, 240));
  const status: CompanyLetterheadStatus = input.status === "inactive" ? "inactive" : "active";
  const isDefault = Boolean(input.isDefault) && status === "active";

  let logo: LetterheadLogoInput | null = null;
  if (input.logo) {
    const mime = text(input.logo.mime, 80);
    if (!LETTERHEAD_LOGO_MIME_EXTENSION[mime]) {
      throw new Error("LOGO 仅支持 PNG / JPG / WEBP / GIF");
    }
    if (
      !Number.isFinite(input.logo.size) ||
      input.logo.size <= 0 ||
      input.logo.size > LETTERHEAD_LOGO_MAX_BYTES
    ) {
      throw new Error("LOGO 大小需在 2 MB 以内");
    }
    if (!isCompanyLogoKey(input.logo.key, context.tenantId)) {
      throw new Error("LOGO 文件标识无效，请重新上传");
    }
    logo = {
      key: input.logo.key,
      mime,
      name: text(input.logo.name, 160) || "company-logo",
      size: input.logo.size,
    };
  }

  let seal: LetterheadLogoInput | null = null;
  if (input.seal) {
    const mime = text(input.seal.mime, 80);
    if (!["image/png", "image/jpeg"].includes(mime)) {
      throw new Error("公章仅支持 PNG / JPG");
    }
    if (
      !Number.isFinite(input.seal.size) ||
      input.seal.size <= 0 ||
      input.seal.size > LETTERHEAD_SEAL_MAX_BYTES
    ) {
      throw new Error("公章大小需在 2 MB 以内");
    }
    if (!isCompanySealKey(input.seal.key, context.tenantId)) {
      throw new Error("公章文件标识无效，请重新上传");
    }
    seal = {
      key: input.seal.key,
      mime,
      name: text(input.seal.name, 160) || "company-seal",
      size: input.seal.size,
    };
  }

  return { name, companyName, address, website, status, isDefault, logo, seal };
}

/** 当前是否已有默认抬头 */
async function hasDefault(client: PoolClient, tenantId: string): Promise<boolean> {
  const { rows } = await client.query<{ id: string }>(
    "select id from company_letterheads where tenant_id = $1 and is_default limit 1",
    [tenantId],
  );
  return rows.length > 0;
}

/** 把第一条可用的启用抬头设为默认；返回顺延后的抬头名称 */
async function promoteDefaultIfMissing(
  client: PoolClient,
  tenantId: string,
  excludeId?: string,
): Promise<string | null> {
  if (await hasDefault(client, tenantId)) {
    return null;
  }
  const { rows } = await client.query<{ id: string; name: string }>(
    `select id, name
       from company_letterheads
      where tenant_id = $1 and status = 'active'
        and ($2::uuid is null or id <> $2::uuid)
      order by sort_order, created_at
      limit 1`,
    [tenantId, excludeId ?? null],
  );
  const next = rows[0];
  if (!next) {
    return null;
  }
  await client.query(
    `update company_letterheads
        set is_default = true, updated_at = now()
      where id = $1 and tenant_id = $2`,
    [next.id, tenantId],
  );
  return next.name;
}

function refresh(): void {
  revalidatePath("/admin/organization");
  revalidatePath("/crm/quotes");
  revalidatePath("/crm/contracts");
}

/** 新增 / 编辑企业抬头；编辑替换 LOGO 时，数据库生效后才删除旧文件 */
export async function saveCompanyLetterhead(
  input: LetterheadInput,
): Promise<LetterheadActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const fields = normalizeInput(context, input);
    const letterheadId = text(input.id, 64);
    const editing = Boolean(letterheadId);
    if (editing && !UUID_PATTERN.test(letterheadId)) {
      throw new Error("抬头标识格式不正确");
    }

    const outcome = await withUserContext(context, async (client) => {
      await requireOrgManage(client, context);

      const duplicated = await client.query(
        `select 1 from company_letterheads
          where tenant_id = $1 and name = $2 and ($3::uuid is null or id <> $3::uuid)`,
        [context.tenantId, fields.name, editing ? letterheadId : null],
      );
      if (duplicated.rowCount) {
        throw new Error("抬头名称已存在，请换一个名称");
      }

      if (editing) {
        const current = await client.query<{
          logo_key: string | null;
          logo_mime: string | null;
          logo_name: string | null;
          logo_size_bytes: number | string | null;
          seal_key: string | null;
          seal_mime: string | null;
          seal_name: string | null;
          seal_size_bytes: number | string | null;
          is_default: boolean;
        }>(
          `select logo_key, logo_mime, logo_name, logo_size_bytes,
                  seal_key, seal_mime, seal_name, seal_size_bytes, is_default
             from company_letterheads
            where id = $1 and tenant_id = $2`,
          [letterheadId, context.tenantId],
        );
        const row = current.rows[0];
        if (!row) {
          throw new Error("抬头不存在或无权限修改");
        }

        const previousLogoKey = row.logo_key;
        // 未上传新 LOGO 且未显式移除时沿用原值
        const keepLogo = !fields.logo && !input.removeLogo;
        const nextLogo = fields.logo
          ? fields.logo
          : keepLogo
            ? {
                key: row.logo_key,
                mime: row.logo_mime,
                name: row.logo_name,
                size: Number(row.logo_size_bytes ?? 0),
              }
            : null;
        const previousSealKey = row.seal_key;
        const keepSeal = !fields.seal && !input.removeSeal;
        const nextSeal = fields.seal
          ? fields.seal
          : keepSeal
            ? {
                key: row.seal_key,
                mime: row.seal_mime,
                name: row.seal_name,
                size: Number(row.seal_size_bytes ?? 0),
              }
            : null;

        const makeDefault = fields.isDefault;
        if (makeDefault) {
          await client.query(
            `update company_letterheads
                set is_default = false, updated_at = now()
              where tenant_id = $1 and is_default`,
            [context.tenantId],
          );
        }

        await client.query(
          `update company_letterheads
              set name = $1, company_name = $2, address = $3, website = $4,
                  logo_key = $5, logo_mime = $6, logo_name = $7, logo_size_bytes = $8,
                  seal_key = $9, seal_mime = $10, seal_name = $11, seal_size_bytes = $12,
                  status = $13, is_default = $14, updated_at = now()
            where id = $15 and tenant_id = $16`,
          [
            fields.name,
            fields.companyName,
            fields.address || null,
            fields.website,
            nextLogo?.key ?? null,
            nextLogo?.mime ?? null,
            nextLogo?.name ?? null,
            nextLogo?.size ?? 0,
            nextSeal?.key ?? null,
            nextSeal?.mime ?? null,
            nextSeal?.name ?? null,
            nextSeal?.size ?? 0,
            fields.status,
            makeDefault,
            letterheadId,
            context.tenantId,
          ],
        );

        // 停用或取消默认后，保证仍有默认抬头可用（取消默认时排除本条，顺延到其他抬头）
        const promoted = await promoteDefaultIfMissing(
          client,
          context.tenantId,
          makeDefault ? undefined : letterheadId,
        );

        await auditInTx(client, context, {
          actorUserId: context.userId,
          departmentId: context.activeDepartmentId,
          action: "organization.letterhead_updated",
          targetType: "company_letterhead",
          targetId: letterheadId,
          payload: {
            name: fields.name,
            status: fields.status,
            isDefault: makeDefault,
            logoChanged: Boolean(fields.logo) || Boolean(input.removeLogo),
            sealChanged: Boolean(fields.seal) || Boolean(input.removeSeal),
          },
        });

        // 被替换 / 被移除的旧文件在事务提交后再清理（沿用原值时不动文件）
        const staleKeys: string[] = [];
        if (previousLogoKey && previousLogoKey !== nextLogo?.key) {
          staleKeys.push(previousLogoKey);
        }
        if (previousSealKey && previousSealKey !== nextSeal?.key) {
          staleKeys.push(previousSealKey);
        }
        return {
          message: promoted ? `抬头已更新，默认抬头顺延为「${promoted}」` : "抬头已更新",
          staleKeys,
        };
      }

      // 新增：还没有任何默认抬头时，第一条启用抬头自动成为默认
      const makeDefault =
        fields.isDefault || (fields.status === "active" && !(await hasDefault(client, context.tenantId)));
      if (makeDefault) {
        await client.query(
          `update company_letterheads
              set is_default = false, updated_at = now()
            where tenant_id = $1 and is_default`,
          [context.tenantId],
        );
      }

      const inserted = await client.query<{ id: string }>(
        `insert into company_letterheads
           (tenant_id, name, company_name, address, website,
            logo_key, logo_mime, logo_name, logo_size_bytes,
            seal_key, seal_mime, seal_name, seal_size_bytes,
            status, is_default, created_by)
         values ($1, $2, $3, $4, $5,
                 $6, $7, $8, $9,
                 $10, $11, $12, $13,
                 $14, $15, $16)
         returning id`,
        [
          context.tenantId,
          fields.name,
          fields.companyName,
          fields.address || null,
          fields.website,
          fields.logo?.key ?? null,
          fields.logo?.mime ?? null,
          fields.logo?.name ?? null,
          fields.logo?.size ?? 0,
          fields.seal?.key ?? null,
          fields.seal?.mime ?? null,
          fields.seal?.name ?? null,
          fields.seal?.size ?? 0,
          fields.status,
          makeDefault,
          context.userId,
        ],
      );
      const newId = inserted.rows[0]?.id;
      if (!newId) {
        throw new Error("抬头创建失败，请稍后重试");
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "organization.letterhead_created",
        targetType: "company_letterhead",
        targetId: newId,
        payload: {
          name: fields.name,
          status: fields.status,
          isDefault: makeDefault,
          hasLogo: Boolean(fields.logo),
          hasSeal: Boolean(fields.seal),
        },
      });

      return {
        message: makeDefault ? "抬头已创建并设为默认" : "抬头已创建",
        staleKeys: [] as string[],
      };
    });

    // 数据库已生效后再清理被替换 / 被移除的旧文件
    for (const key of new Set(outcome.staleKeys)) {
      await deleteObject(key).catch(() => undefined);
    }

    refresh();
    return { ok: true, message: outcome.message };
  } catch (error) {
    return { ok: false, message: toActionMessage(error) };
  }
}

/** 设为默认：仅启用状态的抬头可设为默认 */
export async function setDefaultCompanyLetterhead(id: string): Promise<LetterheadActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    if (!UUID_PATTERN.test(id)) {
      throw new Error("抬头标识格式不正确");
    }

    let name = "";
    await withUserContext(context, async (client) => {
      await requireOrgManage(client, context);
      const target = await client.query<{ name: string; status: string }>(
        "select name, status from company_letterheads where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      const row = target.rows[0];
      if (!row) {
        throw new Error("抬头不存在或无权限操作");
      }
      if (row.status !== "active") {
        throw new Error("已停用的抬头不能设为默认，请先启用");
      }
      name = row.name;

      await client.query(
        `update company_letterheads
            set is_default = false, updated_at = now()
          where tenant_id = $1 and is_default and id <> $2`,
        [context.tenantId, id],
      );
      await client.query(
        `update company_letterheads
            set is_default = true, updated_at = now()
          where id = $1 and tenant_id = $2`,
        [id, context.tenantId],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "organization.letterhead_default_set",
        targetType: "company_letterhead",
        targetId: id,
        payload: { name },
      });
    });

    refresh();
    return { ok: true, message: `已将「${name}」设为默认抬头` };
  } catch (error) {
    return { ok: false, message: toActionMessage(error) };
  }
}

/** 启用 / 停用；停用默认抬头时自动顺延下一条可用抬头 */
export async function setCompanyLetterheadStatus(
  id: string,
  status: CompanyLetterheadStatus,
): Promise<LetterheadActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    if (!UUID_PATTERN.test(id)) {
      throw new Error("抬头标识格式不正确");
    }
    const nextStatus: CompanyLetterheadStatus = status === "inactive" ? "inactive" : "active";

    let name = "";
    let promoted: string | null = null;
    await withUserContext(context, async (client) => {
      await requireOrgManage(client, context);
      const target = await client.query<{ name: string; status: string }>(
        `select name, status from company_letterheads
          where id = $1 and tenant_id = $2`,
        [id, context.tenantId],
      );
      const row = target.rows[0];
      if (!row) {
        throw new Error("抬头不存在或无权限操作");
      }
      name = row.name;

      if (nextStatus === "inactive") {
        await client.query(
          `update company_letterheads
              set status = 'inactive', is_default = false, updated_at = now()
            where id = $1 and tenant_id = $2`,
          [id, context.tenantId],
        );
      } else {
        await client.query(
          `update company_letterheads
              set status = 'active', updated_at = now()
            where id = $1 and tenant_id = $2`,
          [id, context.tenantId],
        );
      }

      promoted = await promoteDefaultIfMissing(client, context.tenantId);

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: nextStatus === "inactive" ? "organization.letterhead_disabled" : "organization.letterhead_enabled",
        targetType: "company_letterhead",
        targetId: id,
        payload: { name, status: nextStatus },
      });
    });

    refresh();
    if (nextStatus === "inactive") {
      return {
        ok: true,
        message: promoted
          ? `已停用「${name}」，默认抬头顺延为「${promoted}」`
          : `已停用「${name}」，当前没有可用的默认抬头`,
      };
    }
    return { ok: true, message: `已启用「${name}」` };
  } catch (error) {
    return { ok: false, message: toActionMessage(error) };
  }
}

/** 删除；删除默认抬头时自动顺延下一条可用抬头，文件在数据库删除成功后再清理 */
export async function deleteCompanyLetterhead(id: string): Promise<LetterheadActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    if (!UUID_PATTERN.test(id)) {
      throw new Error("抬头标识格式不正确");
    }

    let logoKey: string | null = null;
    let name = "";
    let promoted: string | null = null;
    await withUserContext(context, async (client) => {
      await requireOrgManage(client, context);
      const target = await client.query<{ name: string; logo_key: string | null }>(
        "select name, logo_key from company_letterheads where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      const row = target.rows[0];
      if (!row) {
        throw new Error("抬头不存在或无权限删除");
      }
      name = row.name;
      logoKey = row.logo_key;

      await client.query("delete from company_letterheads where id = $1 and tenant_id = $2", [
        id,
        context.tenantId,
      ]);
      promoted = await promoteDefaultIfMissing(client, context.tenantId);

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: "organization.letterhead_deleted",
        targetType: "company_letterhead",
        targetId: id,
        payload: { name, hadLogo: Boolean(row.logo_key) },
      });
    });

    if (logoKey) {
      await deleteObject(logoKey).catch(() => undefined);
    }

    refresh();
    return {
      ok: true,
      message: promoted
        ? `已删除「${name}」，默认抬头顺延为「${promoted}」`
        : `已删除「${name}」`,
    };
  } catch (error) {
    return { ok: false, message: toActionMessage(error) };
  }
}
