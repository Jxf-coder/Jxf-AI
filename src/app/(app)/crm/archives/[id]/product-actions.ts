"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";

export type CustomerProductResult = { ok: true; message: string } | { ok: false; message: string };

export interface CustomerProductInput {
  accountId: string;
  id?: string;
  productId: string;
  customerSku: string;
  customerName: string;
  price: string;
  currency: string;
  validFrom: string;
  validUntil: string;
  packaging: string;
  length: string;
  width: string;
  height: string;
  grossWeight: string;
  netWeight: string;
  qtyPerCarton: string;
  remark: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function text(value: unknown, max = 200): string {
  return (typeof value === "string" ? value.trim() : "").slice(0, max);
}

function optionalNumber(value: unknown, label: string, max: number): number | null {
  const raw = typeof value === "string" ? value.trim() : "";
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

function refresh(accountId: string): void {
  revalidatePath(`/crm/archives/${accountId}`);
}

export async function saveCustomerProduct(input: CustomerProductInput): Promise<CustomerProductResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const accountId = text(input.accountId, 64);
    const rowId = text(input.id, 64);
    const productId = text(input.productId, 64);
    if (!UUID_PATTERN.test(accountId)) {
      throw new Error("客户标识格式不正确");
    }
    if (rowId && !UUID_PATTERN.test(rowId)) {
      throw new Error("商品信息标识格式不正确");
    }
    if (!productId) {
      throw new Error("请选择产品");
    }
    if (!UUID_PATTERN.test(productId)) {
      throw new Error("产品标识格式不正确");
    }

    const customerSku = text(input.customerSku, 80);
    const customerName = text(input.customerName, 160);
    const currency = text(input.currency, 3).toUpperCase() || "USD";
    if (!CURRENCY_PATTERN.test(currency)) {
      throw new Error("币种必须是 3 位大写字母，如 USD / CNY");
    }
    const price = optionalNumber(input.price, "货价", 99999999999);
    const length = optionalNumber(input.length, "长", 999999);
    const width = optionalNumber(input.width, "宽", 999999);
    const height = optionalNumber(input.height, "高", 999999);
    const grossWeight = optionalNumber(input.grossWeight, "毛重", 999999999);
    const netWeight = optionalNumber(input.netWeight, "净重", 999999999);
    const qtyPerCarton = optionalNumber(input.qtyPerCarton, "每箱数量", 999999999);
    const validFrom = optionalDate(input.validFrom, "有效期起");
    const validUntil = optionalDate(input.validUntil, "有效期止");
    const packaging = text(input.packaging, 80);
    const remark = text(input.remark, 1000);

    if (validFrom && validUntil && validUntil < validFrom) {
      throw new Error("有效期止不能早于有效期起");
    }

    await withUserContext(context, async (client) => {
      const account = await client.query<{ department_id: string; owner_user_id: string | null }>(
        `select department_id, owner_user_id
           from crm_accounts
          where id = $1 and tenant_id = $2 and archived_at is null`,
        [accountId, context.tenantId],
      );
      const row = account.rows[0];
      if (!row) {
        throw new Error("客户不存在或你无权操作");
      }

      await requireContextPermission(client, context, "trade:product_write", {
        kind: "crm_account",
        id: accountId,
        departmentId: row.department_id,
        ownerUserId: row.owner_user_id,
      });

      const product = await client.query(
        "select 1 from products where id = $1 and tenant_id = $2",
        [productId, context.tenantId],
      );
      if (!product.rowCount) {
        throw new Error("产品不存在或你无权使用");
      }

      let savedId = rowId;
      if (rowId) {
        const updated = await client.query(
          `update crm_customer_products
              set product_id = $1, customer_sku = $2, customer_name = $3, price = $4,
                  currency = $5, valid_from = $6, valid_until = $7, packaging = $8,
                  length = $9, width = $10, height = $11, gross_weight = $12,
                  net_weight = $13, qty_per_carton = $14, remark = $15, updated_at = now()
            where id = $16 and account_id = $17 and tenant_id = $18`,
          [
            productId,
            customerSku || null,
            customerName || null,
            price,
            currency,
            validFrom,
            validUntil,
            packaging || null,
            length,
            width,
            height,
            grossWeight,
            netWeight,
            qtyPerCarton,
            remark || null,
            savedId,
            accountId,
            context.tenantId,
          ],
        );
        if (!updated.rowCount) {
          throw new Error("商品信息不存在或你无权修改");
        }
      } else {
        const inserted = await client.query<{ id: string }>(
          `insert into crm_customer_products (
             tenant_id, department_id, account_id, product_id, customer_sku, customer_name,
             price, currency, valid_from, valid_until, packaging, length, width, height,
             gross_weight, net_weight, qty_per_carton, remark, created_by
           ) values (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10, $11, $12, $13, $14,
             $15, $16, $17, $18, $19
           ) returning id`,
          [
            context.tenantId,
            row.department_id,
            accountId,
            productId,
            customerSku || null,
            customerName || null,
            price,
            currency,
            validFrom,
            validUntil,
            packaging || null,
            length,
            width,
            height,
            grossWeight,
            netWeight,
            qtyPerCarton,
            remark || null,
            context.userId,
          ],
        );
        savedId = inserted.rows[0]?.id ?? "";
        if (!savedId) {
          throw new Error("商品信息保存失败");
        }
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: row.department_id,
        action: rowId ? "crm.customer_product.updated" : "crm.customer_product.created",
        targetType: "crm_customer_product",
        targetId: savedId,
        payload: { account_id: accountId, product_id: productId, customer_sku: customerSku },
      });
    });

    refresh(accountId);
    return { ok: true, message: rowId ? "商品信息已保存" : "商品信息已新增" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

export async function deleteCustomerProduct(
  accountId: string,
  rowId: string,
): Promise<CustomerProductResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const account = text(accountId, 64);
    const id = text(rowId, 64);
    if (!UUID_PATTERN.test(account) || !UUID_PATTERN.test(id)) {
      throw new Error("商品信息标识格式不正确");
    }

    await withUserContext(context, async (client) => {
      const accountRow = await client.query<{ department_id: string; owner_user_id: string | null }>(
        `select department_id, owner_user_id
           from crm_accounts
          where id = $1 and tenant_id = $2 and archived_at is null`,
        [account, context.tenantId],
      );
      const row = accountRow.rows[0];
      if (!row) {
        throw new Error("客户不存在或你无权操作");
      }
      await requireContextPermission(client, context, "trade:product_write", {
        kind: "crm_account",
        id: account,
        departmentId: row.department_id,
        ownerUserId: row.owner_user_id,
      });
      const removed = await client.query(
        `delete from crm_customer_products
          where id = $1 and account_id = $2 and tenant_id = $3`,
        [id, account, context.tenantId],
      );
      if (!removed.rowCount) {
        throw new Error("商品信息不存在或你无权删除");
      }
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: row.department_id,
        action: "crm.customer_product.deleted",
        targetType: "crm_customer_product",
        targetId: id,
        payload: { account_id: account },
      });
    });

    refresh(account);
    return { ok: true, message: "商品信息已删除" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}
