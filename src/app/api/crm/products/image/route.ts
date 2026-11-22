import { revalidatePath } from "next/cache";

import { auth } from "@/auth";
import { auditInTx } from "@/lib/audit";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { PermissionDeniedError, toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";
import { deleteObject, putObject, uploadKey } from "@/lib/storage/local";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MIME_EXTENSION: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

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
  const file = form.get("file");
  if (!productId) {
    return Response.json({ ok: false, error: "缺少产品标识" }, { status: 400 });
  }
  if (!(file instanceof File) || file.size === 0) {
    return Response.json({ ok: false, error: "请选择要上传的图片" }, { status: 400 });
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return Response.json({ ok: false, error: "图片不超过 5 MB" }, { status: 413 });
  }
  const extension = MIME_EXTENSION[file.type];
  if (!extension) {
    return Response.json({ ok: false, error: "仅支持 PNG / JPG / WEBP / GIF" }, { status: 415 });
  }
  const upload = file;
  const name = (upload.name.trim() || `product.${extension}`).slice(0, 160);
  const bytes = new Uint8Array(await upload.arrayBuffer());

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

      const key = uploadKey({
        department: product.department_id,
        role: productId,
        folder: "image",
        filename: `${Date.now()}-${name}`,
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

  const productId = new URL(request.url).searchParams.get("productId")?.trim() ?? "";
  if (!productId) {
    return Response.json({ ok: false, error: "缺少产品标识" }, { status: 400 });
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
    return Response.json({ ok: false, error: toPermissionMessage(error) }, { status: 400 });
  }
}
