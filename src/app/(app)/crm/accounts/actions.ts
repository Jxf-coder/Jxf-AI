"use server";

import ExcelJS from "exceljs";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import { invalidateShellBellCounts } from "@/lib/bell-counts";
import {
  buildMergeChanges,
  sanitizeMergeChoices,
  summarizeMerge,
  type MergeStats,
} from "@/lib/crm/account-merge";
import {
  REJECT_REASON_REQUIRED_MESSAGE,
  clampRejectReason,
  isRejectReasonFilled,
} from "@/lib/crm/approval-reason";
import { scoreIcp } from "@/lib/crm/icp";
import {
  crmDedupLock,
  dedupBlockOf,
  dedupWarningSummary,
  mergeDedupWarnings,
  normalizeDedupEmail,
  normalizeDedupPhone,
  probeDedup,
  probeDedupFuzzy,
  toDedupWarnings,
  type DedupField,
  type DedupWarning,
} from "@/lib/crm/dedup";
import {
  normalizeSocialLinks,
  socialLinksSummary,
  type SocialLink,
} from "@/lib/crm/social-links";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { rearchiveContactMail } from "@/lib/mail/archive";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";

/** 查重失败的结构化信息：前端据此定位字段并决定是否弹确认框 */
export interface DedupAwareFailure {
  code?: "dedup_block" | "dedup_warning";
  field?: DedupField;
  warnings?: DedupWarning[];
}

export type AccountActionResult =
  | { ok: true; message: string }
  | ({ ok: false; message: string } & DedupAwareFailure);
/** 表单失焦早检结果：只回硬拦截，强提醒仍由保存时的完整校验负责 */
export type DedupCheckResult =
  | { ok: true; block: { field: DedupField; message: string } | null }
  | { ok: false; message: string };
/** 新建联系人会回传 id，供邮件认领等场景直接选中新联系人 */
export type ContactActionResult =
  | { ok: true; message: string; contactId: string }
  | ({ ok: false; message: string } & DedupAwareFailure);

class DedupBlockedError extends Error {
  constructor(
    public field: DedupField,
    message: string,
  ) {
    super(message);
  }
}

class DedupWarningError extends Error {
  constructor(public warnings: DedupWarning[]) {
    super(dedupWarningSummary(warnings));
  }
}

function dedupFailure(error: unknown): DedupAwareFailure {
  if (error instanceof DedupBlockedError) {
    return { code: "dedup_block", field: error.field };
  }
  if (error instanceof DedupWarningError) {
    return { code: "dedup_warning", warnings: error.warnings };
  }
  return {};
}

/** 名称归一：去空白、标点与大小写，用于查重 */
function normalizeName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s\u3000]+/g, "")
    .replace(/[()（）【】\[\]·.,，。\-_/\\]/g, "");
}

/**
 * 档案邮箱变更时，若主联系人邮箱仍是档案旧邮箱（由档案带出），需要同步；
 * 同步前按联系人作用域再查一次，命中硬拦截则整次保存中止。
 * 编辑提交与表单早检共用，避免两处规则分叉。
 */
async function probePrimaryContactEmail(
  client: PoolClient,
  input: { accountId: string; oldEmail: string; newEmail: string },
): Promise<{
  block: { field: DedupField; message: string } | null;
  warnings: DedupWarning[];
  primary: { id: string; from: string; to: string } | null;
}> {
  const oldEmailNorm = normalizeDedupEmail(input.oldEmail);
  const newEmailNorm = normalizeDedupEmail(input.newEmail);
  if (!newEmailNorm || newEmailNorm === oldEmailNorm) {
    return { block: null, warnings: [], primary: null };
  }

  const primary = await client.query<{ id: string; email: string | null }>(
    `select id, email
       from crm_contacts
      where account_id = $1 and is_primary
      order by created_at asc, id asc
      limit 1`,
    [input.accountId],
  );
  const primaryRow = primary.rows[0];
  if (!primaryRow || normalizeDedupEmail(primaryRow.email) !== oldEmailNorm) {
    return { block: null, warnings: [], primary: null };
  }

  const contactProbe = await probeDedup(client, {
    scope: "contact",
    email: input.newEmail,
    excludeAccountId: input.accountId,
    excludeContactId: primaryRow.id,
  });
  const contactBlocked = dedupBlockOf(contactProbe);
  return {
    block: contactBlocked
      ? { field: "email" as DedupField, message: `同步到主联系人时：${contactBlocked.message}` }
      : null,
    warnings: toDedupWarnings(contactProbe),
    primary: { id: primaryRow.id, from: input.oldEmail, to: input.newEmail },
  };
}

const CONTACT_STATUS = ["untouched", "mailed", "wechat", "replied", "no_reply", "unreachable"];
const DEAL_STATUS = ["potential", "quoting", "negotiating", "won", "lost"];
const CONTACT_ROLE = ["decision", "tech", "purchase", "finance", "other"];
/** 未配置客户等级字典时的兜底编码（旧环境兼容） */
const LEGACY_GRADE_VALUES = ["A", "B", "C", "D"];

/**
 * 客户等级统一走 customer_grade 字典：接受编码或显示名，返回字典编码。
 * 校验包含停用项，避免历史档案因等级被停用而无法保存。
 */
async function resolveGradeCode(
  client: PoolClient,
  tenantId: string,
  raw: string,
): Promise<string> {
  const value = raw.trim();
  if (!value) {
    throw new Error("客户等级必填");
  }
  const rows = await client.query<{ code: string; label: string }>(
    `select code, label
       from trade_dictionaries
      where tenant_id = $1 and dict_type = 'customer_grade'
      order by sort, code`,
    [tenantId],
  );
  if (rows.rows.length === 0) {
    const legacy = value.toUpperCase();
    if (!LEGACY_GRADE_VALUES.includes(legacy)) {
      throw new Error("客户等级必须从 A / B / C / D 中选择");
    }
    return legacy;
  }
  const target = value.toLowerCase();
  const hit = rows.rows.find(
    (row) => row.code.toLowerCase() === target || row.label.trim().toLowerCase() === target,
  );
  if (!hit) {
    throw new Error(`客户等级不在自定义选项中：${value}`);
  }
  return hit.code;
}
/** 模糊相似只在名称 / 邮箱 / 国家变化时触发，电话变化不参与 */
const DEDUP_FUZZY_KEYS = new Set(["email", "name", "region"]);
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const INTERACTION_DIRECTION = ["in", "out", "internal"];
const INTERACTION_CHANNEL = ["call", "mail", "wechat", "whatsapp", "meeting", "note", "task"];
const INTERACTION_STATUS = ["followed", "pending"];

const CHANNEL_LABELS: Record<string, string> = {
  call: "电话",
  mail: "邮件",
  wechat: "微信",
  whatsapp: "WhatsApp",
  meeting: "会面",
  note: "备注",
  task: "任务",
};
const DIRECTION_LABELS: Record<string, string> = {
  in: "客户发起",
  out: "我方发起",
  internal: "内部沟通",
};

/** 日期输入（yyyy-mm-dd）→ timestamptz；空值返回 null，非法值抛错 */
function toTimestamp(value: string): string | null {
  if (!value) {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`日期格式不正确：${value}`);
  }
  return date.toISOString();
}

