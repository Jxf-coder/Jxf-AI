import { revalidatePath } from "next/cache";

import { auth } from "@/auth";
import { auditInTx } from "@/lib/audit";
import {
  PRODUCT_IMAGE_MAX_BYTES,
  PRODUCT_IMAGE_MIME_EXTENSION,
  isProductImageStagingKey,
  productImageStagingKey,
  productImageStagingPrefix,
} from "@/lib/crm/product-image";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { PermissionDeniedError, toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";
import { deleteObject, putObject } from "@/lib/storage/local";
import { productImageKey } from "@/lib/storage/layout";
import { scheduleStagingPurge } from "@/lib/storage/staging";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 上传产品图片：multipart/form-data（productId, file） */
export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return Response.json({ ok: false, error: "未登录" }, { status: 401 });
  }

  const context = await resolveUserContext(session.user.id);
  if (!context.accessLevel) {
    return Response.json({ ok: false, error: "没有有效任用" }, { status: 403 });
  }

  // 顺带清理超过 24 小时未绑定的暂存图片（进程内每小时最多一次，失败不影响本次上传）。
  // 只清理当前用户自己的暂存目录，并跳过数据库中仍被产品引用的 key。
  scheduleStagingPurge({
    tenantId: context.tenantId,
    userId: context.userId,
    loadProtectedKeys: async () => {
      const prefix = productImageStagingPrefix(context.tenantId, context.userId);
      return withUserContext(context, async (client) => {
        const { rows } = await client.query<{ image_key: string }>(
          `select image_key
             from products
            where tenant_id = $1 and image_key is not null and image_key like $2`,
          [context.tenantId, `${prefix}%`],
        );
        return rows.map((row) => row.image_key);
      });
    },
  });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json(
      { ok: false, error: "请求格式不正确（需要 multipart/form-data）" },
      { status: 400 },
    );
  }

  const productId = String(form.get("productId") ?? "").trim();
  if (productId && !UUID_PATTERN.test(productId)) {
    return Response.json({ ok: false, error: "产品标识格式不正确" }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return Response.json({ ok: false, error: "请选择要上传的图片" }, { status: 400 });
  }
  if (file.size > PRODUCT_IMAGE_MAX_BYTES) {
    return Response.json({ ok: false, error: "图片不超过 5 MB" }, { status: 413 });
  }
  const extension = PRODUCT_IMAGE_MIME_EXTENSION[file.type];
  if (!extension) {
    return Response.json({ ok: false, error: "仅支持 PNG / JPG / WEBP / GIF" }, { status: 415 });
  }
  const upload = file;
  const name = (upload.name.trim() || `product.${extension}`).slice(0, 160);
  const bytes = new Uint8Array(await upload.arrayBuffer());

  // 新产品还没有 productId：先把图片落到当前用户的暂存目录，返回 key 供保存时绑定
  if (!productId) {
    try {
      await withUserContext(context, async (client) => {
        await requireContextPermission(client, context, "trade:product_write", {
          kind: "department",
          id: context.activeDepartmentId ?? undefined,
          departmentId: context.activeDepartmentId,
        });
      });
      const key = productImageStagingKey(context.tenantId, context.userId, name);
      await putObject(key, bytes);
      return Response.json({
        ok: true,
        staging: { key, mime: upload.type, name, size: bytes.byteLength },
      });
    } catch (error) {
      return Response.json({ ok: false, error: toPermissionMessage(error) }, { status: 400 });
    }
  }

  try {
    const result = await withUserContext(context, async (client) => {
      const { rows } = await client.query<{
        department_id: string;
        image_key: string | null;
      }>(
        `select department_id, image_key
           from products
          where id = $1 and tenant_id = $2`,
        [productId, context.tenantId],
      );
      const product = rows[0];
      if (!product) {
        throw new Error("产品不存在或你无权操作");
      }

      await requireContextPermission(client, context, "trade:product_write", {
        kind: "product",
        id: productId,
        departmentId: product.department_id,
      });

      const key = productImageKey({
        departmentId: product.department_id,
        productId,
        filename: name,
      });

      await putObject(key, bytes);
      try {
        const updated = await client.query(
          `update products
              set image_key = $1, image_mime = $2, image_name = $3,
                  image_size = $4, updated_at = now()
            where id = $5 and tenant_id = $6`,
          [key, upload.type, name, bytes.byteLength, productId, context.tenantId],
        );
        if (!updated.rowCount) {
          throw new Error("产品不存在或你无权修改");
        }
      } catch (error) {
        await deleteObject(key).catch(() => undefined);
        throw error;
      }

      if (product.image_key && product.image_key !== key) {
        await deleteObject(product.image_key).catch(() => undefined);
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: product.department_id,
        action: "trade.product.image_updated",
        targetType: "product",
        targetId: productId,
        payload: { mime: upload.type, size: bytes.byteLength },
      });

      return { key };
    });

    revalidatePath("/crm/products");
    revalidatePath("/crm/products/query");
    return Response.json({
      ok: true,
      url: `/api/crm/products/image/${productId}?v=${encodeURIComponent(result.key)}`,
    });
  } catch (error) {
    const denied = error instanceof PermissionDeniedError;
    return Response.json(
      { ok: false, error: toPermissionMessage(error) },
      { status: denied ? 403 : 400 },
    );
  }
}

