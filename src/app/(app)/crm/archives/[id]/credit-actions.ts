"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext, type UserContext } from "@/lib/db/user-context";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";
import { decryptSecret, encryptSecret } from "@/lib/settings/crypto";

export type CreditActionResult =
  | { ok: true; message: string; id?: string }
  | { ok: false; message: string };

export type RevealAccountResult =
  | { ok: true; message: string; accountNo: string }
  | { ok: false; message: string };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;

function text(value: unknown, max = 200): string {
  return (typeof value === "string" ? value.trim() : "").slice(0, max);
}

function uuid(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  return UUID_PATTERN.test(raw) ? raw : "";
}

function optionalNumber(value: unknown, label: string, max: number): number | null {
  const raw = typeof value === "string" ? value.trim().replace(/,/g, "") : "";
  if (!raw) {
    return null;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > max) {
    throw new Error(`${label}必须是 0 到 ${max} 之间的数字`);
  }
  return parsed;
}

function optionalDate(value: unknown, label: string): string | null {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) {
    return null;
  }
  if (!DATE_PATTERN.test(raw) || Number.isNaN(new Date(`${raw}T00:00:00Z`).getTime())) {
    throw new Error(`${label}格式必须是 YYYY-MM-DD`);
  }
  return raw;
}

function currency(value: unknown, fallback = "USD"): string {
  const raw = text(value, 3).toUpperCase();
  if (!raw) {
    return fallback;
  }
  if (!CURRENCY_PATTERN.test(raw)) {
    throw new Error("币种必须是三位字母代码");
  }
  return raw;
}

interface AccountResource {
  departmentId: string;
  ownerUserId: string | null;
}

async function loadAccountResource(
  client: PoolClient,
  context: UserContext,
  accountId: string,
): Promise<AccountResource> {
  const { rows } = await client.query<{ department_id: string; owner_user_id: string | null }>(
    "select department_id, owner_user_id from crm_accounts where id = $1 and tenant_id = $2",
    [accountId, context.tenantId],
  );
  const row = rows[0];
  if (!row) {
    throw new Error("客户不存在或你无权访问");
  }
  return { departmentId: row.department_id, ownerUserId: row.owner_user_id };
}

async function requireAccountPermission(
  client: PoolClient,
  context: UserContext,
  key: "crm:complaint_manage" | "trade:credit_read" | "trade:credit_policy",
  accountId: string,
): Promise<AccountResource> {
  const resource = await loadAccountResource(client, context, accountId);
  await requireContextPermission(client, context, key, {
    kind: "crm_account",
    id: accountId,
    departmentId: resource.departmentId,
    ownerUserId: resource.ownerUserId,
  });
  return resource;
}

async function resolveContext() {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  return resolveUserContext(session.userId, requestId);
}