/** 可编辑字段白名单：列名 → 中文名（也是修改历史里显示的字段名） */
const ACCOUNT_FIELDS: Record<string, string> = {
  name: "客户名称",
  company_name: "公司名称",
  company_name_en: "客户名字",
  address_en: "英文地址",
  region: "区域",
  country: "国家 / 地区",
  address: "地址",
  email: "电子邮箱",
  phone: "电话",
  website: "公司网址",
  fax: "传真",
  postal_code: "邮政编码",
  sales_region: "销售区域",
  enterprise_type: "企业类型",
  brand: "品牌",
  sales_channel: "销售渠道",
  source: "客户来源",
  grade: "客户等级",
  customer_type: "客户类型",
  main_products: "主营产品",
  interested_products: "关注产品",
  competitors: "竞争对手",
  annual_revenue: "年营收",
  employee_count: "员工人数",
  founded_year: "成立年份",
  market_contact: "市场联系人",
  purchase_frequency: "采购频率",
  required_quality: "质量要求",
  traffic_content: "流量内容",
  analysis: "分析与备注",
  inquiry_content: "询盘内容",
  contact_status: "联系状态",
  deal_status: "成交状态",
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export async function createAccount(input: {
  name: string;
  companyName: string;
  /** 客户名字：对外单据（报价 / 合同）使用的英文名称，可由客户名称自动提取后人工修改 */
  companyNameEn?: string;
  /** 国家 / 地区：customer_region 字典编码（rg_<ISO2>），同时写 region 与 country，保持两列口径一致 */
  region: string;
  source: string;
  grade: string;
  customerType: string;
  email: string;
  website: string;
  /** 电话：客户档案与建档时生成的默认联系人同时写入；座机/区号/分机等格式原样保存 */
  phone: string;
  /** 客户分析与备注 */
  analysis: string;
  /** 询盘内容（新增必填） */
  inquiryContent: string;
  product: string;
  /** 社媒链接（JSONB 数组，服务端再归一化一次） */
  socialLinks: SocialLink[];
  /** 强提醒确认后重提：同一批只弹一次 */
  confirmWarnings?: boolean;
}): Promise<AccountActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const name = input.name.trim();
    if (!name || name.length > 120) {
      throw new Error("客户名称必填且不超过 120 字符");
    }
    const email = input.email.trim();
    if (!email) {
      throw new Error("电子邮箱必填");
    }
    if (!EMAIL_PATTERN.test(email)) {
      throw new Error("邮箱格式不正确");
    }
    const source = input.source.trim();
    if (!source) {
      throw new Error("客户来源必填");
    }
    const gradeInput = input.grade.trim();
    if (!gradeInput) {
      throw new Error("客户等级必填");
    }
    const customerType = input.customerType.trim();
    if (!customerType) {
      throw new Error("客户类型必填");
    }
    const inquiryContent = input.inquiryContent.trim();
    if (!inquiryContent) {
      throw new Error("询盘内容必填");
    }
    if (inquiryContent.length > 4000) {
      throw new Error("询盘内容不超过 4000 字符");
    }
    const analysis = input.analysis.trim();
    const country = input.region.trim();
    if (!country) {
      throw new Error("国家 / 地区必填");
    }
    const socialLinks = normalizeSocialLinks(input.socialLinks);
    const nameNorm = normalizeName(name);
    const departmentId = context.activeDepartmentId;
    if (!departmentId) {
      throw new Error("当前账号没有有效任用，无法建档");
    }

    await withUserContext(context, async (client) => {
      // 新建客户的归属人就是当前用户：L3 的 crm:write 是 SELF，必须带 ownerUserId 才能通过范围校验
      await requireContextPermission(client, context, "crm:write", {
        kind: "department",
        id: departmentId,
        departmentId,
        ownerUserId: context.userId,
      });

      const grade = await resolveGradeCode(client, context.tenantId, gradeInput);

      // 查重：邮箱（企业域）/ 电话硬拦截；名称 + 国家相同强提醒；名称单独重复只记录不再拦截
      await crmDedupLock(client, context.tenantId, [
        `email:${normalizeDedupEmail(email)}`,
        `phone:${normalizeDedupPhone(input.phone)}`,
      ]);
      const probe = await probeDedup(client, {
        scope: "account",
        email,
        phone: input.phone,
        name,
        region: country,
      });
      const blocked = dedupBlockOf(probe);
      if (blocked) {
        throw new DedupBlockedError(blocked.field, blocked.message);
      }
      // 精确提醒（短号 / 名称 + 国家相同）与模糊提醒（名称 / 邮箱高度相似）合并去重
      const fuzzy = await probeDedupFuzzy(client, { name, region: country, email });
      const warnings = mergeDedupWarnings(toDedupWarnings(probe), toDedupWarnings(fuzzy));
      if (warnings.length > 0 && !input.confirmWarnings) {
        throw new DedupWarningError(warnings);
      }

      // 私海持有上限：自建客户按次校验，超限直接拒绝（公海领用另有上限校验）
      await client.query("select app.crm_assert_holder_cap($1, 1)", [context.userId]);

      const codeResult = await client.query<{ code: string }>(
        "select app.next_trade_code($1, 'customer') as code",
        [context.tenantId],
      );
      const code = codeResult.rows[0]?.code ?? `C${Date.now()}`;

      const inserted = await client.query<{ id: string }>(
        `insert into crm_accounts (
           tenant_id, department_id, code, name, name_norm,
           company_name, company_name_en, region, country, email, website, phone,
           source, grade, customer_type, interested_products, analysis,
           inquiry_content, social_links, owner_user_id, created_by, icp_score
         ) values (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $8, $9, $10, $11,
           $12, $13, $14, $15, $16,
           $17, $18::jsonb, $19, $19, $20
         )
         returning id`,
        [
          context.tenantId,
          departmentId,
          code,
          name,
          nameNorm,
          input.companyName.trim() || null,
          text(input.companyNameEn ?? "").slice(0, 200) || null,
          country || null,
          email,
          input.website.trim() || null,
          input.phone.trim() || null,
          source,
          grade,
          customerType,
          input.product.trim() || null,
          analysis || null,
          inquiryContent,
          JSON.stringify(socialLinks),
          context.userId,
          scoreIcp({ grade, customerType, source }),
        ],
      );

      const accountId = inserted.rows[0]?.id ?? null;

      // 建档必填客户邮箱：同步生成默认主联系人，避免档案里“有邮箱但没有联系人”
      if (accountId) {
        await client.query(
          `insert into crm_contacts (
             tenant_id, department_id, account_id, name, email, phone, is_primary, created_by
           ) values ($1, $2, $3, $4, $5, $6, true, $7)`,
          [
            context.tenantId,
            departmentId,
            accountId,
            name,
            email,
            input.phone.trim() || null,
            context.userId,
          ],
        );
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: "crm.account.created",
        targetType: "crm_account",
        targetId: accountId,
        payload: {
          name,
          code,
          socialLinks: socialLinks.length,
        },
      });
    });

    revalidatePath("/crm/accounts");
    revalidatePath("/crm/archives");
    return { ok: true, message: `已建档：${name}` };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error), ...dedupFailure(error) };
  }
}

/** 编辑客户档案：只写白名单字段，按前后值生成修改历史 */
export async function updateAccount(input: {
  accountId: string;
  fields: Record<string, string>;
  /** 社媒链接：传入即以整组覆盖，不传则不改动 */
  socialLinks?: SocialLink[];
  /** 强提醒确认后重提：同一批只弹一次 */
  confirmWarnings?: boolean;
}): Promise<AccountActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId);
    if (!accountId) {
      throw new Error("缺少客户标识");
    }
    if (!context.activeDepartmentId) {
      throw new Error("当前账号没有有效任用");
    }

    const changes = Object.entries(input.fields)
      .filter(([key]) => Object.prototype.hasOwnProperty.call(ACCOUNT_FIELDS, key))
      .map(([key, value]) => ({ key, value: text(value) }));

    if (changes.length === 0 && input.socialLinks === undefined) {
      throw new Error("没有可保存的字段");
    }

    let saved = 0;
    await withUserContext(context, async (client) => {
      const before = await client.query<
        Record<string, unknown> & { department_id: string; owner_user_id: string | null }
      >(
        `select department_id, owner_user_id, name, company_name, company_name_en, address_en,
                region, country, address, email, website,
                phone, fax, postal_code, sales_region, enterprise_type, brand, sales_channel, source,
                grade, customer_type, main_products, interested_products, competitors,
                annual_revenue, employee_count, founded_year, market_contact,
                purchase_frequency, required_quality, traffic_content, analysis, inquiry_content,
                social_links, contact_status, deal_status
           from crm_accounts
          where id = $1
            and archived_at is null`,
        [accountId],
      );
      const row = before.rows[0];
      if (!row) {
        throw new Error("客户不存在或你无权修改");
      }
      // 资源范围必须按客户自身的部门与归属判定，不能用「当前用户部门」代替
      await requireContextPermission(client, context, "crm:write", {
        kind: "crm_account",
        id: accountId,
        departmentId: row.department_id,
        ownerUserId: row.owner_user_id,
      });

      for (const change of changes) {
        if (change.key === "name" && (!change.value || change.value.length > 120)) {
          throw new Error("客户名称必填且不超过 120 字符");
        }
        if (change.key === "email") {
          if (!change.value) {
            throw new Error("电子邮箱必填");
          }
          if (!EMAIL_PATTERN.test(change.value)) {
            throw new Error("邮箱格式不正确");
          }
        }
        // 国家 / 地区必填：历史档案为空时也必须在本次保存中补齐
        if (change.key === "region" && !change.value) {
          throw new Error("国家 / 地区必填");
        }
        if (change.key === "grade") {
          change.value = await resolveGradeCode(client, context.tenantId, change.value);
        }
        if (change.key === "customer_type" && !change.value) {
          throw new Error("客户类型必填");
        }
        if (change.key === "inquiry_content" && change.value.length > 4000) {
          throw new Error("询盘内容不超过 4000 字符");
        }
        if (change.key === "contact_status" && !CONTACT_STATUS.includes(change.value)) {
          throw new Error("联系状态取值非法");
        }
        if (change.key === "deal_status" && !DEAL_STATUS.includes(change.value)) {
          throw new Error("成交状态取值非法");
        }
      }

      const currentOf = (key: string): string => {
        const value = row[key];
        return value === null || value === undefined ? "" : String(value);
      };

      const diff = changes.filter((change) => currentOf(change.key) !== change.value);
      const currentLinks = normalizeSocialLinks(row.social_links);
      const nextLinks =
        input.socialLinks === undefined ? null : normalizeSocialLinks(input.socialLinks);
      const linksChanged =
        nextLinks !== null && JSON.stringify(nextLinks) !== JSON.stringify(currentLinks);

      if (diff.length === 0 && !linksChanged) {
        return;
      }

      // 查重：只在联系方式 / 名称 / 国家等关键字段真正变化时触发，改备注与跟进状态不打断
      let syncedPrimaryEmail: { id: string; from: string; to: string } | null = null;
      const dedupKeys = new Set(["email", "phone", "name", "region"]);
      if (diff.some((change) => dedupKeys.has(change.key))) {
        const nextEmail = diff.find((change) => change.key === "email")?.value ?? currentOf("email");
        const nextPhone = diff.find((change) => change.key === "phone")?.value ?? currentOf("phone");
        const nextName = diff.find((change) => change.key === "name")?.value ?? currentOf("name");
        const nextRegion = diff.find((change) => change.key === "region")?.value ?? currentOf("region");

        await crmDedupLock(client, context.tenantId, [
          `email:${normalizeDedupEmail(nextEmail)}`,
          `phone:${normalizeDedupPhone(nextPhone)}`,
        ]);
        const probe = await probeDedup(client, {
          scope: "account",
          email: nextEmail,
          phone: nextPhone,
          name: nextName,
          region: nextRegion,
          excludeAccountId: accountId,
        });
        const blocked = dedupBlockOf(probe);
        if (blocked) {
          throw new DedupBlockedError(blocked.field, blocked.message);
        }
        let warnings = toDedupWarnings(probe);

        // 模糊相似只比较名称 / 邮箱，且要求同国家 / 地区；同名同邮箱由精确规则负责
        if (diff.some((change) => DEDUP_FUZZY_KEYS.has(change.key))) {
          const fuzzy = await probeDedupFuzzy(client, {
            name: nextName,
            region: nextRegion,
            email: nextEmail,
            excludeAccountId: accountId,
          });
          warnings = mergeDedupWarnings(warnings, toDedupWarnings(fuzzy));
        }

        // 档案邮箱变更同步主联系人：仅当主联系人邮箱仍等于档案旧邮箱（由档案带出）时同步；
        // 同步后的新邮箱若命中硬拦截，整个保存中止，档案邮箱也不改，避免静默写脏
        const primarySync = await probePrimaryContactEmail(client, {
          accountId,
          oldEmail: currentOf("email"),
          newEmail: nextEmail,
        });
        if (primarySync.block) {
          throw new DedupBlockedError(primarySync.block.field, primarySync.block.message);
        }
        warnings = mergeDedupWarnings(warnings, primarySync.warnings);
        syncedPrimaryEmail = primarySync.primary;

        if (warnings.length > 0 && !input.confirmWarnings) {
          throw new DedupWarningError(warnings);
        }
      }

      const params: unknown[] = [accountId];
      const assignments: string[] = [];
      for (const change of diff) {
        params.push(change.value || null);
        assignments.push(`${change.key} = $${params.length}`);
      }
      if (diff.some((change) => change.key === "name")) {
        const nameChange = diff.find((change) => change.key === "name");
        params.push(normalizeName(nameChange?.value ?? ""));
        assignments.push(`name_norm = $${params.length}`);
      }
      // 国家口径：region 存 customer_region 字典编码，country 跟随同步，避免两列不一致
      const regionChange = diff.find((change) => change.key === "region");
      if (regionChange) {
        params.push(regionChange.value || null);
        assignments.push(`country = $${params.length}`);
      }
      if (linksChanged && nextLinks) {
        params.push(JSON.stringify(nextLinks));
        assignments.push(`social_links = $${params.length}::jsonb`);
      }

      const updated = await client.query(
        `update crm_accounts
            set ${assignments.join(", ")}, updated_at = now()
          where id = $1
            and archived_at is null`,
        params,
      );
      if (!updated.rowCount) {
        throw new Error("客户不存在或你无权修改");
      }
      saved = diff.length + (linksChanged ? 1 : 0);

      // 档案邮箱已确认可写后，再同步主联系人，保证两者在同一事务内一起生效
      if (syncedPrimaryEmail) {
        await client.query(
          "update crm_contacts set email = $2, updated_at = now() where id = $1",
          [syncedPrimaryEmail.id, syncedPrimaryEmail.to],
        );
        // 主联系人邮箱随档案变更：同样回写已归档记录并补归档历史邮件
        await rearchiveContactMail(client, context, {
          accountId,
          contactId: syncedPrimaryEmail.id,
          email: syncedPrimaryEmail.to,
        });
      }

      const auditChanges = diff.map((change) => ({
        field: change.key,
        label: ACCOUNT_FIELDS[change.key],
        from: currentOf(change.key),
        to: change.value,
      }));
      if (linksChanged) {
        auditChanges.push({
          field: "social_links",
          label: "社媒链接",
          from: socialLinksSummary(currentLinks),
          to: socialLinksSummary(nextLinks ?? []),
        } as (typeof auditChanges)[number]);
      }
      if (syncedPrimaryEmail) {
        auditChanges.push({
          field: "primary_contact_email",
          label: "主联系人邮箱（随档案同步）",
          from: syncedPrimaryEmail.from,
          to: syncedPrimaryEmail.to,
        } as (typeof auditChanges)[number]);
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: row.department_id,
        action: "crm.account.updated",
        targetType: "crm_account",
        targetId: accountId,
        payload: { changes: auditChanges },
      });
    });

    revalidatePath("/crm/accounts");
    revalidatePath(`/crm/archives/${accountId}`);
    return { ok: true, message: saved > 0 ? `已保存 ${saved} 项修改` : "没有变化" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error), ...dedupFailure(error) };
  }
}

