"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";

export type CustomerProductResult = { ok: true; message: string } | { ok: false; message: string };

export type CustomerProductImportResult =
  | { ok: true; message: string; created: number; updated: number }
  | { ok: false; message: string };

export interface CustomerProductImportInput {
  accountId: string;
  csv: string;
}

const IMPORT_MAX_ROWS = 500;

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

const IMPORT_COLUMNS: { key: string; label: string }[] = [
  { key: "productCode", label: "产品代码" },
  { key: "customerSku", label: "客户货号" },
  { key: "customerName", label: "客户名称" },
  { key: "price", label: "货价" },
  { key: "currency", label: "币种" },
  { key: "validFrom", label: "有效期起" },
  { key: "validUntil", label: "有效期止" },
  { key: "packaging", label: "包装方式" },
  { key: "length", label: "长" },
  { key: "width", label: "宽" },
  { key: "height", label: "高" },
  { key: "volume", label: "体积(CBM)" },
  { key: "grossWeight", label: "毛重" },
  { key: "netWeight", label: "净重" },
  { key: "qtyPerCarton", label: "每箱数量" },
  { key: "remark", label: "备注" },
];

/** 批量导入客户商品信息：表头中文化，产品代码必填，同产品同客户货号视为更新 */
export async function importCustomerProducts(
  input: CustomerProductImportInput,
): Promise<CustomerProductImportResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const accountId = text(input.accountId, 64);
    if (!UUID_PATTERN.test(accountId)) {
      throw new Error("客户标识格式不正确");
    }
    const rows = parseCsv(typeof input.csv === "string" ? input.csv : "");
    if (rows.length < 2) {
      throw new Error("CSV 至少需要表头和一行数据");
    }
    const header = rows[0].map((cell) => cell.replace(/^\uFEFF/, "").trim());
    const indexByKey = new Map<string, number>();
    for (const column of IMPORT_COLUMNS) {
      const index = header.indexOf(column.label);
      if (index >= 0) {
        indexByKey.set(column.key, index);
      }
    }
    if (!indexByKey.has("productCode")) {
      throw new Error("缺少必填列：产品代码");
    }
    const dataRows = rows.slice(1);
    if (dataRows.length > IMPORT_MAX_ROWS) {
      throw new Error(`单次最多导入 ${IMPORT_MAX_ROWS} 行，请拆分后重试`);
    }

    const pick = (row: string[], key: string): string => {
      const index = indexByKey.get(key);
      return index === undefined ? "" : row[index]?.trim() ?? "";
    };

    let created = 0;
    let updated = 0;

    await withUserContext(context, async (client) => {
      const account = await client.query<{ department_id: string; owner_user_id: string | null }>(
        `select department_id, owner_user_id
           from crm_accounts
          where id = $1 and tenant_id = $2 and archived_at is null`,
        [accountId, context.tenantId],
      );
      const accountRow = account.rows[0];
      if (!accountRow) {
        throw new Error("客户不存在或你无权操作");
      }
      await requireContextPermission(client, context, "trade:product_write", {
        kind: "crm_account",
        id: accountId,
        departmentId: accountRow.department_id,
        ownerUserId: accountRow.owner_user_id,
      });

      const codes = [...new Set(dataRows.map((row) => pick(row, "productCode")).filter(Boolean))];
      if (codes.length === 0) {
        throw new Error("产品代码不能为空");
      }
      const products = await client.query<{ id: string; code: string }>(
        `select id, code from products where tenant_id = $1 and code = any($2::text[])`,
        [context.tenantId, codes],
      );
      const productByCode = new Map(products.rows.map((row) => [row.code.toLowerCase(), row.id]));
      const missing = codes.filter((code) => !productByCode.has(code.toLowerCase()));
      if (missing.length > 0) {
        throw new Error(`以下产品代码不存在或无权使用：${missing.slice(0, 5).join("、")}`);
      }

      const existing = await client.query<{ id: string; product_id: string; sku: string }>(
        `select id, product_id, coalesce(customer_sku, '') as sku
           from crm_customer_products
          where account_id = $1 and tenant_id = $2`,
        [accountId, context.tenantId],
      );
      const existingByKey = new Map(
        existing.rows.map((row) => [`${row.product_id}:${row.sku.toLowerCase()}`, row.id]),
      );

      for (const [offset, row] of dataRows.entries()) {
        const line = offset + 2;
        const productCode = pick(row, "productCode");
        const productId = productByCode.get(productCode.toLowerCase());
        if (!productId) {
          throw new Error(`第 ${line} 行产品代码为空或不存在`);
        }
        try {
          const customerSku = text(pick(row, "customerSku"), 80);
          const customerName = text(pick(row, "customerName"), 160);
          const currency = (pick(row, "currency") || "USD").toUpperCase();
          if (!CURRENCY_PATTERN.test(currency)) {
            throw new Error("币种必须是 3 位大写字母");
          }
          const price = optionalNumber(pick(row, "price"), "货价", 99999999999);
          const length = optionalNumber(pick(row, "length"), "长", 999999);
          const width = optionalNumber(pick(row, "width"), "宽", 999999);
          const height = optionalNumber(pick(row, "height"), "高", 999999);
          // 立方数留空时按 长×宽×高(cm)/1,000,000 自动换算
          const explicitVolume = optionalNumber(pick(row, "volume"), "体积", 999999);
          const volume =
            explicitVolume ??
            (length !== null && width !== null && height !== null
              ? Number(((length * width * height) / 1_000_000).toFixed(6))
              : null);
          const grossWeight = optionalNumber(pick(row, "grossWeight"), "毛重", 999999999);
          const netWeight = optionalNumber(pick(row, "netWeight"), "净重", 999999999);
          const qtyPerCarton = optionalNumber(pick(row, "qtyPerCarton"), "每箱数量", 999999999);
          const validFrom = optionalDate(pick(row, "validFrom"), "有效期起");
          const validUntil = optionalDate(pick(row, "validUntil"), "有效期止");
          if (validFrom && validUntil && validUntil < validFrom) {
            throw new Error("有效期止不能早于有效期起");
          }
          const packaging = text(pick(row, "packaging"), 80);
          const remark = text(pick(row, "remark"), 1000);

          const key = `${productId}:${customerSku.toLowerCase()}`;
          const existingId = existingByKey.get(key);
          if (existingId) {
            await client.query(
              `update crm_customer_products
                  set customer_name = $1, price = $2, currency = $3, valid_from = $4,
                      valid_until = $5, packaging = $6, length = $7, width = $8,
                      height = $9, volume = $10, gross_weight = $11, net_weight = $12,
                      qty_per_carton = $13, remark = $14, updated_at = now()
                where id = $15 and account_id = $16 and tenant_id = $17`,
              [
                customerName || null,
                price,
                currency,
                validFrom,
                validUntil,
                packaging || null,
                length,
                width,
                height,
                volume,
                grossWeight,
                netWeight,
                qtyPerCarton,
                remark || null,
                existingId,
                accountId,
                context.tenantId,
              ],
            );
            updated += 1;
          } else {
            await client.query(
              `insert into crm_customer_products (
                 tenant_id, department_id, account_id, product_id, customer_sku, customer_name,
                 price, currency, valid_from, valid_until, packaging, length, width, height,
                 volume, gross_weight, net_weight, qty_per_carton, remark, created_by
               ) values (
                 $1, $2, $3, $4, $5, $6,
                 $7, $8, $9, $10, $11, $12, $13, $14,
                 $15, $16, $17, $18, $19, $20
               )`,
              [
                context.tenantId,
                accountRow.department_id,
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
                volume,
                grossWeight,
                netWeight,
                qtyPerCarton,
                remark || null,
                context.userId,
              ],
            );
            created += 1;
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          throw new Error(`第 ${line} 行：${message}`);
        }
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: accountRow.department_id,
        action: "crm.customer_product.imported",
        targetType: "crm_customer_product",
        targetId: accountId,
        payload: { account_id: accountId, created, updated },
      });
    });

    refresh(accountId);
    return {
      ok: true,
      message: `导入完成：新增 ${created} 条，更新 ${updated} 条`,
      created,
      updated,
    };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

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
  volume: string;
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
    if (productId && !UUID_PATTERN.test(productId)) {
      throw new Error("产品标识格式不正确");
    }

    const customerSku = text(input.customerSku, 80);
    const customerName = text(input.customerName, 160);
    if (!productId && !customerSku && !customerName) {
      throw new Error("未关联产品时，请填写客户货号或客户方名称");
    }
    const currency = text(input.currency, 3).toUpperCase() || "USD";
    if (!CURRENCY_PATTERN.test(currency)) {
      throw new Error("币种必须是 3 位大写字母，如 USD / CNY");
    }
    const price = optionalNumber(input.price, "货价", 99999999999);
    const length = optionalNumber(input.length, "长", 999999);
    const width = optionalNumber(input.width, "宽", 999999);
    const height = optionalNumber(input.height, "高", 999999);
    // 立方数：允许人工微调；未填时按 长×宽×高(cm)/1,000,000 自动换算
    const explicitVolume = optionalNumber(input.volume, "立方数", 999999);
    const volume =
      explicitVolume ??
      (length !== null && width !== null && height !== null
        ? Number(((length * width * height) / 1_000_000).toFixed(6))
        : null);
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

      if (productId) {
        const product = await client.query(
          "select 1 from products where id = $1 and tenant_id = $2",
          [productId, context.tenantId],
        );
        if (!product.rowCount) {
          throw new Error("产品不存在或你无权使用");
        }
      }

      let savedId = rowId;
      if (rowId) {
        const updated = await client.query(
          `update crm_customer_products
              set product_id = $1, customer_sku = $2, customer_name = $3, price = $4,
                  currency = $5, valid_from = $6, valid_until = $7, packaging = $8,
                  length = $9, width = $10, height = $11, volume = $12, gross_weight = $13,
                  net_weight = $14, qty_per_carton = $15, remark = $16, updated_at = now()
            where id = $17 and account_id = $18 and tenant_id = $19`,
          [
            productId || null,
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
            volume,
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
             volume, gross_weight, net_weight, qty_per_carton, remark, created_by
           ) values (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10, $11, $12, $13, $14,
             $15, $16, $17, $18, $19, $20
           ) returning id`,
          [
            context.tenantId,
            row.department_id,
            accountId,
            productId || null,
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
            volume,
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
        payload: { account_id: accountId, product_id: productId || null, customer_sku: customerSku },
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
