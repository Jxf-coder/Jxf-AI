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

/** 下载合同相关文件：RLS 之外再校验 trade:contract_read，避免策略缺权限点时被越权下载 */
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
    return Response.json({ ok: false, error: "文件不存在或你无权查看" }, { status: 404 });
  }

  const document = await withUserContext(context, async (client) => {
    const result = await client.query<{
      name: string;
      storage_key: string;
      mime: string | null;
      contract_id: string;
      department_id: string;
      sales_user_id: string | null;
    }>(
      `select d.name, d.storage_key, d.mime, c.id as contract_id, c.department_id, c.sales_user_id
         from contract_documents d
         join contracts c on c.id = d.contract_id and c.tenant_id = d.tenant_id
        where d.id = $1 and d.tenant_id = $2`,
      [id, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }
    try {
      await requireContextPermission(client, context, "trade:contract_read", {
        kind: "contract",
        id: row.contract_id,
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

  if (!document) {
    return Response.json({ ok: false, error: "文件不存在或你无权查看" }, { status: 404 });
  }

  let object: { body: Uint8Array; contentType: string };
  try {
    object = await getObject(document.storage_key);
  } catch {
    return Response.json({ ok: false, error: "文件缺失，请联系管理员" }, { status: 410 });
  }

  const mime = document.mime || object.contentType;
  const inline = INLINE_MIME.has(mime);
  const encoded = encodeURIComponent(document.name);
  const copy = new Uint8Array(object.body.byteLength);
  copy.set(object.body);

  return new Response(new Blob([copy.buffer], { type: mime }), {
    headers: {
      "content-type": mime,
      "content-length": String(object.body.byteLength),
      "content-disposition": `${inline ? "inline" : "attachment"}; filename="document"; filename*=UTF-8''${encoded}`,
      "cache-control": "private, no-store",
    },
  });
}
