import { auth } from "@/auth";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";
import { getObject } from "@/lib/storage/local";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 产品图片：RLS 先判定产品是否可见，越权与不存在统一 404，
 * 避免通过图片 id 探测其他部门的产品。
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) {
    return new Response("未登录", { status: 401 });
  }

  const { id } = await params;
  const context = await resolveUserContext(session.user.id);

  try {
    const target = await withUserContext(context, async (client) => {
      const { rows } = await client.query<{
        image_key: string | null;
        image_mime: string | null;
        image_name: string | null;
      }>(
        `select image_key, image_mime, image_name
           from products
          where id = $1 and tenant_id = $2`,
        [id, context.tenantId],
      );
      return rows[0] ?? null;
    });

    if (!target?.image_key) {
      return new Response("没有产品图片", { status: 404 });
    }

    const object = await getObject(target.image_key);
    return new Response(Buffer.from(object.body), {
      headers: {
        "content-type": target.image_mime || object.contentType || "application/octet-stream",
        "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(
          target.image_name || "product",
        )}`,
        "x-content-type-options": "nosniff",
        "cache-control": "private, max-age=60",
      },
    });
  } catch (error) {
    log("warn", "product_image_failed", { error: errorMessage(error) });
    return new Response("没有产品图片", { status: 404 });
  }
}