export async function createContact(input: {
  accountId: string;
  name: string;
  jobTitle: string;
  roleType: string;
  mobile: string;
  phone: string;
  email: string;
  wechat: string;
  whatsapp: string;
  isPrimary: boolean;
  /** 强提醒确认后重提：同一批只弹一次 */
  confirmWarnings?: boolean;
}): Promise<ContactActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId);
    const name = text(input.name);
    if (!accountId) {
      throw new Error("缺少客户标识");
    }
    if (!name || name.length > 60) {
      throw new Error("联系人姓名必填且不超过 60 字符");
    }
    if (!context.activeDepartmentId) {
      throw new Error("当前账号没有有效任用");
    }
    const roleType = CONTACT_ROLE.includes(text(input.roleType)) ? text(input.roleType) : null;

    let contactId = "";
    await withUserContext(context, async (client) => {
      const account = await client.query<{ department_id: string; owner_user_id: string | null }>(
        "select department_id, owner_user_id from crm_accounts where id = $1 and archived_at is null",
        [accountId],
      );
      const accountRow = account.rows[0];
      if (!accountRow) {
        throw new Error("客户不存在或你无权修改");
      }
      await requireContextPermission(client, context, "crm:write", {
        kind: "crm_account",
        id: accountId,
        departmentId: accountRow.department_id,
        ownerUserId: accountRow.owner_user_id,
      });

      // 联系人查重：跨档案邮箱/电话硬拦截，同档案邮箱重复硬拦截；纯短号强提醒
      const contactEmail = text(input.email);
      const contactPhone = text(input.phone);
      const contactMobile = text(input.mobile);
      const contactWhatsapp = text(input.whatsapp);
      await crmDedupLock(client, context.tenantId, [
        `email:${normalizeDedupEmail(contactEmail)}`,
        `phone:${normalizeDedupPhone(contactPhone)}`,
        `phone:${normalizeDedupPhone(contactMobile)}`,
        `phone:${normalizeDedupPhone(contactWhatsapp)}`,
      ]);
      const probe = await probeDedup(client, {
        scope: "contact",
        email: contactEmail,
        phone: contactPhone,
        mobile: contactMobile,
        whatsapp: contactWhatsapp,
        excludeAccountId: accountId,
      });
      const blocked = dedupBlockOf(probe);
      if (blocked) {
        throw new DedupBlockedError(blocked.field, blocked.message);
      }
      const warnings = toDedupWarnings(probe);
      if (warnings.length > 0 && !input.confirmWarnings) {
        throw new DedupWarningError(warnings);
      }

      if (input.isPrimary) {
        await client.query("update crm_contacts set is_primary = false where account_id = $1", [accountId]);
      }

      const inserted = await client.query<{ id: string }>(
        `insert into crm_contacts (
           tenant_id, department_id, account_id, name, job_title, role_type,
           mobile, phone, email, wechat, whatsapp, is_primary, created_by
         ) values (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10, $11, $12, $13
         )
         returning id`,
        [
          context.tenantId,
          accountRow.department_id,
          accountId,
          name,
          text(input.jobTitle) || null,
          roleType,
          text(input.mobile) || null,
          text(input.phone) || null,
          text(input.email) || null,
          text(input.wechat) || null,
          text(input.whatsapp) || null,
          Boolean(input.isPrimary),
          context.userId,
        ],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: accountRow.department_id,
        action: "crm.contact.created",
        targetType: "crm_account",
        targetId: accountId,
        payload: { contactId: inserted.rows[0]?.id ?? null, name },
      });
      contactId = inserted.rows[0]?.id ?? "";
    });

    revalidatePath(`/crm/archives/${accountId}`);
    return { ok: true, message: `已添加联系人：${name}`, contactId };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error), ...dedupFailure(error) };
  }
}

export async function updateContact(input: {
  accountId: string;
  contactId: string;
  name: string;
  jobTitle: string;
  roleType: string;
  mobile: string;
  phone: string;
  email: string;
  wechat: string;
  whatsapp: string;
  isPrimary: boolean;
  /** 强提醒确认后重提：同一批只弹一次 */
  confirmWarnings?: boolean;
}): Promise<ContactActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId);
    const contactId = text(input.contactId);
    const name = text(input.name);
    if (!accountId || !contactId) {
      throw new Error("缺少联系人标识");
    }
    if (!name || name.length > 60) {
      throw new Error("联系人姓名必填且不超过 60 字符");
    }
    if (!context.activeDepartmentId) {
      throw new Error("当前账号没有有效任用");
    }
    const roleType = CONTACT_ROLE.includes(text(input.roleType)) ? text(input.roleType) : null;

    await withUserContext(context, async (client) => {
      const current = await client.query<{
        is_primary: boolean;
        department_id: string;
        owner_user_id: string | null;
        email: string | null;
      }>(
        `select c.is_primary, c.department_id, a.owner_user_id, c.email
           from crm_contacts c
           join crm_accounts a on a.id = c.account_id and a.archived_at is null
          where c.id = $1 and c.account_id = $2`,
        [contactId, accountId],
      );
      if (!current.rows[0]) {
        throw new Error("联系人不存在或你无权修改");
      }
      const currentRow = current.rows[0];
      await requireContextPermission(client, context, "crm:write", {
        kind: "crm_account",
        id: accountId,
        departmentId: currentRow.department_id,
        ownerUserId: currentRow.owner_user_id,
      });

      // 编辑联系人同样按组查重；排除本联系人与本档案自身，避免自撞
      const contactEmail = text(input.email);
      const contactPhone = text(input.phone);
      const contactMobile = text(input.mobile);
      const contactWhatsapp = text(input.whatsapp);
      await crmDedupLock(client, context.tenantId, [
        `email:${normalizeDedupEmail(contactEmail)}`,
        `phone:${normalizeDedupPhone(contactPhone)}`,
        `phone:${normalizeDedupPhone(contactMobile)}`,
        `phone:${normalizeDedupPhone(contactWhatsapp)}`,
      ]);
      const probe = await probeDedup(client, {
        scope: "contact",
        email: contactEmail,
        phone: contactPhone,
        mobile: contactMobile,
        whatsapp: contactWhatsapp,
        excludeAccountId: accountId,
        excludeContactId: contactId,
      });
      const blocked = dedupBlockOf(probe);
      if (blocked) {
        throw new DedupBlockedError(blocked.field, blocked.message);
      }
      const warnings = toDedupWarnings(probe);
      if (warnings.length > 0 && !input.confirmWarnings) {
        throw new DedupWarningError(warnings);
      }

      // 主联系人身份不会被编辑取消：勾选时降级其他联系人，未勾选时保持原状
      const nextPrimary = Boolean(input.isPrimary) || Boolean(currentRow.is_primary);

      if (nextPrimary) {
        // 主联系人唯一：设新的主联系人前先降级其他联系人
        await client.query(
          "update crm_contacts set is_primary = false where account_id = $1 and id <> $2",
          [accountId, contactId],
        );
      }

      await client.query(
        `update crm_contacts
            set name = $3, job_title = $4, role_type = $5, mobile = $6, phone = $7,
                email = $8, wechat = $9, whatsapp = $10, is_primary = $11, updated_at = now()
          where id = $1 and account_id = $2`,
        [
          contactId,
          accountId,
          name,
          text(input.jobTitle) || null,
          roleType,
          text(input.mobile) || null,
          text(input.phone) || null,
          text(input.email) || null,
          text(input.wechat) || null,
          text(input.whatsapp) || null,
          nextPrimary,
        ],
      );

      // 联系人邮箱变更：已归档记录补挂该联系人，并按新邮箱立即补归档历史邮件
      const nextContactEmail = normalizeDedupEmail(contactEmail);
      if (nextContactEmail && nextContactEmail !== normalizeDedupEmail(currentRow.email)) {
        await rearchiveContactMail(client, context, {
          accountId,
          contactId,
          email: nextContactEmail,
        });
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: current.rows[0].department_id,
        action: "crm.contact.updated",
        targetType: "crm_account",
        targetId: accountId,
        payload: { contactId, name },
      });
    });

    revalidatePath(`/crm/archives/${accountId}`);
    return { ok: true, message: `已更新联系人：${name}`, contactId };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error), ...dedupFailure(error) };
  }
}

