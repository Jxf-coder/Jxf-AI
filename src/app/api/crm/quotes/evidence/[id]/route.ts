import { auth } from "@/auth";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { PermissionDeniedError } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";
import { getObject } from "@/lib/storage/local";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const INLINE_MIME = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "text/plain",
]);

/** 下载客户确认证据：RLS 之外再校验 trade:quote_read */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const session = await auth();
  if (!session?.user?.id) {
    return Response.json({ ok: false, error: "未登录" }, { status: 401 });
  }

  const context = await resolveUserContext(session.user.id);
  if (!context.accessLevel) {
    return Response.json({ ok: false, error: "没有有效任用" }, { status: 403 });
  }

  if (!UUID_PATTERN.test(id)) {
    return Response.json({ ok: false, error: "证据文件不存在或你无权查看" }, { status: 404 });
  }

  const evidence = await withUserContext(context, async (client) => {
    const result = await client.query<{
      file_name: string | null;
      file_mime: string | null;
      file_storage_key: string | null;
      quote_id: string;
      department_id: string;
      sales_user_id: string | null;
    }>(
      `select c.file_name, c.file_mime, c.file_storage_key,
              q.id as quote_id, q.department_id, q.sales_user_id
         from quote_confirmations c
         join quotes q on q.id = c.quote_id and q.tenant_id = c.tenant_id
        where c.id = $1 and c.tenant_id = $2`,
      [id, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }
    try {
      await requireContextPermission(client, context, "trade:quote_read", {
        kind: "quote",
        id: row.quote_id,
        departmentId: row.department_id,
        ownerUserId: row.sales_user_id,
      });
    } catch (error) {
      if (error instanceof PermissionDeniedError) {
        return null;
      }
      throw error;
    }
    return row;
  });

  if (!evidence?.file_storage_key) {
    return Response.json({ ok: false, error: "证据文件不存在或你无权查看" }, { status: 404 });
  }

  let object: { body: Uint8Array; contentType: string };
  try {
    object = await getObject(evidence.file_storage_key);
  } catch {
    return Response.json({ ok: false, error: "证据文件缺失，请联系管理员" }, { status: 410 });
  }

  const name = evidence.file_name?.trim() || "evidence";
  const mime = evidence.file_mime || object.contentType;
  const inline = INLINE_MIME.has(mime);
  const encoded = encodeURIComponent(name);
  const copy = new Uint8Array(object.body.byteLength);
  copy.set(object.body);

  return new Response(new Blob([copy.buffer], { type: mime }), {
    headers: {
      "content-type": mime,
      "content-length": String(object.body.byteLength),
      "content-disposition": `${inline ? "inline" : "attachment"}; filename="evidence"; filename*=UTF-8''${encoded}`,
      "cache-control": "private, no-store",
    },
  });
}
