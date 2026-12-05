"use server";

import ExcelJS from "exceljs";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import {
  PRODUCT_IMAGE_MAX_BYTES,
  PRODUCT_IMAGE_MIME_EXTENSION,
  isProductImageStagingKey,
} from "@/lib/crm/product-image";
import { resolveUserContext, withUserContext, type UserContext } from "@/lib/db/user-context";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission, resolveContextPermissions } from "@/lib/permissions/server";
import { deleteObject, moveObject } from "@/lib/storage/local";
import { productImageKey } from "@/lib/storage/layout";

export type ProductActionResult =
  | { ok: true; message: string; productId?: string }
  | { ok: false; message: string };

export interface ProductPriceInput {
  currency: string;
  price: string;
  minQty: string;
  validFrom: string;
  validTo: string;
}

export interface ProductPriceRow {
  id: string;
  currency: string;
  price: string;
  minQty: string;
  validFrom: string;
  validTo: string;
}

export interface ProductInput {
  id?: string;
  code: string;
  name: string;
  nameCn: string;
  specCn: string;
  categoryId: string;
  unit: string;
  packaging: string;
  packUnit: string;
  packQty: string;
  refPrice: string;
  currency: string;
  weight: string;
  cartonGross: string;
  volume: string;
  hsCode: string;
  description: string;
  qrPayload: string;
  remark: string;
  status: string;
  costPrice: string;
  purchasePrice: string;
  floorPrice: string;
  minMargin: string;
  prices?: ProductPriceInput[];
  /** 新产品图片：前端已上传到个人暂存目录，保存产品时绑定并落 image_* 字段 */
  image?: { key: string; mime: string; name: string; size: number };
}

export interface ProductPricing {
  costPrice: number | null;
  purchasePrice: number | null;
  floorPrice: number | null;
  minMargin: number | null;
}

export interface ProductBatchDeleteResult {
  ok: boolean;
  message: string;
  deleted: number;
  failed: { code: string; reason: string }[];
}

const CURRENCY_PATTERN = /^[A-Z]{3}$/;
const STATUS_VALUES = new Set(["active", "inactive"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function text(value: unknown, max = 200): string {
  return (typeof value === "string" ? value.trim() : "").slice(0, max);
}

/** 空串按 null 处理；非法或负数直接报错，避免把脏值写进 numeric 列 */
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

function refresh(): void {
  revalidatePath("/crm/products");
  revalidatePath("/crm/products/categories");
  revalidatePath("/crm/products/query");
}

/** 唯一约束冲突（23505）转成可读文案，其他错误沿用统一权限/业务提示 */
function uniqueMessage(error: unknown, duplicateMessage: string): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "23505"
  ) {
    return duplicateMessage;
  }
  return toPermissionMessage(error);
}

async function loadProductDepartment(
  client: PoolClient,
  context: UserContext,
  productId: string,
): Promise<string> {
  const { rows } = await client.query<{ department_id: string }>(
    `select department_id
       from products
      where id = $1 and tenant_id = $2`,
    [productId, context.tenantId],
  );
  const row = rows[0];
  if (!row) {
    throw new Error("产品不存在或你无权操作");
  }
  return row.department_id;
}

async function readPricing(client: PoolClient, productId: string): Promise<ProductPricing | null> {
  const { rows } = await client.query<{ pricing: Record<string, unknown> | null }>(
    "select app.product_pricing($1) as pricing",
    [productId],
  );
  const pricing = rows[0]?.pricing;
  if (!pricing) {
    return null;
  }
  const toNumber = (value: unknown): number | null =>
    value === null || value === undefined ? null : Number(value);
  return {
    costPrice: toNumber(pricing.cost_price),
    purchasePrice: toNumber(pricing.purchase_price),
    floorPrice: toNumber(pricing.floor_price),
    minMargin: toNumber(pricing.min_margin),
  };
}

/** 读取敏感价格：无权限时返回 null，前端据此隐藏成本与底价区域 */
export async function loadProductPricing(productId: string): Promise<ProductPricing | null> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(productId, 64);
    if (!UUID_PATTERN.test(id)) {
      return null;
    }
    return await withUserContext(context, (client) => readPricing(client, id));
  } catch {
    return null;
  }
}

/** 读取多价格表：跟随产品可见性；读取失败由调用方决定是否保留原值 */
export async function loadProductPrices(productId: string): Promise<ProductPriceRow[]> {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);
  const id = text(productId, 64);
  if (!UUID_PATTERN.test(id)) {
    return [];
  }
  return withUserContext(context, async (client) => {
    const { rows } = await client.query<{
      id: string;
      currency: string;
      price: string;
      min_qty: string;
      valid_from: string | null;
      valid_to: string | null;
    }>(
      `select id, currency, price::text as price, min_qty::text as min_qty,
              valid_from::text as valid_from, valid_to::text as valid_to
         from product_prices
        where product_id = $1 and tenant_id = $2
        order by currency, min_qty`,
      [id, context.tenantId],
    );
    return rows.map((row) => ({
      id: row.id,
      currency: row.currency,
      price: row.price,
      minQty: row.min_qty,
      validFrom: row.valid_from ?? "",
      validTo: row.valid_to ?? "",
    }));
  });
}