export async function deleteContact(input: {
  accountId: string;
  contactId: string;
}): Promise<AccountActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId);
    const contactId = text(input.contactId);
    if (!accountId || !contactId) {
      throw new Error("缺少联系人标识");
    }

    await withUserContext(context, async (client) => {
      const account = await client.query<{ department_id: string; owner_user_id: string | null }>(
        "select department_id, owner_user_id from crm_accounts where id = $1 and archived_at is null",
        [accountId],
      );
      const accountRow = account.rows[0];
      if (!accountRow) {
        throw new Error("客户不存在或你无权修改");
      }
      await requireContextPermission(client, context, "crm:write", {
        kind: "crm_account",
        id: accountId,
        departmentId: accountRow.department_id,
        ownerUserId: accountRow.owner_user_id,
      });

      // 业务要求：联系人删除仅 L1 可执行，其余职级即使有写权限也不允许
      if (context.accessLevel !== "L1") {
        throw new Error("仅 L1 职级可以删除联系人");
      }

      const target = await client.query<{ is_primary: boolean; contact_count: number }>(
        `select c.is_primary,
                (select count(*)::int from crm_contacts x where x.account_id = c.account_id) as contact_count
           from crm_contacts c
          where c.id = $1 and c.account_id = $2`,
        [contactId, accountId],
      );
      const targetRow = target.rows[0];
      if (!targetRow) {
        throw new Error("联系人不存在或你无权删除");
      }
      // 唯一联系人不可删：否则档案就没有可用于写邮件/默认收件的主邮箱
      if (targetRow.contact_count <= 1) {
        throw new Error("该客户只有一个联系人，无法删除；请改用编辑修正信息");
      }
      if (targetRow.is_primary) {
        throw new Error("主联系人不能删除；请先编辑其他联系人并设为主联系人");
      }

      const deleted = await client.query(
        "delete from crm_contacts where id = $1 and account_id = $2",
        [contactId, accountId],
      );
      if (!deleted.rowCount) {
        throw new Error("联系人不存在或你无权删除");
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: accountRow.department_id,
        action: "crm.contact.deleted",
        targetType: "crm_account",
        targetId: accountId,
        payload: { contactId },
      });
    });

    revalidatePath(`/crm/archives/${accountId}`);
    return { ok: true, message: "已删除联系人" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 早检电话的最小有效位数：太短多为输入中的半截号码，不查 */
const DEDUP_CHECK_MIN_PHONE_DIGITS = 5;

function dedupCheckPhone(value: string): string {
  return value.replace(/[^0-9]/g, "").length >= DEDUP_CHECK_MIN_PHONE_DIGITS ? value : "";
}

/**
 * 表单失焦早检：客户档案的邮箱 / 电话跨档案硬拦截。
 * 只做精确探针，不跑模糊相似，也不写库；保存时的完整校验仍是权威。
 * 编辑时只查真正变化的字段，并复用主联系人邮箱联动检查。
 */
export async function checkAccountDedup(input: {
  accountId?: string;
  email?: string;
  phone?: string;
}): Promise<DedupCheckResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId);
    const rawEmail = text(input.email);
    const rawPhone = text(input.phone);

    return await withUserContext(context, async (client) => {
      const departmentId = context.activeDepartmentId;
      if (!departmentId) {
        return { ok: false, message: "当前账号没有有效任用" };
      }

      let currentEmail = "";
      let currentPhone = "";
      if (accountId) {
        const account = await client.query<{
          department_id: string;
          owner_user_id: string | null;
          email: string | null;
          phone: string | null;
        }>(
          `select department_id, owner_user_id, email, phone
             from crm_accounts
            where id = $1 and archived_at is null`,
          [accountId],
        );
        const row = account.rows[0];
        if (!row) {
          return { ok: false, message: "客户不存在或你无权修改" };
        }
        await requireContextPermission(client, context, "crm:write", {
          kind: "crm_account",
          id: accountId,
          departmentId: row.department_id,
          ownerUserId: row.owner_user_id,
        });
        currentEmail = row.email ?? "";
        currentPhone = row.phone ?? "";
      } else {
        await requireContextPermission(client, context, "crm:write", {
          kind: "department",
          id: departmentId,
          departmentId,
        });
      }

      // 只查真正变化的字段：新建没有当前值，等同全查；编辑改回原值不重复拦截
      const email =
        EMAIL_PATTERN.test(rawEmail) &&
        normalizeDedupEmail(rawEmail) !== normalizeDedupEmail(currentEmail)
          ? rawEmail
          : "";
      const phoneCandidate = dedupCheckPhone(rawPhone);
      const phone =
        phoneCandidate && normalizeDedupPhone(rawPhone) !== normalizeDedupPhone(currentPhone)
          ? phoneCandidate
          : "";
      if (!email && !phone) {
        return { ok: true, block: null };
      }

      const probe = await probeDedup(client, {
        scope: "account",
        email: email || null,
        phone: phone || null,
        excludeAccountId: accountId || null,
      });
      let block = dedupBlockOf(probe);

      // 编辑档案邮箱时主联系人可能同步成同一邮箱，与提交路径走同一分支
      if (!block && accountId && email) {
        const primarySync = await probePrimaryContactEmail(client, {
          accountId,
          oldEmail: currentEmail,
          newEmail: email,
        });
        block = primarySync.block;
      }

      return { ok: true, block };
    });
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/**
 * 表单失焦早检：联系人邮箱 / 电话硬拦截，含同一档案内联系人邮箱重复。
 * 只做精确探针，不写库；保存时的完整校验仍是权威。
 */
export async function checkContactDedup(input: {
  accountId: string;
  contactId?: string;
  email?: string;
  phone?: string;
  mobile?: string;
  whatsapp?: string;
}): Promise<DedupCheckResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId);
    if (!accountId) {
      return { ok: false, message: "缺少客户标识" };
    }

    return await withUserContext(context, async (client) => {
      const account = await client.query<{ department_id: string; owner_user_id: string | null }>(
        "select department_id, owner_user_id from crm_accounts where id = $1 and archived_at is null",
        [accountId],
      );
      const row = account.rows[0];
      if (!row) {
        return { ok: false, message: "客户不存在或你无权修改" };
      }
      await requireContextPermission(client, context, "crm:write", {
        kind: "crm_account",
        id: accountId,
        departmentId: row.department_id,
        ownerUserId: row.owner_user_id,
      });

      const rawEmail = text(input.email);
      const email = EMAIL_PATTERN.test(rawEmail) ? rawEmail : "";
      const phone = dedupCheckPhone(text(input.phone));
      const mobile = dedupCheckPhone(text(input.mobile));
      const whatsapp = dedupCheckPhone(text(input.whatsapp));
      if (!email && !phone && !mobile && !whatsapp) {
        return { ok: true, block: null };
      }

      const probe = await probeDedup(client, {
        scope: "contact",
        email: email || null,
        phone: phone || null,
        mobile: mobile || null,
        whatsapp: whatsapp || null,
        excludeAccountId: accountId,
        excludeContactId: text(input.contactId) || null,
      });
      return { ok: true, block: dedupBlockOf(probe) };
    });
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

// ---------------------------------------------------------------------------
// 公共池流转：领用 / 置公 / 定向分配 / 重点池裁决
// 规则校验在数据库函数里（部门范围、三层上限、状态机），这里只做功能权限与审计。
// ---------------------------------------------------------------------------

async function loadAccountDepartment(client: PoolClient, accountId: string): Promise<string> {
  const account = await client.query<{ department_id: string }>(
    "select department_id from crm_accounts where id = $1 and archived_at is null",
    [accountId],
  );
  const row = account.rows[0];
  if (!row) {
    throw new Error("客户不存在或你无权操作");
  }
  return row.department_id;
}

/** 合并结果：L1 直接执行成功，或 L2 / L3 已提交待审批的合并申请 */
export type MergeActionResult =
  | { ok: true; message: string; pending: boolean }
  | { ok: false; message: string };

/**
 * 合并客户（按职级分流）：
 * - L1（及管理员）：二次确认后直接执行，字段更新与关联数据迁移在同一事务内串行完成；
 * - L2 / L3：只提交合并申请，由上级审批通过后才执行，审批前不修改双方真实档案。
 */