/** 投诉：新增/编辑（标题必填，状态切换走 closeComplaint） */
export async function saveComplaint(input: {
  id?: string;
  accountId: string;
  title: string;
  complaintType: string;
  description: string;
  contractId: string;
  invoiceNo: string;
  recordedAt: string;
  handlerUserId: string;
  claimAmount: string;
  currency: string;
}): Promise<CreditActionResult> {
  try {
    const accountId = uuid(input.accountId);
    if (!accountId) {
      throw new Error("缺少客户标识");
    }
    const title = text(input.title, 160);
    if (!title) {
      throw new Error("投诉标题必填");
    }
    const contractId = uuid(input.contractId);
    const handlerUserId = uuid(input.handlerUserId);
    const recordedAt = optionalDate(input.recordedAt, "记录日期");
    const claimAmount = optionalNumber(input.claimAmount, "索赔金额", 1_000_000_000);
    const currencyCode = currency(input.currency, "USD");
    const complaintId = uuid(input.id ?? "");
    const context = await resolveContext();

    let savedId = complaintId;
    await withUserContext(context, async (client) => {
      const resource = await requireAccountPermission(
        client,
        context,
        "crm:complaint_manage",
        accountId,
      );
      if (contractId) {
        const exists = await client.query(
          "select 1 from contracts where id = $1 and tenant_id = $2",
          [contractId, context.tenantId],
        );
        if (exists.rows.length === 0) {
          throw new Error("关联合同不存在");
        }
      }
      if (handlerUserId) {
        const exists = await client.query("select 1 from users where id = $1", [handlerUserId]);
        if (exists.rows.length === 0) {
          throw new Error("处理人不存在");
        }
      }

      let targetId = complaintId;
      if (complaintId) {
        const updated = await client.query(
          `update crm_complaints
              set title = $1, complaint_type = $2, description = $3, contract_id = $4,
                  invoice_no = $5, recorded_at = coalesce($6::date, recorded_at),
                  handler_user_id = $7, claim_amount = $8, currency = $9, updated_at = now()
            where id = $10 and account_id = $11 and tenant_id = $12`,
          [
            title,
            text(input.complaintType, 60) || null,
            text(input.description, 2000) || null,
            contractId || null,
            text(input.invoiceNo, 80) || null,
            recordedAt,
            handlerUserId || null,
            claimAmount,
            currencyCode,
            complaintId,
            accountId,
            context.tenantId,
          ],
        );
        if (!updated.rowCount) {
          throw new Error("投诉记录不存在或你无权修改");
        }
      } else {
        const inserted = await client.query<{ id: string }>(
          `insert into crm_complaints (
             tenant_id, department_id, account_id, title, complaint_type, description,
             contract_id, invoice_no, recorded_by, recorded_at, handler_user_id,
             claim_amount, currency, status
           ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, coalesce($10::date, current_date), $11, $12, $13, 'open')
           returning id`,
          [
            context.tenantId,
            resource.departmentId,
            accountId,
            title,
            text(input.complaintType, 60) || null,
            text(input.description, 2000) || null,
            contractId || null,
            text(input.invoiceNo, 80) || null,
            context.userId,
            recordedAt,
            handlerUserId || null,
            claimAmount,
            currencyCode,
          ],
        );
        targetId = inserted.rows[0]?.id ?? "";
        if (!targetId) {
          throw new Error("投诉记录创建失败");
        }
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: resource.departmentId,
        action: complaintId ? "crm.complaint.updated" : "crm.complaint.created",
        targetType: "crm_complaint",
        targetId,
      });
      savedId = targetId;
    });

    revalidatePath(`/crm/archives/${accountId}`);
    return { ok: true, message: complaintId ? "投诉已更新" : "投诉已记录", id: savedId };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 关闭投诉：写入处理结果与关闭时间 */
export async function closeComplaint(
  complaintId: string,
  result: string,
): Promise<CreditActionResult> {
  try {
    const id = uuid(complaintId);
    if (!id) {
      throw new Error("缺少投诉标识");
    }
    const context = await resolveContext();

    let accountId = "";
    await withUserContext(context, async (client) => {
      const current = await client.query<{ account_id: string }>(
        "select account_id from crm_complaints where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      const row = current.rows[0];
      if (!row) {
        throw new Error("投诉记录不存在或你无权操作");
      }
      accountId = row.account_id;
      const resource = await requireAccountPermission(
        client,
        context,
        "crm:complaint_manage",
        accountId,
      );
      await client.query(
        `update crm_complaints
            set status = 'closed', result = $1, closed_at = now(), updated_at = now()
          where id = $2 and tenant_id = $3`,
        [text(result, 1000) || null, id, context.tenantId],
      );
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: resource.departmentId,
        action: "crm.complaint.closed",
        targetType: "crm_complaint",
        targetId: id,
      });
    });

    revalidatePath(`/crm/archives/${accountId}`);
    return { ok: true, message: "投诉已关闭" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 删除投诉 */
export async function deleteComplaint(complaintId: string): Promise<CreditActionResult> {
  try {
    const id = uuid(complaintId);
    if (!id) {
      throw new Error("缺少投诉标识");
    }
    const context = await resolveContext();

    let accountId = "";
    await withUserContext(context, async (client) => {
      const current = await client.query<{ account_id: string }>(
        "select account_id from crm_complaints where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      const row = current.rows[0];
      if (!row) {
        throw new Error("投诉记录不存在或你无权删除");
      }
      accountId = row.account_id;
      const resource = await requireAccountPermission(
        client,
        context,
        "crm:complaint_manage",
        accountId,
      );
      await client.query("delete from crm_complaints where id = $1 and tenant_id = $2", [
        id,
        context.tenantId,
      ]);
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: resource.departmentId,
        action: "crm.complaint.deleted",
        targetType: "crm_complaint",
        targetId: id,
      });
    });

    revalidatePath(`/crm/archives/${accountId}`);
    return { ok: true, message: "投诉已删除" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 银行账户：新增/编辑；账号只在写入时加密，编辑留空表示不修改 */
export async function saveBankAccount(input: {
  id?: string;
  accountId: string;
  beneficiary: string;
  bankName: string;
  bankAddress: string;
  swiftCode: string;
  accountNo: string;
  currency: string;
  isPrimary: boolean;
  remark: string;
}): Promise<CreditActionResult> {
  try {
    const accountId = uuid(input.accountId);
    if (!accountId) {
      throw new Error("缺少客户标识");
    }
    const beneficiary = text(input.beneficiary, 160);
    if (!beneficiary) {
      throw new Error("收款人必填");
    }
    const accountNo = text(input.accountNo, 80);
    const bankId = uuid(input.id ?? "");
    if (!bankId && accountNo.length < 4) {
      throw new Error("银行账号必填");
    }
    const currencyCode = currency(input.currency, "USD");
    const context = await resolveContext();

    await withUserContext(context, async (client) => {
      const resource = await requireAccountPermission(
        client,
        context,
        "trade:credit_policy",
        accountId,
      );

      if (bankId) {
        const updated = await client.query(
          `update crm_bank_accounts
              set beneficiary = $1, bank_name = $2, bank_address = $3, swift_code = $4,
                  currency = $5, is_primary = $6, remark = $7,
                  account_no_enc = coalesce($8, account_no_enc),
                  account_no_last4 = coalesce($9, account_no_last4),
                  updated_at = now()
            where id = $10 and account_id = $11 and tenant_id = $12`,
          [
            beneficiary,
            text(input.bankName, 160) || null,
            text(input.bankAddress, 300) || null,
            text(input.swiftCode, 40) || null,
            currencyCode,
            input.isPrimary,
            text(input.remark, 300) || null,
            accountNo ? encryptSecret(accountNo) : null,
            accountNo ? accountNo.slice(-4) : null,
            bankId,
            accountId,
            context.tenantId,
          ],
        );
        if (!updated.rowCount) {
          throw new Error("银行账户不存在或你无权修改");
        }
      } else {
        const inserted = await client.query<{ id: string }>(
          `insert into crm_bank_accounts (
             tenant_id, department_id, account_id, beneficiary, bank_name, bank_address,
             swift_code, account_no_enc, account_no_last4, currency, is_primary, remark, created_by
           ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
           returning id`,
          [
            context.tenantId,
            resource.departmentId,
            accountId,
            beneficiary,
            text(input.bankName, 160) || null,
            text(input.bankAddress, 300) || null,
            text(input.swiftCode, 40) || null,
            encryptSecret(accountNo),
            accountNo.slice(-4),
            currencyCode,
            input.isPrimary,
            text(input.remark, 300) || null,
            context.userId,
          ],
        );
        if (!inserted.rows[0]?.id) {
          throw new Error("银行账户创建失败");
        }
      }

      if (input.isPrimary) {
        await client.query(
          `update crm_bank_accounts set is_primary = false, updated_at = now()
            where tenant_id = $1 and account_id = $2 and is_primary
              and ($3::uuid is null or id <> $3::uuid)`,
          [context.tenantId, accountId, bankId || null],
        );
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: resource.departmentId,
        action: bankId ? "crm.bank_account.updated" : "crm.bank_account.created",
        targetType: "crm_bank_account",
        targetId: bankId || accountId,
      });
    });

    revalidatePath(`/crm/archives/${accountId}`);
    return { ok: true, message: bankId ? "银行账户已更新" : "银行账户已保存" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 查看完整账号：需要 trade:credit_read，密文由库内函数按权限返回后在前端解密 */
export async function revealBankAccount(bankId: string): Promise<RevealAccountResult> {
  try {
    const id = uuid(bankId);
    if (!id) {
      throw new Error("缺少银行账户标识");
    }
    const context = await resolveContext();

    const accountNo = await withUserContext(context, async (client) => {
      const current = await client.query<{ account_id: string }>(
        "select account_id from crm_bank_accounts where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      const row = current.rows[0];
      if (!row) {
        throw new Error("银行账户不存在或你无权查看");
      }
      await requireAccountPermission(client, context, "trade:credit_read", row.account_id);
      const secret = await client.query<{ enc: string | null }>(
        "select app.bank_account_secret($1) as enc",
        [id],
      );
      const enc = secret.rows[0]?.enc;
      if (!enc) {
        throw new Error("没有查看完整账号的权限");
      }
      const plain = decryptSecret(enc);
      if (!plain) {
        throw new Error("账号密文无法解密，请联系管理员检查数据加密密钥");
      }
      return plain;
    });

    return { ok: true, message: "已显示完整账号", accountNo };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 删除银行账户 */
export async function deleteBankAccount(bankId: string): Promise<CreditActionResult> {
  try {
    const id = uuid(bankId);
    if (!id) {
      throw new Error("缺少银行账户标识");
    }
    const context = await resolveContext();

    let accountId = "";
    await withUserContext(context, async (client) => {
      const current = await client.query<{ account_id: string }>(
        "select account_id from crm_bank_accounts where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      const row = current.rows[0];
      if (!row) {
        throw new Error("银行账户不存在或你无权删除");
      }
      accountId = row.account_id;
      const resource = await requireAccountPermission(
        client,
        context,
        "trade:credit_policy",
        accountId,
      );
      await client.query("delete from crm_bank_accounts where id = $1 and tenant_id = $2", [
        id,
        context.tenantId,
      ]);
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: resource.departmentId,
        action: "crm.bank_account.deleted",
        targetType: "crm_bank_account",
        targetId: id,
      });
    });

    revalidatePath(`/crm/archives/${accountId}`);
    return { ok: true, message: "银行账户已删除" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 中信保：新增/编辑买方限额 */
export async function saveCreditInsurance(input: {
  id?: string;
  accountId: string;
  buyerCode: string;
  buyerName: string;
  buyerCountry: string;
  buyerAddress: string;
  limitAmount: string;
  limitUnused: string;
  usedPercent: string;
  currency: string;
  effectiveOn: string;
  specialTerms: string;
  remark: string;
}): Promise<CreditActionResult> {
  try {
    const accountId = uuid(input.accountId);
    if (!accountId) {
      throw new Error("缺少客户标识");
    }
    const buyerName = text(input.buyerName, 160);
    if (!buyerName) {
      throw new Error("买方名称必填");
    }
    const limitAmount = optionalNumber(input.limitAmount, "限额金额", 1_000_000_000);
    const limitUnused = optionalNumber(input.limitUnused, "限额未用", 1_000_000_000);
    const usedPercent = optionalNumber(input.usedPercent, "使用比例", 100);
    const currencyCode = currency(input.currency, "USD");
    const effectiveOn = optionalDate(input.effectiveOn, "生效日期");
    const insuranceId = uuid(input.id ?? "");
    const context = await resolveContext();

    await withUserContext(context, async (client) => {
      const resource = await requireAccountPermission(
        client,
        context,
        "trade:credit_policy",
        accountId,
      );

      if (insuranceId) {
        const updated = await client.query(
          `update crm_credit_insurances
              set buyer_code = $1, buyer_name = $2, buyer_country = $3, buyer_address = $4,
                  limit_amount = $5, limit_unused = $6, used_percent = $7, currency = $8,
                  effective_on = $9, special_terms = $10, remark = $11, updated_at = now()
            where id = $12 and account_id = $13 and tenant_id = $14`,
          [
            text(input.buyerCode, 60) || null,
            buyerName,
            text(input.buyerCountry, 80) || null,
            text(input.buyerAddress, 300) || null,
            limitAmount,
            limitUnused,
            usedPercent,
            currencyCode,
            effectiveOn,
            text(input.specialTerms, 1000) || null,
            text(input.remark, 300) || null,
            insuranceId,
            accountId,
            context.tenantId,
          ],
        );
        if (!updated.rowCount) {
          throw new Error("中信保记录不存在或你无权修改");
        }
      } else {
        const inserted = await client.query<{ id: string }>(
          `insert into crm_credit_insurances (
             tenant_id, department_id, account_id, buyer_code, buyer_name, buyer_country,
             buyer_address, limit_amount, limit_unused, used_percent, currency,
             effective_on, special_terms, remark, created_by
           ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
           returning id`,
          [
            context.tenantId,
            resource.departmentId,
            accountId,
            text(input.buyerCode, 60) || null,
            buyerName,
            text(input.buyerCountry, 80) || null,
            text(input.buyerAddress, 300) || null,
            limitAmount,
            limitUnused,
            usedPercent,
            currencyCode,
            effectiveOn,
            text(input.specialTerms, 1000) || null,
            text(input.remark, 300) || null,
            context.userId,
          ],
        );
        if (!inserted.rows[0]?.id) {
          throw new Error("中信保记录创建失败");
        }
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: resource.departmentId,
        action: insuranceId ? "crm.credit_insurance.updated" : "crm.credit_insurance.created",
        targetType: "crm_credit_insurance",
        targetId: insuranceId || accountId,
      });
    });

    revalidatePath(`/crm/archives/${accountId}`);
    return { ok: true, message: insuranceId ? "中信保记录已更新" : "中信保记录已保存" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 删除中信保记录 */
export async function deleteCreditInsurance(insuranceId: string): Promise<CreditActionResult> {
  try {
    const id = uuid(insuranceId);
    if (!id) {
      throw new Error("缺少中信保记录标识");
    }
    const context = await resolveContext();

    let accountId = "";
    await withUserContext(context, async (client) => {
      const current = await client.query<{ account_id: string }>(
        "select account_id from crm_credit_insurances where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      const row = current.rows[0];
      if (!row) {
        throw new Error("中信保记录不存在或你无权删除");
      }
      accountId = row.account_id;
      const resource = await requireAccountPermission(
        client,
        context,
        "trade:credit_policy",
        accountId,
      );
      await client.query("delete from crm_credit_insurances where id = $1 and tenant_id = $2", [
        id,
        context.tenantId,
      ]);
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: resource.departmentId,
        action: "crm.credit_insurance.deleted",
        targetType: "crm_credit_insurance",
        targetId: id,
      });
    });

    revalidatePath(`/crm/archives/${accountId}`);
    return { ok: true, message: "中信保记录已删除" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}