/**
 * 新建 / 编辑产品。
 * 敏感价格不直接写表：通过 app.save_product_pricing 按 trade:price_read /
 * trade:floor_price_read 双重校验后写入；审计里只记录是否发生价格变更。
 */
export async function saveProduct(input: ProductInput): Promise<ProductActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    const code = text(input.code, 40);
    const name = text(input.name, 200);
    const nameCn = text(input.nameCn, 120);
    const specCn = text(input.specCn, 200);
    const categoryId = text(input.categoryId, 64);
    const unit = text(input.unit, 24);
    const packaging = text(input.packaging, 80);
    const packUnit = text(input.packUnit, 24);
    const currency = text(input.currency, 3).toUpperCase() || "USD";
    const hsCode = text(input.hsCode, 40);
    const description = text(input.description, 2000);
    const qrPayload = text(input.qrPayload, 500);
    const remark = text(input.remark, 2000);
    const status = text(input.status, 12) || "active";

    if (!code) {
      throw new Error("产品代码必填");
    }
    if (!name) {
      throw new Error("产品名称必填");
    }
    if (!CURRENCY_PATTERN.test(currency)) {
      throw new Error("币种必须是 3 位大写字母，如 USD / CNY");
    }
    if (!STATUS_VALUES.has(status)) {
      throw new Error("产品状态取值非法");
    }
    if (categoryId && !UUID_PATTERN.test(categoryId)) {
      throw new Error("产品类别格式不正确");
    }

    const packQty = optionalNumber(input.packQty, "包装数量", 999999999);
    const refPrice = optionalNumber(input.refPrice, "参考售价", 99999999999);
    const weight = optionalNumber(input.weight, "产品重量", 999999999);
    const cartonGross = optionalNumber(input.cartonGross, "每箱毛重", 999999999);
    const volume = optionalNumber(input.volume, "体积", 99999999999);
    const costPrice = optionalNumber(input.costPrice, "成本价", 99999999999);
    const purchasePrice = optionalNumber(input.purchasePrice, "采购价", 99999999999);
    const floorPrice = optionalNumber(input.floorPrice, "底价", 99999999999);
    const minMarginPercent = optionalNumber(input.minMargin, "最低毛利率", 100);
    const minMargin = minMarginPercent === null ? null : minMarginPercent / 100;

    const managePrices = input.prices !== undefined;
    const priceRows = (input.prices ?? []).map((row, index) => {
      const line = index + 1;
      const currency = text(row.currency, 3).toUpperCase() || "USD";
      if (!CURRENCY_PATTERN.test(currency)) {
        throw new Error(`第 ${line} 行价格币种必须是 3 位大写字母`);
      }
      const price = optionalNumber(row.price, `第 ${line} 行单价`, 99999999999);
      if (price === null) {
        throw new Error(`第 ${line} 行单价必填`);
      }
      const minQty = optionalNumber(row.minQty, `第 ${line} 行起订量`, 999999999) ?? 0;
      const validFrom = optionalDate(row.validFrom, `第 ${line} 行有效期起`);
      const validTo = optionalDate(row.validTo, `第 ${line} 行有效期止`);
      if (validFrom && validTo && validTo < validFrom) {
        throw new Error(`第 ${line} 行有效期止不能早于有效期起`);
      }
      return { currency, price, minQty, validFrom, validTo };
    });

    const productId = text(input.id, 64);
    const editing = Boolean(productId);
    if (editing && !UUID_PATTERN.test(productId)) {
      throw new Error("产品标识格式不正确");
    }
    if (!context.activeDepartmentId) {
      throw new Error("当前账号没有有效任用，无法维护产品");
    }

    // 新产品图片：只接受本人暂存目录下的文件，绑定后与产品同一事务落地
    const image = input.image;
    if (image) {
      if (!PRODUCT_IMAGE_MIME_EXTENSION[image.mime]) {
        throw new Error("图片格式不支持，仅支持 PNG / JPG / WEBP / GIF");
      }
      if (
        !Number.isFinite(image.size) ||
        image.size <= 0 ||
        image.size > PRODUCT_IMAGE_MAX_BYTES
      ) {
        throw new Error("图片大小需在 5 MB 以内");
      }
      if (!isProductImageStagingKey(image.key, context.tenantId, context.userId)) {
        throw new Error("图片暂存标识无效，请重新上传");
      }
    }

    let savedProductId = productId;
    await withUserContext(context, async (client) => {
      const permissions = await resolveContextPermissions(client, context);
      const departmentId = editing
        ? await loadProductDepartment(client, context, productId)
        : context.activeDepartmentId;
      if (!departmentId) {
        throw new Error("缺少部门上下文");
      }
      await requireContextPermission(client, context, "trade:product_write", {
        kind: "product",
        id: editing ? productId : undefined,
        departmentId,
      });

      if (categoryId) {
        const category = await client.query(
          "select 1 from product_categories where id = $1 and tenant_id = $2",
          [categoryId, context.tenantId],
        );
        if (!category.rowCount) {
          throw new Error("产品类别不存在");
        }
      }

      let savedId = productId;
      if (editing) {
        const result = await client.query(
          `update products
              set category_id = $1, code = $2, name = $3, name_cn = $4, spec_cn = $5,
                  unit = $6, packaging = $7, pack_unit = $8, pack_qty = $9,
                  ref_price = $10, currency = $11, weight = $12, carton_gross = $13,
                  volume = $14, hs_code = $15, description = $16, qr_payload = $17,
                  remark = $18, status = $19, updated_at = now()
            where id = $20 and tenant_id = $21`,
          [
            categoryId || null,
            code,
            name,
            nameCn || null,
            specCn || null,
            unit || null,
            packaging || null,
            packUnit || null,
            packQty,
            refPrice,
            currency,
            weight,
            cartonGross,
            volume,
            hsCode || null,
            description || null,
            qrPayload || null,
            remark || null,
            status,
            savedId,
            context.tenantId,
          ],
        );
        if (!result.rowCount) {
          throw new Error("产品不存在或你无权修改");
        }
      } else {
        const result = await client.query<{ id: string }>(
          `insert into products (
             tenant_id, department_id, category_id, code, name, name_cn, spec_cn,
             unit, packaging, pack_unit, pack_qty, ref_price, currency, weight,
             carton_gross, volume, hs_code, description, qr_payload, remark,
             status, created_by
           ) values (
             $1, $2, $3, $4, $5, $6, $7,
             $8, $9, $10, $11, $12, $13, $14,
             $15, $16, $17, $18, $19, $20,
             $21, $22
           )
           returning id`,
          [
            context.tenantId,
            departmentId,
            categoryId || null,
            code,
            name,
            nameCn || null,
            specCn || null,
            unit || null,
            packaging || null,
            packUnit || null,
            packQty,
            refPrice,
            currency,
            weight,
            cartonGross,
            volume,
            hsCode || null,
            description || null,
            qrPayload || null,
            remark || null,
            status,
            context.userId,
          ],
        );
        savedId = result.rows[0]?.id ?? "";
        if (!savedId) {
          throw new Error("产品创建失败");
        }
      }

      savedProductId = savedId;

      // 绑定前台上传好的暂存图片：先把文件搬到产品正式目录，再更新数据库。
      // 数据库更新失败时把文件搬回暂存，避免「库里没改、文件却丢了」的中间态。
      if (image) {
        const formalKey = productImageKey({
          departmentId,
          productId: savedId,
          filename: image.name || "product-image",
        });
        await moveObject(image.key, formalKey).catch(async () => {
          // 搬家失败时清掉可能残留的目标文件，避免留下孤儿
          await deleteObject(formalKey).catch(() => undefined);
          throw new Error("图片文件已失效，请重新选择图片后再保存");
        });
        try {
          const previous = editing
            ? await client.query<{ image_key: string | null }>(
                "select image_key from products where id = $1 and tenant_id = $2",
                [savedId, context.tenantId],
              )
            : { rows: [] as { image_key: string | null }[] };
          await client.query(
            `update products
                set image_key = $1, image_mime = $2, image_name = $3,
                    image_size = $4, updated_at = now()
              where id = $5 and tenant_id = $6`,
            [
              formalKey,
              image.mime,
              image.name.trim().slice(0, 160) || "product-image",
              image.size,
              savedId,
              context.tenantId,
            ],
          );
          // 新图已生效后再删旧图，避免中途失败导致原图丢失
          const previousKey = previous.rows[0]?.image_key ?? null;
          if (previousKey && previousKey !== formalKey) {
            await deleteObject(previousKey).catch(() => undefined);
          }
        } catch (error) {
          await moveObject(formalKey, image.key).catch(() => undefined);
          throw error;
        }
      }

      const canPrice = permissions.grants.has("trade:price_read");
      const canFloor = permissions.grants.has("trade:floor_price_read");
      const wantsPrice = costPrice !== null || purchasePrice !== null;
      const wantsFloor = floorPrice !== null || minMargin !== null;

      if (wantsPrice && !canPrice) {
        throw new Error("没有成本与毛利权限，不能修改成本价");
      }
      if (wantsFloor && !canFloor) {
        throw new Error("没有底价与折扣红线权限，不能修改底价");
      }

      if (canPrice || canFloor) {
        await client.query(
          `select app.save_product_pricing($1, $2, $3, $4, $5, $6, $7)`,
          [
            savedId,
            wantsPrice ? costPrice : null,
            wantsPrice ? purchasePrice : null,
            wantsFloor ? floorPrice : null,
            wantsFloor ? minMargin : null,
            wantsPrice,
            wantsFloor,
          ],
        );
      }

      if (managePrices) {
        await client.query(
          "delete from product_prices where product_id = $1 and tenant_id = $2",
          [savedId, context.tenantId],
        );
        for (const row of priceRows) {
          await client.query(
            `insert into product_prices
               (tenant_id, product_id, currency, price, min_qty, valid_from, valid_to)
             values ($1, $2, $3, $4, $5, $6, $7)`,
            [
              context.tenantId,
              savedId,
              row.currency,
              row.price,
              row.minQty,
              row.validFrom,
              row.validTo,
            ],
          );
        }
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: editing ? "trade.product.updated" : "trade.product.created",
        targetType: "product",
        targetId: savedId,
        payload: {
          code,
          name,
          status,
          pricing_changed: wantsPrice || wantsFloor,
          prices_changed: managePrices,
        },
      });
    });

    refresh();
    return {
      ok: true,
      productId: savedProductId || undefined,
      message: editing ? `已保存产品：${name}` : `已新增产品：${name}`,
    };
  } catch (error) {
    return { ok: false, message: uniqueMessage(error, "产品代码已存在，请更换后重试") };
  }
}