export async function mergeAccount(input: {
  sourceId: string;
  targetId: string;
  reason: string;
  /** 字段级选择：列名 → target / source / concat，缺省视为保留主档案 */
  choices?: Record<string, string>;
}): Promise<MergeActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const sourceId = text(input.sourceId);
    const targetId = text(input.targetId);
    const reason = text(input.reason);
    if (!sourceId || !targetId) {
      throw new Error("请选择要合并的客户");
    }
    if (sourceId === targetId) {
      throw new Error("不能把客户合并到自己");
    }
    if (!reason) {
      throw new Error("合并原因必填");
    }
    const level = context.accessLevel;
    if (level !== "L1" && level !== "L2" && level !== "L3") {
      throw new Error("当前账号没有有效职级，无法合并客户");
    }
    const choices = sanitizeMergeChoices(input.choices);

    let stats: MergeStats = {};
    let pending = false;
    let pendingCode = "";

    await withUserContext(context, async (client) => {
      const source = await client.query<{
        department_id: string;
        owner_user_id: string | null;
        name: string;
      }>(
        "select department_id, owner_user_id, name from crm_accounts where id = $1 and archived_at is null",
        [sourceId],
      );
      const sourceRow = source.rows[0];
      if (!sourceRow) {
        throw new Error("被合并档案不存在或你无权操作");
      }
      // 合并能力按「被合并档案」判定：L3 为 SELF（只能合并本人客户），L2 为部门范围，L1 全部
      await requireContextPermission(client, context, "crm:merge", {
        kind: "crm_account",
        id: sourceId,
        departmentId: sourceRow.department_id,
        ownerUserId: sourceRow.owner_user_id,
      });
      const sourceDepartmentId = sourceRow.department_id;

      // L2 / L3：只登记申请，审批通过前不碰真实档案
      if (level !== "L1") {
        const created = await client.query<{
          result: { request_id: string; source_code: string; target_code: string };
        }>("select app.crm_merge_request($1, $2, $3, $4::jsonb) as result", [
          sourceId,
          targetId,
          reason,
          JSON.stringify(choices),
        ]);
        const request = created.rows[0]?.result;
        pending = true;
        pendingCode = request?.source_code ?? "";
        await auditInTx(client, context, {
          actorUserId: context.userId,
          departmentId: sourceDepartmentId,
          action: "crm.account.merge_requested",
          targetType: "crm_account",
          targetId: sourceId,
          payload: {
            requestId: request?.request_id ?? null,
            sourceCode: request?.source_code ?? null,
            targetCode: request?.target_code ?? null,
            reason,
            fieldChoices: choices,
            changes: [
              {
                field: "target_code",
                label: "合并到",
                from: "",
                to: request?.target_code ?? "",
              },
              { field: "reason", label: "合并原因", from: "", to: reason },
            ],
          },
        });
        return;
      }

      // L1：直接执行。审计挂在主档案上，合并后只有它还保留在档案列表里
      const target = await client.query<{ department_id: string; name: string }>(
        "select department_id, name from crm_accounts where id = $1 and archived_at is null",
        [targetId],
      );
      const targetDepartmentId = target.rows[0]?.department_id;
      if (!targetDepartmentId) {
        throw new Error("主档案不存在或你无权查看");
      }

      const result = await client.query<{ result: MergeStats }>(
        "select app.crm_merge_accounts($1, $2, $3, $4::jsonb, $5) as result",
        [sourceId, targetId, reason, JSON.stringify(choices), context.userId],
      );
      stats = result.rows[0]?.result ?? {};
      // 摘要优先展示客户名称，编码仅作兜底
      stats.source_name = sourceRow.name;
      if (target.rows[0]?.name) {
        stats.target_name = target.rows[0].name;
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: targetDepartmentId,
        action: "crm.account.merged",
        targetType: "crm_account",
        targetId: targetId,
        payload: {
          mergedAt: new Date().toISOString(),
          sourceId,
          sourceCode: stats.source_code ?? null,
          targetCode: stats.target_code ?? null,
          reason,
          fieldChoices: stats.field_choices ?? {},
          requestedChoices: choices,
          counts: stats,
          changes: buildMergeChanges(stats, reason),
        },
      });
    });

    revalidatePath("/crm/accounts");
    revalidatePath("/crm/archives");
    revalidatePath(`/crm/archives/${sourceId}`);
    revalidatePath(`/crm/archives/${targetId}`);
    invalidateShellBellCounts();

    if (pending) {
      return {
        ok: true,
        pending: true,
        message: `已提交合并申请${pendingCode ? `（${pendingCode}）` : ""}，待上级审批通过后生效；审批前双方档案不做任何改动`,
      };
    }
    return { ok: true, pending: false, message: summarizeMerge(stats) };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

export async function claimAccount(input: { accountId: string }): Promise<AccountActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const accountId = text(input.accountId);
    if (!accountId) {
      throw new Error("缺少客户标识");
    }
    if (context.accessLevel !== "L1") {
      throw new Error("L2 / L3 请提交领用申请，由上级审批");
    }

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:claim", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });

      const departmentId = await loadAccountDepartment(client, accountId);
      await client.query("select app.crm_pool_claim($1)", [accountId]);
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: "crm.pool.claimed",
        targetType: "crm_account",
        targetId: accountId,
      });
    });

    revalidatePath("/crm/accounts");
    return { ok: true, message: "已领用，客户进入你的私海" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** L2 / L3 提交领用申请：只登记意图，不改客户归属，等上级审批 */
export async function requestClaimAccount(input: { accountId: string }): Promise<AccountActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const accountId = text(input.accountId);
    if (!accountId) {
      throw new Error("缺少客户标识");
    }

    await withUserContext(context, async (client) => {
      // crm:claim 只授予 SELF：申请是「为本人领用」，资源按当前任用判定
      await requireContextPermission(client, context, "crm:claim", {
        kind: "membership",
        id: context.activeMembershipId ?? undefined,
        departmentId: context.activeDepartmentId,
        ownerUserId: context.userId,
      });

      const departmentId = await loadAccountDepartment(client, accountId);
      const created = await client.query<{ id: string }>(
        "select app.crm_pool_request_claim($1) as id",
        [accountId],
      );
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: "crm.pool.claim_requested",
        targetType: "crm_account",
        targetId: accountId,
        payload: { requestId: created.rows[0]?.id ?? null },
      });
    });

    revalidatePath("/crm/accounts");
    return { ok: true, message: "已提交领用申请，等待上级审批" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 审批领用申请：L1，或该申请部门的 L2（只能审批 L3 的申请） */
export async function decideClaimRequest(input: {
  requestId: string;
  approve: boolean;
  note?: string;
}): Promise<AccountActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const claimRequestId = text(input.requestId);
    const note = clampRejectReason(input.note ?? "");
    if (!claimRequestId) {
      throw new Error("缺少申请标识");
    }
    // 驳回原因必填：与审批中心四类审批的客户端校验保持一致，避免绕过界面直接调用
    if (!input.approve && !isRejectReasonFilled(note)) {
      return { ok: false, message: REJECT_REASON_REQUIRED_MESSAGE };
    }

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:assign", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });

      const target = await client.query<{
        account_id: string;
        requester_user_id: string;
        department_id: string;
      }>(
        `select account_id, requester_user_id, department_id
           from crm_claim_requests
          where id = $1`,
        [claimRequestId],
      );
      const row = target.rows[0];
      if (!row) {
        throw new Error("申请不存在或无权审批");
      }

      await client.query("select app.crm_pool_decide_claim($1, $2, $3)", [
        claimRequestId,
        Boolean(input.approve),
        note || null,
      ]);
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: row.department_id,
        action: input.approve ? "crm.pool.claim_approved" : "crm.pool.claim_rejected",
        targetType: "crm_account",
        targetId: row.account_id,
        payload: {
          requestId: claimRequestId,
          requesterUserId: row.requester_user_id,
          note,
        },
      });
    });

    revalidatePath("/crm/accounts");
    return {
      ok: true,
      message: input.approve ? "已通过领用申请，客户进入申请人私海" : "已驳回领用申请",
    };
  } catch (error) {
    const message = toPermissionMessage(error);
    if (/request is not pending/i.test(message)) {
      return { ok: false, message: "该申请已被其他审批人处理，请刷新后查看" };
    }
    if (/cannot decide your own request/i.test(message)) {
      return { ok: false, message: "不能审批自己提交的申请" };
    }
    return { ok: false, message };
  }
}

export async function releaseAccount(input: {
  accountId: string;
  reason: string;
}): Promise<AccountActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const accountId = text(input.accountId);
    const reason = text(input.reason);
    if (!accountId) {
      throw new Error("缺少客户标识");
    }
    if (!reason) {
      throw new Error("置公必须填写原因");
    }

    const outcome = await withUserContext(context, async (client) => {
      const scope = await client.query<{ department_id: string; owner_user_id: string | null }>(
        "select department_id, owner_user_id from crm_accounts where id = $1 and archived_at is null",
        [accountId],
      );
      const scopeRow = scope.rows[0];
      if (!scopeRow) {
        throw new Error("客户不存在或你无权操作");
      }
      await requireContextPermission(client, context, "crm:write", {
        kind: "crm_account",
        id: accountId,
        departmentId: scopeRow.department_id,
        ownerUserId: scopeRow.owner_user_id,
      });

      const departmentId = scopeRow.department_id;
      const profile = await client.query<{
        grade: string | null;
        customer_type: string | null;
        source: string | null;
        annual_revenue: string | null;
        employee_count: string | null;
      }>(
        `select grade, customer_type, source, annual_revenue, employee_count
           from crm_accounts
          where id = $1 and tenant_id = $2`,
        [accountId, context.tenantId],
      );
      await client.query("select app.crm_pool_release($1, $2)", [accountId, reason]);

      // 置公后立刻按 ICP 规则评估：达到部门阈值就转重点池候选，否则留在普通公海
      const row = profile.rows[0];
      const icpScore = scoreIcp({
        grade: row?.grade,
        customerType: row?.customer_type,
        source: row?.source,
        annualRevenue: row?.annual_revenue,
        employeeCount: row?.employee_count,
      });
      const admitted = await client.query<{ status: string }>(
        "select app.crm_pool_admit_key($1, $2) as status",
        [accountId, icpScore],
      );
      const nextStatus = admitted.rows[0]?.status ?? "public";

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: "crm.pool.released",
        targetType: "crm_account",
        targetId: accountId,
        payload: { reason, icpScore, poolStatus: nextStatus },
      });

      return { nextStatus, icpScore };
    });

    revalidatePath("/crm/accounts");
    revalidatePath(`/crm/archives/${accountId}`);
    const promoted = outcome?.nextStatus === "key_pending";
    return {
      ok: true,
      message: promoted
        ? `已置入公共池，ICP ${outcome?.icpScore ?? 0} 分，已进入重点池候选待主管确认`
        : `已置入公共池（ICP ${outcome?.icpScore ?? 0} 分）`,
    };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

export async function assignAccount(input: {
  accountId: string;
  toUserId: string;
  reason: string;
}): Promise<AccountActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const accountId = text(input.accountId);
    const toUserId = text(input.toUserId);
    const reason = text(input.reason);
    if (!accountId || !toUserId) {
      throw new Error("请选择要分配的成员");
    }
    if (context.accessLevel !== "L1" && context.accessLevel !== "L2") {
      throw new Error("只有 L1 / L2 可以分配客户");
    }

    let capExceeded = false;
    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:assign", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });

      const departmentId = await loadAccountDepartment(client, accountId);

      // 接收方私海上限：按次校验，超限直接拒绝；已是本人持有则不算新增
      const currentOwner = await client.query<{ owner_user_id: string | null }>(
        "select owner_user_id from crm_accounts where id = $1 and tenant_id = $2",
        [accountId, context.tenantId],
      );
      if (currentOwner.rows[0]?.owner_user_id !== toUserId) {
        await client.query("select app.crm_assert_holder_cap($1, 1)", [toUserId]);
      }

      const result = await client.query<{ exceeded: boolean }>(
        "select app.crm_pool_assign($1, $2, $3) as exceeded",
        [accountId, toUserId, reason],
      );
      capExceeded = Boolean(result.rows[0]?.exceeded);

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: "crm.pool.assigned",
        targetType: "crm_account",
        targetId: accountId,
        payload: { toUserId, reason, capExceeded },
      });
    });

    revalidatePath("/crm/accounts");
    revalidatePath(`/crm/archives/${accountId}`);
    return {
      ok: true,
      message: capExceeded ? "已分配，但对方私海已超上限" : "已分配",
    };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

