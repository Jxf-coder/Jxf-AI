/**
 * 技能包导入 / 导出（Skill 模块切片 5）。
 *
 * 格式：单文件 `*.skill.json`（jxf.skill.package/v1），不打包 zip、不携带脚本。
 * 安全边界：
 * - checksum 对 canonical JSON（键排序、排除 checksum、UTF-8）计算 sha256；
 * - 拒绝密钥、绝对路径、脚本标记与未知顶层字段；
 * - 导入必须改名才能绕过同名冲突；内置技能导出后也需改名再导入。
 */
import { createHash } from "node:crypto";

import { auditInTx } from "@/lib/audit";
import { withUserContext, type UserContext } from "@/lib/db/user-context";
import {
  normalizeContract,
  validateContract,
  type SkillContract,
} from "@/lib/skills/contract";
import { assertSkillContract } from "@/lib/skills/guard";
import type { ValidationIssue } from "@/lib/skills/schema";
import {
  SkillInputError,
  departmentResource,
  toSkillView,
  type SkillView,
} from "@/lib/skills/shared";
import { MAX_PROMPT_INPUT } from "@/lib/skills/prompt";
import { requireContextPermission } from "@/lib/permissions/server";

export const SKILL_PACKAGE_FORMAT = "jxf.skill.package/v1";

const SKILL_CATEGORIES = [
  "creation",
  "production",
  "expert",
  "video",
  "knowledge",
  "music",
  "tool",
  "learning",
  "teaching",
  "finance",
  "admin",
] as const;

const KEY_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/;
const CHECKSUM_PATTERN = /^sha256:[0-9a-f]{64}$/;
const MAX_MANIFEST_BYTES = 32 * 1024;