/** 删除产品：已被客户商品引用时禁止删除，提示改为停用 */
export async function deleteProduct(productId: string): Promise<ProductActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(productId, 64);
    if (!UUID_PATTERN.test(id)) {
      throw new Error("产品标识格式不正确");
    }

    await withUserContext(context, async (client) => {
      const departmentId = await loadProductDepartment(client, context, id);
      await requireContextPermission(client, context, "trade:product_write", {
        kind: "product",
        id,
        departmentId,
      });

      const referenced = await client.query<{ total: number }>(
        "select count(*)::int as total from crm_customer_products where product_id = $1",
        [id],
      );
      if ((referenced.rows[0]?.total ?? 0) > 0) {
        throw new Error("该产品已被客户商品信息引用，请改为停用");
      }

      const removed = await client.query(
        "delete from products where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      if (!removed.rowCount) {
        throw new Error("产品不存在或你无权删除");
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: "trade.product.deleted",
        targetType: "product",
        targetId: id,
      });
    });

    refresh();
    return { ok: true, message: "产品已删除" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/**
 * 批量删除产品：逐个校验部门与写权限，被客户商品引用的跳过并回报。
 * 单次上限 100 个，避免一次事务内长时间持锁。
 */
export async function deleteProducts(productIds: string[]): Promise<ProductBatchDeleteResult> {
  const failed: { code: string; reason: string }[] = [];
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const ids = Array.from(
      new Set(
        (Array.isArray(productIds) ? productIds : [])
          .map((value) => text(value, 64))
          .filter(Boolean),
      ),
    );
    if (ids.length === 0) {
      throw new Error("请先选择要删除的产品");
    }
    if (ids.length > 100) {
      throw new Error("单次最多删除 100 个产品");
    }
    for (const id of ids) {
      if (!UUID_PATTERN.test(id)) {
        throw new Error("产品标识格式不正确");
      }
    }

    let deleted = 0;
    await withUserContext(context, async (client) => {
      for (const id of ids) {
        const { rows } = await client.query<{ code: string; department_id: string }>(
          `select code, department_id
             from products
            where id = $1 and tenant_id = $2`,
          [id, context.tenantId],
        );
        const product = rows[0];
        if (!product) {
          failed.push({ code: id.slice(0, 8), reason: "产品不存在或你无权操作" });
          continue;
        }
        try {
          await requireContextPermission(client, context, "trade:product_write", {
            kind: "product",
            id,
            departmentId: product.department_id,
          });
          const referenced = await client.query<{ total: number }>(
            "select count(*)::int as total from crm_customer_products where product_id = $1",
            [id],
          );
          if ((referenced.rows[0]?.total ?? 0) > 0) {
            failed.push({ code: product.code, reason: "已被客户商品信息引用" });
            continue;
          }
          const removed = await client.query(
            "delete from products where id = $1 and tenant_id = $2",
            [id, context.tenantId],
          );
          if (!removed.rowCount) {
            failed.push({ code: product.code, reason: "产品不存在或你无权删除" });
            continue;
          }
          await auditInTx(client, context, {
            actorUserId: context.userId,
            departmentId: product.department_id,
            action: "trade.product.deleted",
            targetType: "product",
            targetId: id,
            payload: { code: product.code, batch: true },
          });
          deleted += 1;
        } catch (error) {
          failed.push({ code: product.code, reason: toPermissionMessage(error) });
        }
      }
    });

    refresh();
    if (deleted === 0) {
      const first = failed[0];
      return {
        ok: false,
        deleted: 0,
        failed,
        message: first ? `未删除任何产品：${first.code} ${first.reason}` : "未删除任何产品",
      };
    }
    const failedText =
      failed.length > 0 ? `，${failed.length} 个未删除（${failed.map((item) => item.code).join("、")}）` : "";
    return {
      ok: true,
      deleted,
      failed,
      message: `已删除 ${deleted} 个产品${failedText}`,
    };
  } catch (error) {
    return { ok: false, deleted: 0, failed, message: toPermissionMessage(error) };
  }
}

