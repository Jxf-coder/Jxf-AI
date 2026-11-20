import { auth } from "@/auth";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { readMailAttachment } from "@/lib/mail/attachments";
import { errorMessage, log } from "@/lib/logger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 签名图片：只能读取本人名下的签名（RLS 同源限制），
 * 其他人的签名 id 一律 404，避免泄露图片是否存在。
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
        image_storage_key: string | null;
        image_mime: string | null;
        image_name: string | null;
      }>(
        `select image_storage_key, image_mime, image_name
           from mail_signatures
          where id = $1 and tenant_id = $2 and user_id = $3`,
        [id, context.tenantId, context.userId],
      );
      return rows[0] ?? null;
    });

    if (!target?.image_storage_key) {
      return new Response("没有签名图片", { status: 404 });
    }

    const object = await readMailAttachment(target.image_storage_key);
    return new Response(Buffer.from(object.body), {
      headers: {
        "content-type": target.image_mime || object.contentType || "application/octet-stream",
        "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(
          target.image_name || "signature",
        )}`,
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
      },
    });
  } catch (error) {
    log("warn", "mail_signature_image_failed", { error: errorMessage(error) });
    return new Response("没有签名图片", { status: 404 });
  }
}