export async function confirmKeyAccount(input: {
  accountId: string;
  confirm: boolean;
  reason: string;
}): Promise<AccountActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const accountId = text(input.accountId);
    const reason = text(input.reason);
    if (!accountId) {
      throw new Error("缺少客户标识");
    }
    if (!reason) {
      throw new Error("重点池裁决必须填写原因");
    }

    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:assign", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });

      const departmentId = await loadAccountDepartment(client, accountId);
      await client.query("select app.crm_pool_confirm_key($1, $2, $3)", [
        accountId,
        Boolean(input.confirm),
        reason || null,
      ]);
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: input.confirm ? "crm.pool.key_confirmed" : "crm.pool.key_downgraded",
        targetType: "crm_account",
        targetId: accountId,
        payload: { reason },
      });
    });

    revalidatePath("/crm/accounts");
    return { ok: true, message: input.confirm ? "已确认进入重点池" : "已降级回普通公海" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

// ---------------------------------------------------------------------------
// 联系记录（交互时间线）
// ---------------------------------------------------------------------------

export async function createInteraction(input: {
  accountId: string;
  contactId: string;
  purpose: string;
  direction: string;
  channel: string;
  occurredAt: string;
  nextFollowAt: string;
  subject: string;
  content: string;
  status: string;
  isOpportunity: boolean;
  interestedProducts: string;
  category: string;
}): Promise<AccountActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId);
    if (!accountId) {
      throw new Error("缺少客户标识");
    }
    if (!INTERACTION_DIRECTION.includes(input.direction)) {
      throw new Error("沟通方向取值非法");
    }
    if (!INTERACTION_CHANNEL.includes(input.channel)) {
      throw new Error("沟通方式取值非法");
    }
    if (!INTERACTION_STATUS.includes(input.status)) {
      throw new Error("记录状态取值非法");
    }
    const occurredAt = toTimestamp(input.occurredAt) ?? new Date().toISOString();
    const nextFollowAt = toTimestamp(input.nextFollowAt);
    if (input.status === "pending" && !nextFollowAt) {
      throw new Error("待跟进记录必须填写下次跟进日期");
    }
    const subject = text(input.subject);
    if (!subject || subject.length > 120) {
      throw new Error("主题必填且不超过 120 字符");
    }
    const contactId = text(input.contactId) || null;

    await withUserContext(context, async (client) => {
      const account = await client.query<{ department_id: string; owner_user_id: string | null }>(
        "select department_id, owner_user_id from crm_accounts where id = $1 and archived_at is null",
        [accountId],
      );
      const accountRow = account.rows[0];
      if (!accountRow) {
        throw new Error("客户不存在或你无权操作");
      }
      await requireContextPermission(client, context, "crm:write", {
        kind: "crm_account",
        id: accountId,
        departmentId: accountRow.department_id,
        ownerUserId: accountRow.owner_user_id,
      });

      if (contactId) {
        const contact = await client.query<{ id: string }>(
          "select id from crm_contacts where id = $1 and account_id = $2",
          [contactId, accountId],
        );
        if (!contact.rowCount) {
          throw new Error("联系人不存在或不属于该客户");
        }
      }

      const inserted = await client.query<{ id: string }>(
        `insert into crm_interactions (
           tenant_id, department_id, account_id, contact_id, owner_user_id,
           purpose, direction, channel, occurred_at, next_follow_at,
           subject, content, status, is_opportunity, interested_products,
           category, created_by
         ) values (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9, $10,
           $11, $12, $13, $14, $15,
           $16, $5
         )
         returning id`,
        [
          context.tenantId,
          accountRow.department_id,
          accountId,
          contactId,
          context.userId,
          text(input.purpose) || null,
          input.direction,
          input.channel,
          occurredAt,
          nextFollowAt,
          subject,
          text(input.content) || null,
          input.status,
          Boolean(input.isOpportunity),
          text(input.interestedProducts) || null,
          text(input.category) || null,
        ],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: accountRow.department_id,
        action: "crm.interaction.created",
        targetType: "crm_account",
        targetId: accountId,
        payload: {
          interactionId: inserted.rows[0]?.id ?? null,
          changes: [
            { field: "subject", label: "主题", from: "", to: subject },
            {
              field: "channel",
              label: "沟通方式",
              from: "",
              to: CHANNEL_LABELS[input.channel] ?? input.channel,
            },
            {
              field: "direction",
              label: "方向",
              from: "",
              to: DIRECTION_LABELS[input.direction] ?? input.direction,
            },
            {
              field: "status",
              label: "记录状态",
              from: "",
              to: input.status === "pending" ? "待跟进" : "已跟进",
            },
            { field: "occurred_at", label: "跟进日期", from: "", to: occurredAt.slice(0, 10) },
            { field: "next_follow_at", label: "下次跟进", from: "", to: nextFollowAt?.slice(0, 10) ?? "" },
          ],
        },
      });
    });

    revalidatePath(`/crm/archives/${accountId}`);
    return { ok: true, message: "已记录联系情况" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

export async function deleteInteraction(input: {
  accountId: string;
  interactionId: string;
}): Promise<AccountActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId);
    const interactionId = text(input.interactionId);
    if (!accountId || !interactionId) {
      throw new Error("缺少记录标识");
    }

    await withUserContext(context, async (client) => {
      const before = await client.query<{
        subject: string;
        channel: string;
        status: string;
        next_follow_at: Date | null;
        department_id: string;
        owner_user_id: string | null;
      }>(
        `select subject, channel, status, next_follow_at, department_id, owner_user_id
           from crm_interactions
          where id = $1 and account_id = $2`,
        [interactionId, accountId],
      );
      const record = before.rows[0];
      if (!record) {
        throw new Error("记录不存在或你无权删除");
      }
      // 业务要求：联系记录删除仅 L1 可执行，其余职级即使有写权限也不允许
      if (context.accessLevel !== "L1") {
        throw new Error("仅 L1 职级可以删除联系记录");
      }
      await requireContextPermission(client, context, "crm:write", {
        kind: "crm_account",
        id: accountId,
        departmentId: record.department_id,
        ownerUserId: record.owner_user_id,
      });

      const deleted = await client.query(
        "delete from crm_interactions where id = $1 and account_id = $2",
        [interactionId, accountId],
      );
      if (!deleted.rowCount) {
        throw new Error("记录不存在或你无权删除");
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: record.department_id,
        action: "crm.interaction.deleted",
        targetType: "crm_account",
        targetId: accountId,
        payload: {
          interactionId,
          changes: [
            { field: "subject", label: "主题", from: record.subject, to: "" },
            {
              field: "channel",
              label: "沟通方式",
              from: CHANNEL_LABELS[record.channel] ?? record.channel,
              to: "",
            },
            {
              field: "status",
              label: "记录状态",
              from: record.status === "pending" ? "待跟进" : "已跟进",
              to: "",
            },
            {
              field: "next_follow_at",
              label: "下次跟进",
              from: record.next_follow_at ? record.next_follow_at.toISOString().slice(0, 10) : "",
              to: "",
            },
          ],
        },
      });
    });

    revalidatePath(`/crm/archives/${accountId}`);
    return { ok: true, message: "已删除联系记录" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 编辑联系记录：全员可见（写权限校验），每次保存都写入修改历史 */
export async function updateInteraction(input: {
  accountId: string;
  interactionId: string;
  contactId: string;
  purpose: string;
  direction: string;
  channel: string;
  occurredAt: string;
  nextFollowAt: string;
  subject: string;
  content: string;
  status: string;
  isOpportunity: boolean;
  interestedProducts: string;
  category: string;
}): Promise<AccountActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId);
    const interactionId = text(input.interactionId);
    if (!accountId || !interactionId) {
      throw new Error("缺少记录标识");
    }
    if (!INTERACTION_DIRECTION.includes(input.direction)) {
      throw new Error("沟通方向取值非法");
    }
    if (!INTERACTION_CHANNEL.includes(input.channel)) {
      throw new Error("沟通方式取值非法");
    }
    if (!INTERACTION_STATUS.includes(input.status)) {
      throw new Error("记录状态取值非法");
    }
    const occurredAt = toTimestamp(input.occurredAt) ?? new Date().toISOString();
    const nextFollowAt = toTimestamp(input.nextFollowAt);
    if (input.status === "pending" && !nextFollowAt) {
      throw new Error("待跟进记录必须填写下次跟进日期");
    }
    const subject = text(input.subject);
    if (!subject || subject.length > 120) {
      throw new Error("主题必填且不超过 120 字符");
    }
    const contactId = text(input.contactId) || null;

    await withUserContext(context, async (client) => {
      const before = await client.query<{
        contact_id: string | null;
        purpose: string | null;
        direction: string;
        channel: string;
        occurred_at: Date;
        next_follow_at: Date | null;
        subject: string;
        content: string | null;
        status: string;
        is_opportunity: boolean;
        interested_products: string | null;
        category: string | null;
        department_id: string;
        owner_user_id: string | null;
        mail_message_id: string | null;
      }>(
        `select contact_id, purpose, direction, channel, occurred_at, next_follow_at,
                subject, content, status, is_opportunity, interested_products, category,
                department_id, owner_user_id, mail_message_id
           from crm_interactions
          where id = $1 and account_id = $2`,
        [interactionId, accountId],
      );
      const record = before.rows[0];
      if (!record) {
        throw new Error("记录不存在或你无权修改");
      }
      await requireContextPermission(client, context, "crm:write", {
        kind: "crm_account",
        id: accountId,
        departmentId: record.department_id,
        ownerUserId: record.owner_user_id,
      });

      if (contactId) {
        const contact = await client.query<{ id: string }>(
          "select id from crm_contacts where id = $1 and account_id = $2",
          [contactId, accountId],
        );
        if (!contact.rowCount) {
          throw new Error("联系人不存在或不属于该客户");
        }
      }

      const updated = await client.query(
        `update crm_interactions
            set contact_id = $1, purpose = $2, direction = $3, channel = $4,
                occurred_at = $5, next_follow_at = $6, subject = $7, content = $8,
                status = $9, is_opportunity = $10, interested_products = $11, category = $12,
                updated_at = now()
          where id = $13 and account_id = $14`,
        [
          contactId,
          text(input.purpose) || null,
          input.direction,
          input.channel,
          occurredAt,
          nextFollowAt,
          subject,
          text(input.content) || null,
          input.status,
          Boolean(input.isOpportunity),
          text(input.interestedProducts) || null,
          text(input.category) || null,
          interactionId,
          accountId,
        ],
      );
      if (!updated.rowCount) {
        throw new Error("记录不存在或你无权修改");
      }

      const dateOnly = (value: Date | null) => (value ? value.toISOString().slice(0, 10) : "");
      const diff: { field: string; label: string; from: string; to: string }[] = [];
      const push = (field: string, label: string, from: string, to: string) => {
        if ((from ?? "") !== (to ?? "")) {
          diff.push({ field, label, from: from ?? "", to: to ?? "" });
        }
      };
      push("subject", "主题", record.subject ?? "", subject);
      push("content", "联系情况", record.content ?? "", text(input.content));
      push("purpose", "目的", record.purpose ?? "", text(input.purpose));
      push("channel", "沟通方式", CHANNEL_LABELS[record.channel] ?? record.channel, CHANNEL_LABELS[input.channel] ?? input.channel);
      push("direction", "方向", DIRECTION_LABELS[record.direction] ?? record.direction, DIRECTION_LABELS[input.direction] ?? input.direction);
      push("status", "记录状态", record.status === "pending" ? "待跟进" : "已跟进", input.status === "pending" ? "待跟进" : "已跟进");
      push("occurred_at", "跟进日期", dateOnly(record.occurred_at), occurredAt.slice(0, 10));
      push("next_follow_at", "下次跟进", dateOnly(record.next_follow_at), nextFollowAt ? nextFollowAt.slice(0, 10) : "");
      push("interested_products", "关注产品", record.interested_products ?? "", text(input.interestedProducts));
      push("category", "记录分类", record.category ?? "", text(input.category));
      push("is_opportunity", "商机", record.is_opportunity ? "是" : "否", input.isOpportunity ? "是" : "否");
      push(
        "contact_id",
        "联系人",
        record.contact_id ?? "",
        contactId ?? "",
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: record.department_id,
        action: "crm.interaction.updated",
        targetType: "crm_account",
        targetId: accountId,
        payload: { interactionId, changes: diff },
      });
    });

    revalidatePath(`/crm/archives/${accountId}`);
    return { ok: true, message: "联系记录已保存" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

// ---------------------------------------------------------------------------
// 批量导入：先 dry-run 出逐行回执，再确认写入；两类操作走同一套校验
// ---------------------------------------------------------------------------

export interface ImportRowResult {
  line: number;
  name: string;
  /** conflict = 命中已有档案，导入时跳过（不阻断其余行） */
  status: "ok" | "error" | "conflict";
  errors: string[];
  /** 重复命中：字段与负责人掩码（不回显联系方式） */
  conflict?: { field: "email"; ownerMasked: string } | null;
  /** 强提醒（不阻断导入） */
  warnings: string[];
}

export interface ImportPreview {
  rows: ImportRowResult[];
  summary: { total: number; ok: number; error: number; conflict: number };
}

export type ImportPreviewResult =
  | { ok: true; preview: ImportPreview }
  | { ok: false; message: string };

export type ImportCommitResult =
  | { ok: true; message: string; preview: ImportPreview; imported: number; skipped: number }
  | { ok: false; message: string };

const IMPORT_COLUMNS: { key: string; label: string; aliases?: string[] }[] = [
  { key: "name", label: "客户名称" },
  { key: "companyName", label: "公司名称" },
  { key: "country", label: "国家" },
  { key: "region", label: "区域" },
  { key: "source", label: "客户来源" },
  { key: "grade", label: "客户等级" },
  { key: "customerType", label: "客户类型" },
  { key: "email", label: "邮箱", aliases: ["电子邮箱"] },
  { key: "website", label: "网址" },
  { key: "note", label: "备注" },
];

const IMPORT_MAX_ROWS = 500;
const IMPORT_FILE_MAX_BYTES = 5 * 1024 * 1024;
/** CSV 内容远长于普通文本字段，不能复用 text() 的 200 字截断 */
const IMPORT_CSV_MAX_CHARS = 1_000_000;

function importCsvText(value: unknown): string {
  return (typeof value === "string" ? value.trim() : "").slice(0, IMPORT_CSV_MAX_CHARS);
}

export type AccountImportFileResult =
  | { ok: true; csv: string; fileName: string }
  | { ok: false; message: string };

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * 把首次工作表转成 CSV 文本，复用既有预览/确认链路。
 * 只接受 .xlsx；.csv 仍由前端直接读取，避免多一次上传。
 */
export async function extractAccountImportFile(
  formData: FormData,
): Promise<AccountImportFileResult> {
  try {
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return { ok: false, message: "请选择要导入的 XLSX 文件" };
    }
    if (!file.name.toLowerCase().endsWith(".xlsx")) {
      return { ok: false, message: "仅支持 .xlsx 文件；CSV 可直接选择或粘贴" };
    }
    if (file.size === 0) {
      return { ok: false, message: "文件为空，请检查后重试" };
    }
    if (file.size > IMPORT_FILE_MAX_BYTES) {
      return { ok: false, message: "XLSX 文件不能超过 5 MB" };
    }

    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:import", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });
    });

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await file.arrayBuffer());
    const sheet = workbook.worksheets[0];
    if (!sheet || sheet.rowCount === 0) {
      return { ok: false, message: "XLSX 中没有可读取的工作表数据" };
    }

    const columnCount = Math.min(Math.max(sheet.columnCount, IMPORT_COLUMNS.length), 40);
    const lines: string[] = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const cells: string[] = [];
      for (let index = 1; index <= columnCount; index += 1) {
        cells.push(csvCell(row.getCell(index).text?.trim() ?? ""));
      }
      lines.push(cells.join(","));
    });
    const csv = lines.join("\r\n");
    if (!csv.trim()) {
      return { ok: false, message: "XLSX 内容为空" };
    }
    return { ok: true, csv, fileName: file.name };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 最小 CSV 解析：支持双引号包裹与 "" 转义，跳过纯空行 */