// ---------------------------------------------------------------------------
// 批量导入产品：先预览逐行校验，确认后只写入可导入行
// ---------------------------------------------------------------------------

export interface ProductImportRowResult {
  line: number;
  code: string;
  name: string;
  /** ok = 可导入；conflict = 产品代码已存在，导入时跳过；error = 需要修正 */
  status: "ok" | "error" | "conflict";
  errors: string[];
  conflict?: { field: "code" } | null;
}

export interface ProductImportPreview {
  rows: ProductImportRowResult[];
  summary: { total: number; ok: number; error: number; conflict: number };
}

export type ProductImportPreviewResult =
  | { ok: true; preview: ProductImportPreview }
  | { ok: false; message: string };

export type ProductImportCommitResult =
  | { ok: true; message: string; preview: ProductImportPreview; imported: number; skipped: number }
  | { ok: false; message: string };

const IMPORT_COLUMNS: { key: string; label: string }[] = [
  { key: "code", label: "产品代码" },
  { key: "name", label: "产品名称" },
  { key: "spec", label: "规格" },
  { key: "category", label: "产品类别" },
  { key: "unit", label: "计价单位" },
  { key: "packaging", label: "包装方式" },
  { key: "packUnit", label: "包装单位" },
  { key: "packQty", label: "包装数量" },
  { key: "refPrice", label: "参考售价" },
  { key: "currency", label: "币种" },
  { key: "weight", label: "产品重量" },
  { key: "cartonGross", label: "每箱毛重" },
  { key: "volume", label: "体积" },
  { key: "hsCode", label: "海关代码" },
  { key: "description", label: "描述" },
  { key: "remark", label: "备注" },
  { key: "status", label: "状态" },
];

