"use server";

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