function parseCsv(raw: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;

  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    if (quoted) {
      if (char === '"') {
        if (raw[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(cell.trim());
      cell = "";
    } else if (char === "\n") {
      row.push(cell.trim());
      if (row.some((item) => item !== "")) {
        rows.push(row);
      }
      row = [];
      cell = "";
    } else if (char !== "\r") {
      cell += char;
    }
  }
  row.push(cell.trim());
  if (row.some((item) => item !== "")) {
    rows.push(row);
  }
  return rows;
}

interface ImportAnalysis {
  rows: ImportRowResult[];
  valid: { line: number; values: Record<string, string>; extra: Record<string, string> }[];
}

/** 逐行校验：必填、长度、邮箱格式、文件内重复、租户内同名、字典取值 */
async function analyzeImport(
  client: PoolClient,
  csv: string,
  tenantId: string,
): Promise<ImportAnalysis> {
  const grid = parseCsv(csv);
  if (grid.length === 0) {
    throw new Error("CSV 内容为空");
  }

  const dictResult = await client.query<{ dict_type: string; code: string; label: string }>(
    `select dict_type, code, label
       from trade_dictionaries
      where tenant_id = $1 and enabled
      order by dict_type, sort, code`,
    [tenantId],
  );
  const dictByType = new Map<string, { code: string; label: string }[]>();
  for (const row of dictResult.rows) {
    const bucket = dictByType.get(row.dict_type) ?? [];
    bucket.push({ code: row.code, label: row.label });
    dictByType.set(row.dict_type, bucket);
  }

  /** 字典有配置时按字典校验并回写标准编码；未配置的类型不额外限制 */
  const matchDict = (
    dictType: string,
    value: string,
  ): { ok: boolean; canonical: string } => {
    const items = dictByType.get(dictType);
    if (!items || items.length === 0) {
      return { ok: true, canonical: value };
    }
    const target = value.trim().toLowerCase();
    const hit = items.find(
      (item) =>
        item.code.toLowerCase() === target || item.label.trim().toLowerCase() === target,
    );
    return hit ? { ok: true, canonical: hit.code } : { ok: false, canonical: value };
  };

  const labels = IMPORT_COLUMNS.flatMap((column) => [column.label, ...(column.aliases ?? [])]);
  const hasHeader = grid[0].some((cell) => labels.includes(cell) || cell === "名称");
  const header = hasHeader ? grid[0] : null;
  const body = hasHeader ? grid.slice(1) : grid;

  if (body.length === 0) {
    throw new Error("CSV 只有表头，没有数据行");
  }
  if (body.length > IMPORT_MAX_ROWS) {
    throw new Error(`单次最多导入 ${IMPORT_MAX_ROWS} 行，请拆分文件`);
  }

  const columnIndex = (key: string, label: string): number => {
    if (!header) {
      return IMPORT_COLUMNS.findIndex((column) => column.key === key);
    }
    const exact = header.findIndex((cell) => cell === label);
    if (exact >= 0) {
      return exact;
    }
    // 兼容表单字段名等别名（如「电子邮箱」）
    const aliases = IMPORT_COLUMNS.find((column) => column.key === key)?.aliases ?? [];
    const aliasIndex = header.findIndex((cell) => aliases.includes(cell));
    if (aliasIndex >= 0) {
      return aliasIndex;
    }
    return header.findIndex((cell) => cell === "名称" && key === "name");
  };

  const indexes = Object.fromEntries(
    IMPORT_COLUMNS.map((column) => [column.key, columnIndex(column.key, column.label)]),
  ) as Record<string, number>;

  const rows: ImportRowResult[] = [];
  const valid: { line: number; values: Record<string, string>; extra: Record<string, string> }[] = [];
  const seen = new Map<string, number>();
  // 租户内同名检查延后到循环外一次性批量执行，避免每行一次往返
  const pendingNameChecks: { row: ImportRowResult; nameNorm: string }[] = [];

  for (let offset = 0; offset < body.length; offset += 1) {
    const cells = body[offset];
    const line = offset + (hasHeader ? 2 : 1);
    const values: Record<string, string> = {};
    for (const column of IMPORT_COLUMNS) {
      const index = indexes[column.key];
      values[column.key] = index >= 0 ? (cells[index] ?? "").trim() : "";
    }

    const errors: string[] = [];
    const name = values.name;
    const nameNorm = name ? normalizeName(name) : "";

    if (!name) {
      errors.push("客户名称不能为空");
    } else if (name.length > 120) {
      errors.push("客户名称超过 120 字符");
    }
    if (!values.email) {
      errors.push("邮箱不能为空");
    } else if (!EMAIL_PATTERN.test(values.email)) {
      errors.push("邮箱格式不正确");
    }
    if (!values.grade) {
      errors.push("客户等级不能为空");
    } else {
      const matched = matchDict("customer_grade", values.grade);
      if (!matched.ok) {
        errors.push(`客户等级不在字典中：${values.grade}`);
      } else {
        values.grade = matched.canonical;
      }
    }
    if (!values.customerType) {
      errors.push("客户类型不能为空");
    } else {
      const matched = matchDict("customer_type", values.customerType);
      if (!matched.ok) {
        errors.push(`客户类型不在字典中：${values.customerType}`);
      } else {
        values.customerType = matched.canonical;
      }
    }
    for (const [key, dictType, label] of [
      ["source", "customer_source", "客户来源"],
      ["region", "customer_region", "区域"],
    ] as const) {
      if (!values[key]) {
        continue;
      }
      const matched = matchDict(dictType, values[key]);
      if (!matched.ok) {
        errors.push(`${label}不在字典中：${values[key]}`);
      } else {
        values[key] = matched.canonical;
      }
    }

    // 未映射的列原样存进 extra.import，避免导入时丢字段
    const extra: Record<string, string> = {};
    if (header) {
      header.forEach((cell, index) => {
        if (!cell) {
          return;
        }
        const mapped =
          cell === "名称" || IMPORT_COLUMNS.some((column) => column.label === cell);
        if (mapped) {
          return;
        }
        const value = (cells[index] ?? "").trim();
        if (value) {
          extra[cell] = value;
        }
      });
    }
    const result: ImportRowResult = {
      line,
      name,
      status: errors.length ? "error" : "ok",
      errors,
      conflict: null,
      warnings: [],
    };
    rows.push(result);
    if (errors.length === 0) {
      valid.push({ line, values, extra });
    }
    if (nameNorm) {
      const duplicateLine = seen.get(nameNorm);
      if (duplicateLine) {
        errors.push(`与本文件第 ${duplicateLine} 行重复`);
        result.status = "error";
      } else {
        seen.set(nameNorm, line);
        pendingNameChecks.push({ row: result, nameNorm });
      }
    }
  }

  if (pendingNameChecks.length > 0) {
    const existing = await client.query<{ name_norm: string }>(
      `select n.name_norm
         from unnest($1::text[]) as n(name_norm)
        where app.crm_account_name_exists(n.name_norm)`,
      [pendingNameChecks.map((item) => item.nameNorm)],
    );
    const taken = new Set(existing.rows.map((row) => row.name_norm));
    // 名称单独重复只做提醒（不阻断导入），硬拦截只针对邮箱/电话
    for (const item of pendingNameChecks) {
      if (!taken.has(item.nameNorm)) continue;
      item.row.warnings.push("租户内已存在同名客户，请确认是否重复建档");
    }
  }

  // 查重：邮箱命中存量档案 → 标记为「重复（导入时跳过）」，不阻断其余行
  if (valid.length > 0) {
    const emailNorms = Array.from(
      new Set(valid.map((row) => normalizeDedupEmail(row.values.email)).filter(Boolean)),
    );

    if (emailNorms.length > 0) {
      const freeDomains = new Set(
        (
          await client.query<{ domain: string }>(
            "select domain from trade_dedup_domains where tenant_id = $1 and enabled",
            [tenantId],
          )
        ).rows.map((row) => row.domain),
      );
      const hits = await client.query<{ email_norm: string; owner_mask: string }>(
        "select email_norm, owner_mask from app.crm_dedup_email_owners($1::text[])",
        [emailNorms],
      );

      const ownerByEmail = new Map<string, string>();
      for (const hit of hits.rows) {
        if (!ownerByEmail.has(hit.email_norm)) {
          ownerByEmail.set(hit.email_norm, hit.owner_mask);
        }
      }

      const rowByLine = new Map(rows.map((row) => [row.line, row]));
      const kept: typeof valid = [];
      for (const entry of valid) {
        const emailNorm = normalizeDedupEmail(entry.values.email);
        const domain = emailNorm.includes("@") ? emailNorm.split("@")[1] : "";
        const ownerMasked =
          domain && !freeDomains.has(domain) ? ownerByEmail.get(emailNorm) : undefined;
        if (!ownerMasked) {
          kept.push(entry);
          continue;
        }
        const target = rowByLine.get(entry.line);
        if (target) {
          target.status = "conflict";
          target.conflict = { field: "email", ownerMasked };
        }
      }
      valid.length = 0;
      valid.push(...kept);
    }
  }

  return { rows, valid };
}

function summarize(rows: ImportRowResult[]): ImportPreview {
  const ok = rows.filter((row) => row.status === "ok").length;
  const conflict = rows.filter((row) => row.status === "conflict").length;
  return {
    rows,
    summary: { total: rows.length, ok, error: rows.length - ok - conflict, conflict },
  };
}

export async function previewAccountImport(input: { csv: string }): Promise<ImportPreviewResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const preview = await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:import", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });
      const analysis = await analyzeImport(client, importCsvText(input.csv), context.tenantId);
      return summarize(analysis.rows);
    });

    return { ok: true, preview };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