const IMPORT_MAX_ROWS = 500;
const IMPORT_FILE_MAX_BYTES = 5 * 1024 * 1024;
/** CSV 内容远长于普通文本字段，不能复用 text() 的 200 字截断 */
const IMPORT_CSV_MAX_CHARS = 1_000_000;

function importCsvText(value: unknown): string {
  return (typeof value === "string" ? value.trim() : "").slice(0, IMPORT_CSV_MAX_CHARS);
}

export type ProductImportFileResult =
  | { ok: true; csv: string; fileName: string }
  | { ok: false; message: string };

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * 把首次工作表转成 CSV 文本，复用既有预览/确认链路。
 * 只接受 .xlsx；.csv 仍由前端直接读取，避免多一次上传。
 */
export async function extractProductImportFile(
  formData: FormData,
): Promise<ProductImportFileResult> {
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

    const columnCount = Math.min(
      Math.max(sheet.columnCount, IMPORT_COLUMNS.length),
      40,
    );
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
    return { ok: false, message: uniqueMessage(error, "XLSX 解析失败，请检查文件格式") };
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

function normalizeImportStatus(value: string): "active" | "inactive" | null {
  const raw = value.trim().toLowerCase();
  if (!raw || raw === "启用" || raw === "active") {
    return "active";
  }
  if (raw === "停用" || raw === "inactive") {
    return "inactive";
  }
  return null;
}

interface ProductImportAnalysis {
  rows: ProductImportRowResult[];
  valid: { line: number; values: Record<string, string>; categoryId: string | null }[];
}

/** 逐行校验：必填、长度、数值、币种、状态、类别，以及文件内与租户内代码重复 */
async function analyzeProductImport(
  client: PoolClient,
  csv: string,
  tenantId: string,
): Promise<ProductImportAnalysis> {
  const grid = parseCsv(csv);
  if (grid.length === 0) {
    throw new Error("CSV 内容为空");
  }

  const categoryResult = await client.query<{ id: string; code: string; name: string }>(
    "select id, code, name from product_categories where tenant_id = $1",
    [tenantId],
  );
  const categoryByKey = new Map<string, string>();
  for (const row of categoryResult.rows) {
    categoryByKey.set(row.code.trim().toLowerCase(), row.id);
    categoryByKey.set(row.name.trim().toLowerCase(), row.id);
  }

  const labels = IMPORT_COLUMNS.map((column) => column.label);
  const hasHeader = grid[0].some((cell) => labels.includes(cell));
  const header = hasHeader ? grid[0] : null;
  const body = hasHeader ? grid.slice(1) : grid;

  if (body.length === 0) {
    throw new Error("CSV 只有表头，没有数据行");
  }
  if (body.length > IMPORT_MAX_ROWS) {
    throw new Error(`单次最多导入 ${IMPORT_MAX_ROWS} 行，请拆分文件`);
  }

  const indexes = Object.fromEntries(
    IMPORT_COLUMNS.map((column) => [
      column.key,
      header
        ? header.findIndex((cell) => cell === column.label)
        : IMPORT_COLUMNS.findIndex((item) => item.key === column.key),
    ]),
  ) as Record<string, number>;

  const rows: ProductImportRowResult[] = [];
  const valid: ProductImportAnalysis["valid"] = [];
  const seen = new Map<string, number>();

  for (let offset = 0; offset < body.length; offset += 1) {
    const cells = body[offset];
    const line = offset + (hasHeader ? 2 : 1);
    const values: Record<string, string> = {};
    for (const column of IMPORT_COLUMNS) {
      const index = indexes[column.key];
      values[column.key] = index >= 0 ? (cells[index] ?? "").trim() : "";
    }

    const errors: string[] = [];
    const code = values.code.slice(0, 40);
    const name = values.name.slice(0, 200);

    if (!code) {
      errors.push("产品代码不能为空");
    }
    if (!name) {
      errors.push("产品名称不能为空");
    }

    const numeric = (raw: string, label: string, max: number): number | null => {
      if (!raw) {
        return null;
      }
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > max) {
        errors.push(`${label}必须是 0 到 ${max} 之间的数字`);
        return null;
      }
      return parsed;
    };

    const packQty = numeric(values.packQty, "包装数量", 999999999);
    const refPrice = numeric(values.refPrice, "参考售价", 99999999999);
    const weight = numeric(values.weight, "产品重量", 999999999);
    const cartonGross = numeric(values.cartonGross, "每箱毛重", 999999999);
    const volume = numeric(values.volume, "体积", 99999999999);

    let currency = (values.currency || "USD").toUpperCase();
    if (!CURRENCY_PATTERN.test(currency)) {
      errors.push("币种必须是 3 位大写字母，如 USD / CNY");
    }

    let categoryId: string | null = null;
    if (values.category) {
      categoryId = categoryByKey.get(values.category.toLowerCase()) ?? null;
      if (!categoryId) {
        errors.push(`产品类别不存在：${values.category}`);
      }
    }

    const status = normalizeImportStatus(values.status);
    if (!status) {
      errors.push("状态只能是 启用 / 停用");
    }

    if (code) {
      const duplicateLine = seen.get(code);
      if (duplicateLine) {
        errors.push(`与本文件第 ${duplicateLine} 行代码重复`);
      } else {
        seen.set(code, line);
      }
    }

    const row: ProductImportRowResult = {
      line,
      code,
      name,
      status: errors.length ? "error" : "ok",
      errors,
      conflict: null,
    };
    rows.push(row);
    if (errors.length === 0) {
      valid.push({
        line,
        values: {
          ...values,
          code,
          name,
          currency,
          packQty: packQty === null ? "" : String(packQty),
          refPrice: refPrice === null ? "" : String(refPrice),
          weight: weight === null ? "" : String(weight),
          cartonGross: cartonGross === null ? "" : String(cartonGross),
          volume: volume === null ? "" : String(volume),
          status: status ?? "active",
        },
        categoryId,
      });
    }
  }

  // 已存在的产品代码按「重复跳过」处理，不阻断其余行
  if (valid.length > 0) {
    const existing = await client.query<{ code: string }>(
      "select code from products where tenant_id = $1 and code = any($2::text[])",
      [tenantId, valid.map((row) => row.values.code)],
    );
    const taken = new Set(existing.rows.map((row) => row.code));
    if (taken.size > 0) {
      const rowByLine = new Map(rows.map((row) => [row.line, row]));
      for (const entry of valid) {
        if (!taken.has(entry.values.code)) {
          continue;
        }
        const target = rowByLine.get(entry.line);
        if (target) {
          target.status = "conflict";
          target.conflict = { field: "code" };
        }
      }
      const kept = valid.filter((entry) => !taken.has(entry.values.code));
      valid.length = 0;
      valid.push(...kept);
    }
  }

  return { rows, valid };
}

