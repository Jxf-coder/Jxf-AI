import { auth } from "@/auth";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { readMailAttachment } from "@/lib/mail/attachments";
import { errorMessage, log } from "@/lib/logger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 允许在浏览器内直接渲染的类型：只放常见位图与 PDF。
 * SVG 和 HTML 一律不下发 inline，避免附件内容在本站 origin 下执行脚本。
 */
const INLINE_SAFE_MIME = /^(image\/(png|jpeg|gif|webp)|application\/pdf)$/i;

/**
 * 邮件附件下载：先经 RLS 校验邮件可见性，再做 storage_key 路径穿越校验，
 * 越权与不存在统一返回 404，避免泄露附件是否存在。
 *
 * `?inline=1` 时对安全类型用 inline 展示（图片预览），其余仍强制下载。
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) {
    return new Response("未登录", { status: 401 });
  }

  const { id } = await params;
  const context = await resolveUserContext(session.user.id);

  try {
    const target = await withUserContext(context, async (client) => {
      const { rows } = await client.query<{
        filename: string;
        mime: string | null;
        storage_key: string;
      }>(
        `select at.filename, at.mime, at.storage_key
           from mail_attachments at
           join mail_messages m on m.id = at.message_id
           join mail_accounts a on a.id = m.account_id
          where at.id = $1 and at.tenant_id = $2`,
        [id, context.tenantId],
      );
      return rows[0] ?? null;
    });

    if (!target) {
      return new Response("附件不存在", { status: 404 });
    }

    const object = await readMailAttachment(target.storage_key);
    const mime = target.mime || object.contentType || "application/octet-stream";
    const inline =
      new URL(request.url).searchParams.get("inline") === "1" && INLINE_SAFE_MIME.test(mime);
    return new Response(Buffer.from(object.body), {
      headers: {
        "content-type": mime,
        "content-disposition": inline
          ? `inline; filename*=UTF-8''${encodeURIComponent(target.filename)}`
          : `attachment; filename*=UTF-8''${encodeURIComponent(target.filename)}`,
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
      },
    });
  } catch (error) {
    log("warn", "mail_attachment_download_failed", {
      attachment_id: id,
      error: errorMessage(error),
    });
    return new Response("附件不存在", { status: 404 });
  }
}