export async function commitAccountImport(input: { csv: string }): Promise<ImportCommitResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const outcome = await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "crm:import", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });
      await requireContextPermission(client, context, "crm:write", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId,
      });

      const departmentId = context.activeDepartmentId;
      if (!departmentId) {
        throw new Error("当前账号没有有效任用，无法导入");
      }

      // 先粗跑一次拿到锁键，再在锁内重算：避免预览到提交之间被并发写入重复档案
      const firstPass = await analyzeImport(client, importCsvText(input.csv), context.tenantId);
      await crmDedupLock(
        client,
        context.tenantId,
        firstPass.valid.map((row) => `email:${normalizeDedupEmail(row.values.email)}`),
      );

      const analysis = await analyzeImport(client, importCsvText(input.csv), context.tenantId);
      const skipped = analysis.rows.filter((row) => row.status === "conflict").length;
      if (analysis.valid.length === 0) {
        if (skipped === 0) {
          throw new Error("没有可导入的行，请先修正错误");
        }
        // 全部行都命中重复：确认后返回 0 导入 / N 跳过，而不是报错
        return { preview: summarize(analysis.rows), imported: 0, skipped };
      }

      const pending = analysis.valid;

      // 私海持有上限：整批预检，超出则整批拒绝，避免半截写入
      await client.query("select app.crm_assert_holder_cap($1, $2)", [
        context.userId,
        pending.length,
      ]);

      // 批量取号：单条语句连续调用取号函数，函数内部 upsert 保证原子递增且不重复
      const takeCodes = async (count: number): Promise<string[]> => {
        const result = await client.query<{ code: string }>(
          "select app.next_trade_code($1, 'customer') as code from generate_series(1, $2::int)",
          [context.tenantId, count],
        );
        return result.rows.map((row) => row.code);
      };

      let codes = await takeCodes(pending.length);
      // 历史数据或直接写库可能让序号落后于存量编号：一次性查出冲突并补号
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const existing = await client.query<{ code: string }>(
          "select code from crm_accounts where tenant_id = $1 and code = any($2::text[])",
          [context.tenantId, codes],
        );
        if (existing.rowCount === 0) {
          break;
        }
        const taken = new Set(existing.rows.map((row) => row.code));
        const conflicting = codes.filter((code) => taken.has(code)).length;
        const refill = await takeCodes(conflicting);
        let cursor = 0;
        codes = codes.map((code) => (taken.has(code) ? refill[cursor++] : code));
      }

      const lineByCode = new Map<string, number>();
      pending.forEach((row, index) => lineByCode.set(codes[index], row.line));

      // 多值插入 + 批量审计，按 200 行一批控制单条语句的参数数量
      const CHUNK = 200;
      for (let start = 0; start < pending.length; start += CHUNK) {
        const slice = pending.slice(start, start + CHUNK);
        const params: unknown[] = [];
        const tuples = slice.map((row, index) => {
          const name = row.values.name;
          const base = index * 16;
          const p = (offset: number) => `$${base + offset}`;
          params.push(
            context.tenantId,
            departmentId,
            codes[start + index],
            name,
            normalizeName(name),
            row.values.companyName || null,
            row.values.country || null,
            row.values.region || null,
            row.values.source || null,
            row.values.grade || null,
            row.values.customerType || null,
            row.values.email || null,
            row.values.website || null,
            row.values.note || null,
            context.userId,
            Object.keys(row.extra).length > 0 ? JSON.stringify({ import: row.extra }) : "{}",
          );
          // owner_user_id 与 created_by 复用同一参数
          return `(${p(1)}, ${p(2)}, ${p(3)}, ${p(4)}, ${p(5)}, ${p(6)}, ${p(7)}, ${p(8)}, ${p(9)}, ${p(10)}, ${p(11)}, ${p(12)}, ${p(13)}, ${p(14)}, ${p(15)}, ${p(15)}, ${p(16)}::jsonb)`;
        });

        const inserted = await client.query<{ id: string; code: string; name: string }>(
          `insert into crm_accounts (
             tenant_id, department_id, code, name, name_norm,
             company_name, country, region, source, grade, customer_type,
             email, website, analysis, owner_user_id, created_by, extra
           ) values ${tuples.join(", ")}
           returning id, code, name`,
          params,
        );
        if (inserted.rowCount !== slice.length) {
          throw new Error("导入写入失败");
        }

        const auditParams: unknown[] = [];
        const auditTuples = inserted.rows.map((row, index) => {
          const base = index * 8;
          const p = (offset: number) => `$${base + offset}`;
          auditParams.push(
            context.tenantId,
            context.userId,
            departmentId,
            "crm.account.imported",
            "crm_account",
            row.id,
            requestId ?? context.requestId ?? null,
            JSON.stringify({
              code: row.code,
              name: row.name,
              line: lineByCode.get(row.code) ?? null,
              batchSize: inserted.rows.length,
            }),
          );
          return `(${p(1)}, ${p(2)}, ${p(3)}, ${p(4)}, ${p(5)}, ${p(6)}, ${p(7)}, ${p(8)}::jsonb)`;
        });
        await client.query(
          `insert into audit_events
             (tenant_id, actor_user_id, department_id, action, target_type, target_id, request_id, payload)
           values ${auditTuples.join(", ")}`,
          auditParams,
        );
      }

      return { preview: summarize(analysis.rows), imported: pending.length, skipped };
    });

    revalidatePath("/crm/accounts");
    revalidatePath("/crm/archives");
    return {
      ok: true,
      message:
        outcome.skipped > 0
          ? `已导入 ${outcome.imported} 条客户，跳过重复 ${outcome.skipped} 条`
          : `已导入 ${outcome.imported} 条客户`,
      preview: outcome.preview,
      imported: outcome.imported,
      skipped: outcome.skipped,
    };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}