function summarizeImport(rows: ProductImportRowResult[]): ProductImportPreview {
  const ok = rows.filter((row) => row.status === "ok").length;
  const conflict = rows.filter((row) => row.status === "conflict").length;
  return {
    rows,
    summary: { total: rows.length, ok, error: rows.length - ok - conflict, conflict },
  };
}

export async function previewProductImport(input: { csv: string }): Promise<ProductImportPreviewResult> {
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
      const analysis = await analyzeProductImport(client, importCsvText(input.csv), context.tenantId);
      return summarizeImport(analysis.rows);
    });

    return { ok: true, preview };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

export async function commitProductImport(input: { csv: string }): Promise<ProductImportCommitResult> {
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
      const departmentId = context.activeDepartmentId;
      if (!departmentId) {
        throw new Error("当前账号没有有效任用，无法导入");
      }
      await requireContextPermission(client, context, "trade:product_write", {
        kind: "department",
        id: departmentId,
        departmentId,
      });

      // 提交前重新校验，避免预览到确认之间新增了同代码产品
      const analysis = await analyzeProductImport(client, importCsvText(input.csv), context.tenantId);
      const skipped = analysis.rows.filter((row) => row.status === "conflict").length;
      if (analysis.valid.length === 0) {
        if (skipped === 0) {
          throw new Error("没有可导入的行，请先修正错误");
        }
        return { preview: summarizeImport(analysis.rows), imported: 0, skipped };
      }

      const pending = analysis.valid;
      const CHUNK = 200;
      let imported = 0;
      for (let start = 0; start < pending.length; start += CHUNK) {
        const slice = pending.slice(start, start + CHUNK);
        const params: unknown[] = [];
        const tuples = slice.map((row, index) => {
          const base = index * 20;
          const p = (offset: number) => `$${base + offset}`;
          params.push(
            context.tenantId,
            departmentId,
            row.categoryId,
            row.values.code,
            row.values.name,
            row.values.spec || null,
            row.values.unit || null,
            row.values.packaging || null,
            row.values.packUnit || null,
            row.values.packQty || null,
            row.values.refPrice || null,
            row.values.currency,
            row.values.weight || null,
            row.values.cartonGross || null,
            row.values.volume || null,
            row.values.hsCode || null,
            row.values.description || null,
            row.values.remark || null,
            row.values.status,
            context.userId,
          );
          return `(${p(1)}, ${p(2)}, ${p(3)}, ${p(4)}, ${p(5)}, ${p(6)}, ${p(7)}, ${p(8)}, ${p(9)}, ${p(10)}, ${p(11)}, ${p(12)}, ${p(13)}, ${p(14)}, ${p(15)}, ${p(16)}, ${p(17)}, ${p(18)}, ${p(19)}, ${p(20)})`;
        });

        const inserted = await client.query<{ id: string; code: string; name: string }>(
          `insert into products (
             tenant_id, department_id, category_id, code, name, spec_cn,
             unit, packaging, pack_unit, pack_qty, ref_price, currency,
             weight, carton_gross, volume, hs_code, description, remark,
             status, created_by
           ) values ${tuples.join(", ")}
           returning id, code, name`,
          params,
        );
        if (inserted.rowCount !== slice.length) {
          throw new Error("导入写入失败");
        }
        imported += inserted.rowCount ?? 0;

        for (const row of inserted.rows) {
          await auditInTx(client, context, {
            actorUserId: context.userId,
            departmentId,
            action: "trade.product.imported",
            targetType: "product",
            targetId: row.id,
            payload: { code: row.code, name: row.name, batch_size: inserted.rows.length },
          });
        }
      }

      return { preview: summarizeImport(analysis.rows), imported, skipped };
    });

    refresh();
    const skippedText = outcome.skipped > 0 ? `，跳过 ${outcome.skipped} 个重复代码` : "";
    return {
      ok: true,
      imported: outcome.imported,
      skipped: outcome.skipped,
      preview: outcome.preview,
      message:
        outcome.imported > 0
          ? `已导入 ${outcome.imported} 个产品${skippedText}`
          : "未导入任何产品，重复代码已全部跳过",
    };
  } catch (error) {
    return { ok: false, message: uniqueMessage(error, "产品代码已存在，请检查后重试") };
  }
}