const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9]{16,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bBearer\s+[A-Za-z0-9._-]{20,}\b/,
  /\b(password|passwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*["']?[^\s"']{8,}/i,
];

const ABSOLUTE_PATH_PATTERN =
  /(^|[\s"'(（])(?:[A-Za-z]:[\\/]|\/(?:etc|home|root|var|opt|Users)\/)/m;

const SCRIPT_PATTERN = /^#!\/|<\/?script\b|javascript:/im;

export interface SkillPackage {
  format: typeof SKILL_PACKAGE_FORMAT;
  key: string;
  name: string;
  icon?: string;
  version: number;
  category: string;
  summary: string;
  hint: string;
  promptBody: string;
  contract: SkillContract;
  checksum: string;
}

export interface SkillPackageVerification {
  ok: boolean;
  package: SkillPackage | null;
  issues: ValidationIssue[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** 稳定序列化：对象键按字典序、忽略 undefined、数组保持顺序 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items = value.map((item) =>
      item === undefined ? "null" : canonicalJson(item),
    );
    return `[${items.join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const parts = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
  return `{${parts.join(",")}}`;
}

/** 对不含 checksum 的包体计算 sha256 */
export function computePackageChecksum(
  body: Omit<SkillPackage, "checksum"> | Record<string, unknown>,
): string {
  const digest = createHash("sha256").update(canonicalJson(body), "utf8").digest("hex");
  return `sha256:${digest}`;
}

export interface BuildSkillPackageInput {
  key: string;
  name: string;
  icon?: string;
  version: number;
  category: string;
  summary: string;
  hint: string;
  promptBody: string;
  contract: unknown;
}

/** 由技能字段构建包体（contract 会先归一化） */
export function buildSkillPackage(input: BuildSkillPackageInput): SkillPackage {
  const body = {
    format: SKILL_PACKAGE_FORMAT as typeof SKILL_PACKAGE_FORMAT,
    key: input.key.trim().toLowerCase(),
    name: input.name.trim(),
    icon: input.icon?.slice(0, 8),
    version: input.version,
    category: input.category,
    summary: input.summary.slice(0, 500),
    hint: input.hint.slice(0, 500),
    promptBody: input.promptBody.slice(0, MAX_PROMPT_INPUT),
    contract: normalizeContract(input.contract),
  };
  return { ...body, checksum: computePackageChecksum(body) };
}

function collectStrings(value: unknown, path: string, out: { path: string; text: string }[]): void {
  if (typeof value === "string") {
    out.push({ path, text: value });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectStrings(item, `${path}[${index}]`, out));
    return;
  }
  if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      collectStrings(item, path ? `${path}.${key}` : key, out);
    }
  }
}

function scanUnsafeContent(body: Record<string, unknown>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const strings: { path: string; text: string }[] = [];
  collectStrings(body, "", strings);
  for (const item of strings) {
    if (!item.text) {
      continue;
    }
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.test(item.text)) {
        issues.push({ path: item.path || "package", message: "疑似包含密钥或凭据" });
        break;
      }
    }
    if (ABSOLUTE_PATH_PATTERN.test(item.text)) {
      issues.push({ path: item.path || "package", message: "不允许绝对路径" });
    }
    if (SCRIPT_PATTERN.test(item.text)) {
      issues.push({ path: item.path || "package", message: "不允许可执行脚本内容" });
    }
    if (issues.length >= 10) {
      break;
    }
  }
  return issues;
}

/** 校验并归一化导入包；不抛异常，返回全部问题 */
export function verifySkillPackage(raw: unknown): SkillPackageVerification {
  const issues: ValidationIssue[] = [];
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      package: null,
      issues: [{ path: "package", message: "技能包必须是 JSON 对象" }],
    };
  }

  const allowedKeys = new Set([
    "format",
    "key",
    "name",
    "icon",
    "version",
    "category",
    "summary",
    "hint",
    "promptBody",
    "contract",
    "checksum",
  ]);
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) {
      issues.push({ path: `package.${key}`, message: "未知字段" });
    }
  }

  if (raw.format !== SKILL_PACKAGE_FORMAT) {
    issues.push({ path: "package.format", message: `format 必须是 ${SKILL_PACKAGE_FORMAT}` });
  }
  if (typeof raw.key !== "string" || !KEY_PATTERN.test(raw.key.trim().toLowerCase())) {
    issues.push({ path: "package.key", message: "key 必须是小写字母/数字/连字符（2–64 位）" });
  }
  if (typeof raw.name !== "string" || raw.name.trim().length === 0 || raw.name.trim().length > 60) {
    issues.push({ path: "package.name", message: "name 必填且不超过 60 字" });
  }
  if (raw.icon !== undefined && (typeof raw.icon !== "string" || raw.icon.length > 8)) {
    issues.push({ path: "package.icon", message: "icon 必须是不超过 8 字符的字符串" });
  }
  if (
    typeof raw.version !== "number" ||
    !Number.isInteger(raw.version) ||
    raw.version < 1
  ) {
    issues.push({ path: "package.version", message: "version 必须是正整数" });
  }
  if (
    typeof raw.category !== "string" ||
    !(SKILL_CATEGORIES as readonly string[]).includes(raw.category)
  ) {
    issues.push({ path: "package.category", message: "category 不在允许范围内" });
  }
  for (const field of ["summary", "hint"] as const) {
    if (raw[field] !== undefined && (typeof raw[field] !== "string" || raw[field].length > 500)) {
      issues.push({ path: `package.${field}`, message: `${field} 必须是不超过 500 字的字符串` });
    }
  }
  if (typeof raw.promptBody !== "string" || raw.promptBody.length > MAX_PROMPT_INPUT) {
    issues.push({
      path: "package.promptBody",
      message: `promptBody 必须是字符串且不超过 ${MAX_PROMPT_INPUT} 字符`,
    });
  }

  const contract = normalizeContract(raw.contract);
  const contractIssues = validateContract(contract);
  for (const issue of contractIssues) {
    issues.push({ path: `package.contract.${issue.path}`, message: issue.message });
  }

  if (typeof raw.checksum !== "string" || !CHECKSUM_PATTERN.test(raw.checksum)) {
    issues.push({ path: "package.checksum", message: "checksum 必须是 sha256:<64 位 hex>" });
  } else {
    const { checksum, ...body } = raw;
    const actual = computePackageChecksum(body as Record<string, unknown>);
    if (actual !== checksum) {
      issues.push({ path: "package.checksum", message: "checksum 与包体不一致" });
    }
  }

  issues.push(...scanUnsafeContent(raw));
  if (issues.length > 0) {
    return { ok: false, package: null, issues };
  }

  return {
    ok: true,
    package: {
      format: SKILL_PACKAGE_FORMAT,
      key: String(raw.key).trim().toLowerCase(),
      name: String(raw.name).trim(),
      icon: typeof raw.icon === "string" ? raw.icon : undefined,
      version: Number(raw.version),
      category: String(raw.category),
      summary: typeof raw.summary === "string" ? raw.summary : "",
      hint: typeof raw.hint === "string" ? raw.hint : "",
      promptBody: String(raw.promptBody),
      contract,
      checksum: String(raw.checksum),
    },
    issues: [],
  };
}

interface SkillExportRow {
  id: string;
  key: string;
  name: string;
  icon: string;
  category: string;
  summary: string;
  hint: string;
  prompt_body: string;
  config: unknown;
  version: number;
  snapshot: unknown;
}

/** 导出任意可读技能（内置技能导出为只读副本，导入时必须改名） */
export async function exportSkillPackage(
  context: UserContext,
  key: string,
): Promise<SkillPackage> {
  const normalized = key.trim().toLowerCase();
  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:use", departmentResource(context));
    const { rows } = await client.query<SkillExportRow>(
      `select s.id, s.key, s.name, s.icon, s.category, s.summary, s.hint,
              s.prompt_body, s.config, s.version, v.snapshot
         from skills s
         left join skill_versions v
           on v.skill_id = s.id and v.version = s.version and v.status = 'published'
        where s.key = $1
          and s.status = 'active'
          and (s.tenant_id is null or s.tenant_id = $2)
        limit 1`,
      [normalized, context.tenantId],
    );
    const row = rows[0];
    if (!row) {
      throw new SkillInputError("技能不存在或已停用");
    }
    const snapshot = isPlainObject(row.snapshot) ? row.snapshot : null;
    const contract = normalizeContract(snapshot?.config ?? row.config);
    const contractIssues = validateContract(contract);
    if (contractIssues.length > 0) {
      throw new SkillInputError(
        `技能契约不合法，无法导出：${contractIssues
          .slice(0, 3)
          .map((issue) => `${issue.path} ${issue.message}`)
          .join("；")}`,
      );
    }

    const pkg = buildSkillPackage({
      key: row.key,
      name: typeof snapshot?.name === "string" ? snapshot.name : row.name,
      icon: typeof snapshot?.icon === "string" ? snapshot.icon : row.icon,
      version: row.version,
      category: typeof snapshot?.category === "string" ? snapshot.category : row.category,
      summary: typeof snapshot?.summary === "string" ? snapshot.summary : row.summary,
      hint: typeof snapshot?.hint === "string" ? snapshot.hint : row.hint,
      promptBody:
        typeof snapshot?.prompt_body === "string" ? snapshot.prompt_body : row.prompt_body,
      contract,
    });

    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "skill.package_exported",
      targetType: "skill",
      targetId: row.id,
      departmentId: context.activeDepartmentId,
      payload: { key: row.key, version: row.version, checksum: pkg.checksum },
    });

    return pkg;
  });
}

export interface ImportSkillPackageOptions {
  /** 目标 key；与包内 key 不同即视为改名 */
  key?: string;
}

export interface ImportSkillPackageResult {
  skill: SkillView;
  packageId: string;
}

/** 导入技能包：必须显式改名才能绕过同名冲突 */
export async function importSkillPackage(
  context: UserContext,
  raw: unknown,
  options: ImportSkillPackageOptions = {},
): Promise<ImportSkillPackageResult> {
  const verification = verifySkillPackage(raw);
  if (!verification.ok || !verification.package) {
    throw new SkillInputError(
      `技能包不合法：${verification.issues
        .slice(0, 5)
        .map((issue) => `${issue.path} ${issue.message}`)
        .join("；")}`,
    );
  }
  const pkg = verification.package;
  const targetKey = (options.key ?? pkg.key).trim().toLowerCase();
  if (!KEY_PATTERN.test(targetKey)) {
    throw new SkillInputError("目标 key 必须是小写字母/数字/连字符（2–64 位）");
  }
  // 导入即生成 v1 published：工具声明同样要在目录里可解析（仅 L1 校验）
  await assertSkillContract(context, pkg.contract);

  return withUserContext(context, async (client) => {
    await requireContextPermission(client, context, "skill:create", departmentResource(context));

    const existing = await client.query("select 1 from skills where key = $1", [targetKey]);
    if (existing.rows[0]) {
      throw new SkillInputError(
        targetKey === pkg.key
          ? "技能标识符已存在（内置或租户技能），请改名后导入"
          : "目标标识符已存在，请更换",
      );
    }

    const created = await client.query<Record<string, unknown>>(
      `insert into skills
         (tenant_id, key, name, icon, category, summary, hint, prompt_body, origin, status, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'tenant', 'active', $9)
       returning id, key, name, icon, category, summary, hint, status, origin, version, updated_at`,
      [
        context.tenantId,
        targetKey,
        pkg.name,
        pkg.icon ?? "🧩",
        pkg.category,
        pkg.summary,
        pkg.hint,
        pkg.promptBody,
        context.userId,
      ],
    );
    const row = created.rows[0];
    if (!row) {
      throw new SkillInputError("导入失败：技能未创建");
    }

    await client.query(
      `insert into skill_versions (tenant_id, skill_id, version, status, snapshot, note, created_by)
       values ($1, $2, 1, 'published', $3::jsonb, $4, $5)`,
      [
        context.tenantId,
        row.id,
        JSON.stringify({
          name: pkg.name,
          icon: pkg.icon ?? "🧩",
          category: pkg.category,
          summary: pkg.summary,
          hint: pkg.hint,
          prompt_body: pkg.promptBody,
          config: pkg.contract,
        }),
        `导入自 ${pkg.key} v${pkg.version}`,
        context.userId,
      ],
    );

    const manifest = {
      format: pkg.format,
      key: pkg.key,
      name: pkg.name,
      version: pkg.version,
      category: pkg.category,
    };
    const manifestJson = JSON.stringify(manifest);
    if (Buffer.byteLength(manifestJson, "utf8") > MAX_MANIFEST_BYTES) {
      throw new SkillInputError("包清单过大");
    }

    const pkgRow = await client.query<{ id: string }>(
      `insert into skill_packages
         (tenant_id, skill_id, package_key, package_version, checksum, manifest, imported_by)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7)
       returning id`,
      [
        context.tenantId,
        row.id,
        pkg.key,
        pkg.version,
        pkg.checksum,
        manifestJson,
        context.userId,
      ],
    );

    await auditInTx(client, context, {
      actorUserId: context.userId,
      action: "skill.package_imported",
      targetType: "skill",
      targetId: String(row.id),
      departmentId: context.activeDepartmentId,
      payload: {
        key: targetKey,
        packageKey: pkg.key,
        packageVersion: pkg.version,
        checksum: pkg.checksum,
      },
    });

    return { skill: toSkillView(row), packageId: pkgRow.rows[0].id };
  });
}
