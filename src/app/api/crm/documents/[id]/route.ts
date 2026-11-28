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

/** 下载 / 预览客户附件：RLS 之外再校验 crm:read */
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

  // 非法 id 与不存在统一 404，避免把 PG 类型错误暴露成 500
  if (!UUID_PATTERN.test(id)) {
    return Response.json({ ok: false, error: "附件不存在或你无权查看" }, { status: 404 });
  }

  const document = await withUserContext(context, async (client) => {
    const result = await client.query<{
      name: string;
      storage_key: string;
      mime: string | null;
      account_id: string;
      department_id: string | null;
      owner_user_id: string | null;
    }>(
      `select d.name, d.storage_key, d.mime,
              a.id as account_id, a.department_id, a.owner_user_id
         from crm_documents d
         join crm_accounts a on a.id = d.account_id and a.tenant_id = d.tenant_id
        where d.id = $1 and d.tenant_id = $2`,
      [id, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }
    try {
      await requireContextPermission(client, context, "crm:read", {
        kind: "account",
        id: row.account_id,
        departmentId: row.department_id,
        ownerUserId: row.owner_user_id,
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
    return Response.json({ ok: false, error: "附件不存在或你无权查看" }, { status: 404 });
  }

  let object: { body: Uint8Array; contentType: string };
  try {
    object = await getObject(document.storage_key);
  } catch {
    return Response.json({ ok: false, error: "附件文件缺失，请联系管理员" }, { status: 410 });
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