// ---------------------------------------------------------------------------
// 产品类别
// ---------------------------------------------------------------------------

export interface CategoryInput {
  id?: string;
  code: string;
  name: string;
  shortCode: string;
  parentId: string;
}

async function requireCategoryWrite(client: PoolClient, context: UserContext): Promise<string> {
  const departmentId = context.activeDepartmentId;
  if (!departmentId) {
    throw new Error("当前账号没有有效任用，无法维护产品类别");
  }
  await requireContextPermission(client, context, "trade:product_write", {
    kind: "product_category",
    departmentId,
  });
  return departmentId;
}

export async function saveCategory(input: CategoryInput): Promise<ProductActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const code = text(input.code, 40);
    const name = text(input.name, 120);
    const shortCode = text(input.shortCode, 40);
    const parentId = text(input.parentId, 64);
    const categoryId = text(input.id, 64);

    if (!code) {
      throw new Error("类别代码必填");
    }
    if (!name) {
      throw new Error("类别名称必填");
    }
    if (parentId && !UUID_PATTERN.test(parentId)) {
      throw new Error("上级类别格式不正确");
    }
    if (categoryId && !UUID_PATTERN.test(categoryId)) {
      throw new Error("类别标识格式不正确");
    }

    await withUserContext(context, async (client) => {
      const departmentId = await requireCategoryWrite(client, context);

      if (parentId) {
        const parent = await client.query(
          "select 1 from product_categories where id = $1 and tenant_id = $2",
          [parentId, context.tenantId],
        );
        if (!parent.rowCount) {
          throw new Error("上级类别不存在");
        }
      }

      if (categoryId) {
        if (parentId === categoryId) {
          throw new Error("上级类别不能是自己");
        }
        if (parentId) {
          const cycle = await client.query(
            `with recursive subtree as (
               select id from product_categories where id = $1 and tenant_id = $2
               union all
               select c.id from product_categories c join subtree s on c.parent_id = s.id
             )
             select 1 from subtree where id = $3 limit 1`,
            [categoryId, context.tenantId, parentId],
          );
          if (cycle.rowCount) {
            throw new Error("上级类别不能选择自己的下级");
          }
        }
        const updated = await client.query(
          `update product_categories
              set code = $1, name = $2, short_code = $3, parent_id = $4, updated_at = now()
            where id = $5 and tenant_id = $6`,
          [code, name, shortCode || null, parentId || null, categoryId, context.tenantId],
        );
        if (!updated.rowCount) {
          throw new Error("类别不存在或你无权修改");
        }
        await auditInTx(client, context, {
          actorUserId: context.userId,
          departmentId,
          action: "trade.product_category.updated",
          targetType: "product_category",
          targetId: categoryId,
          payload: { code, name, short_code: shortCode || null },
        });
      } else {
        const nextSort = await client.query<{ next: number }>(
          `select coalesce(max(sort), -1) + 1 as next
             from product_categories
            where tenant_id = $1
              and parent_id is not distinct from $2`,
          [context.tenantId, parentId || null],
        );
        const inserted = await client.query<{ id: string }>(
          `insert into product_categories (tenant_id, parent_id, code, name, short_code, sort, created_by)
           values ($1, $2, $3, $4, $5, $6, $7)
           returning id`,
          [
            context.tenantId,
            parentId || null,
            code,
            name,
            shortCode || null,
            nextSort.rows[0]?.next ?? 0,
            context.userId,
          ],
        );
        await auditInTx(client, context, {
          actorUserId: context.userId,
          departmentId,
          action: "trade.product_category.created",
          targetType: "product_category",
          targetId: inserted.rows[0]?.id ?? null,
          payload: { code, name, short_code: shortCode || null },
        });
      }
    });

    refresh();
    return { ok: true, message: categoryId ? "类别已保存" : "类别已新增" };
  } catch (error) {
    return { ok: false, message: uniqueMessage(error, "类别代码已存在，请更换后重试") };
  }
}