/** 删除产品图片：只清空字段，文件由下一次上传覆盖时就地清理 */
export async function DELETE(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return Response.json({ ok: false, error: "未登录" }, { status: 401 });
  }
  const context = await resolveUserContext(session.user.id);
  if (!context.accessLevel) {
    return Response.json({ ok: false, error: "没有有效任用" }, { status: 403 });
  }

  const url = new URL(request.url);
  // 新产品取消/替换/关闭时清理个人暂存图片
  const stagingKey = url.searchParams.get("stagingKey")?.trim() ?? "";
  if (stagingKey) {
    if (!isProductImageStagingKey(stagingKey, context.tenantId, context.userId)) {
      return Response.json({ ok: false, error: "暂存图片标识无效" }, { status: 400 });
    }
    await deleteObject(stagingKey).catch(() => undefined);
    return Response.json({ ok: true });
  }

  const productId = url.searchParams.get("productId")?.trim() ?? "";
  if (!productId) {
    return Response.json({ ok: false, error: "缺少产品标识" }, { status: 400 });
  }
  if (!UUID_PATTERN.test(productId)) {
    return Response.json({ ok: false, error: "产品标识格式不正确" }, { status: 400 });
  }

  try {
    await withUserContext(context, async (client) => {
      const { rows } = await client.query<{ department_id: string; image_key: string | null }>(
        `select department_id, image_key
           from products
          where id = $1 and tenant_id = $2`,
        [productId, context.tenantId],
      );
      const product = rows[0];
      if (!product) {
        throw new Error("产品不存在或你无权操作");
      }
      await requireContextPermission(client, context, "trade:product_write", {
        kind: "product",
        id: productId,
        departmentId: product.department_id,
      });
      await client.query(
        `update products
            set image_key = null, image_mime = null, image_name = null,
                image_size = 0, updated_at = now()
          where id = $1 and tenant_id = $2`,
        [productId, context.tenantId],
      );
      if (product.image_key) {
        await deleteObject(product.image_key).catch(() => undefined);
      }
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: product.department_id,
        action: "trade.product.image_removed",
        targetType: "product",
        targetId: productId,
      });
    });

    revalidatePath("/crm/products");
    return Response.json({ ok: true });
  } catch (error) {
    const denied = error instanceof PermissionDeniedError;
    return Response.json(
      { ok: false, error: toPermissionMessage(error) },
      { status: denied ? 403 : 400 },
    );
  }
}