export async function deleteCategory(categoryId: string): Promise<ProductActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(categoryId, 64);
    if (!UUID_PATTERN.test(id)) {
      throw new Error("类别标识格式不正确");
    }

    await withUserContext(context, async (client) => {
      const departmentId = await requireCategoryWrite(client, context);
      const children = await client.query<{ total: number }>(
        "select count(*)::int as total from product_categories where parent_id = $1",
        [id],
      );
      if ((children.rows[0]?.total ?? 0) > 0) {
        throw new Error("该类别下还有子类别，不能删除");
      }
      const products = await client.query<{ total: number }>(
        "select count(*)::int as total from products where category_id = $1",
        [id],
      );
      if ((products.rows[0]?.total ?? 0) > 0) {
        throw new Error("该类别下还有产品，不能删除");
      }
      const removed = await client.query(
        "delete from product_categories where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      if (!removed.rowCount) {
        throw new Error("类别不存在或你无权删除");
      }
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: "trade.product_category.deleted",
        targetType: "product_category",
        targetId: id,
      });
    });

    refresh();
    return { ok: true, message: "类别已删除" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 与同级相邻类别交换排序，direction = up / down */
export async function moveCategory(
  categoryId: string,
  direction: "up" | "down",
): Promise<ProductActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const id = text(categoryId, 64);
    if (!UUID_PATTERN.test(id)) {
      throw new Error("类别标识格式不正确");
    }
    if (direction !== "up" && direction !== "down") {
      throw new Error("排序方向非法");
    }

    await withUserContext(context, async (client) => {
      const departmentId = await requireCategoryWrite(client, context);
      const current = await client.query<{ parent_id: string | null }>(
        "select parent_id from product_categories where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      if (!current.rowCount) {
        throw new Error("类别不存在或你无权修改");
      }
      const parentId = current.rows[0]?.parent_id ?? null;
      const siblings = await client.query<{ id: string }>(
        `select id
           from product_categories
          where tenant_id = $1
            and parent_id is not distinct from $2
          order by sort, created_at, id`,
        [context.tenantId, parentId],
      );
      const order = siblings.rows.map((row) => row.id);
      const index = order.indexOf(id);
      const target = direction === "up" ? index - 1 : index + 1;
      if (index < 0 || target < 0 || target >= order.length) {
        throw new Error("已经到头了");
      }
      [order[index], order[target]] = [order[target], order[index]];
      for (const [position, rowId] of order.entries()) {
        await client.query(
          "update product_categories set sort = $1, updated_at = now() where id = $2",
          [position, rowId],
        );
      }
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: "trade.product_category.reordered",
        targetType: "product_category",
        targetId: id,
        payload: { direction },
      });
    });

    refresh();
    return { ok: true, message: "排序已更新" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/**
 * 批量保存同级类别顺序：orderedIds 必须是该父级下的全部兄弟类别，
 * 保存后按数组顺序重写 sort，避免只调整部分行造成排序号冲突。
 */
export async function reorderCategories(
  parentId: string,
  orderedIds: string[],
): Promise<ProductActionResult> {
  try {
    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);
    const parent = text(parentId, 64);
    if (parent && !UUID_PATTERN.test(parent)) {
      throw new Error("上级类别格式不正确");
    }
    const ids = Array.from(
      new Set((Array.isArray(orderedIds) ? orderedIds : []).map((value) => text(value, 64)).filter(Boolean)),
    );
    if (ids.length === 0) {
      throw new Error("没有需要保存的排序");
    }
    if (ids.length > 500) {
      throw new Error("同类别的排序项过多");
    }
    for (const id of ids) {
      if (!UUID_PATTERN.test(id)) {
        throw new Error("类别标识格式不正确");
      }
    }

    await withUserContext(context, async (client) => {
      const departmentId = await requireCategoryWrite(client, context);
      const siblings = await client.query<{ id: string }>(
        `select id
           from product_categories
          where tenant_id = $1
            and parent_id is not distinct from $2`,
        [context.tenantId, parent || null],
      );
      const existing = new Set(siblings.rows.map((row) => row.id));
      if (existing.size !== ids.length || ids.some((id) => !existing.has(id))) {
        throw new Error("类别顺序已变化，请刷新后重试");
      }
      for (const [position, id] of ids.entries()) {
        await client.query(
          "update product_categories set sort = $1, updated_at = now() where id = $2 and tenant_id = $3",
          [position, id, context.tenantId],
        );
      }
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: "trade.product_category.reordered",
        targetType: "product_category",
        targetId: parent || null,
        payload: { count: ids.length, batch: true },
      });
    });

    refresh();
    return { ok: true, message: "类别排序已保存" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}
