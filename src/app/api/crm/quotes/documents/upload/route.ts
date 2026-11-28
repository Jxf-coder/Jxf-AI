import { revalidatePath } from "next/cache";

import { auth } from "@/auth";
import { auditInTx } from "@/lib/audit";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { PermissionDeniedError, toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";
import { deleteObject, putObject } from "@/lib/storage/local";
import { quoteFileKey } from "@/lib/storage/layout";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;
const ALLOWED_EXTENSIONS = new Set([
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "csv",
  "txt",
  "md",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "eml",
  "msg",
  "zip",
]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** 上传报价相关文档：multipart/form-data（quoteId, file） */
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

  const quoteId = String(form.get("quoteId") ?? "").trim();
  const file = form.get("file");
  if (!UUID_PATTERN.test(quoteId)) {
    return Response.json({ ok: false, error: "缺少报价单标识" }, { status: 400 });
  }
  if (!(file instanceof File) || file.size === 0) {
    return Response.json({ ok: false, error: "请选择要上传的文件" }, { status: 400 });
  }
  if (file.size > MAX_DOCUMENT_BYTES) {
    return Response.json(
      { ok: false, error: "单个文档不超过 20 MB，请压缩后重试" },
      { status: 413 },
    );
  }
  const name = file.name.trim().slice(0, 200);
  if (!name) {
    return Response.json({ ok: false, error: "文件名不能为空" }, { status: 400 });
  }
  if (!ALLOWED_EXTENSIONS.has(extensionOf(name))) {
    return Response.json(
      { ok: false, error: "仅支持 PDF / Word / Excel / 文本 / 图片 / 邮件文件 / ZIP" },
      { status: 415 },
    );
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  let storageKey = "";

  try {
    await withUserContext(context, async (client) => {
      const quote = await client.query<{
        code: string;
        department_id: string;
        sales_user_id: string | null;
      }>(
        `select code, department_id, sales_user_id
           from quotes
          where id = $1 and tenant_id = $2`,
        [quoteId, context.tenantId],
      );
      const row = quote.rows[0];
      if (!row) {
        throw new Error("报价单不存在或你无权操作");
      }
      await requireContextPermission(client, context, "trade:quote_write", {
        kind: "quote",
        id: quoteId,
        departmentId: row.department_id,
        ownerUserId: row.sales_user_id,
      });

      storageKey = quoteFileKey({
        tenantId: context.tenantId,
        quoteId,
        kind: "documents",
        filename: name,
      });

      await client.query(
        `insert into quote_documents
           (tenant_id, quote_id, name, storage_key, mime, size_bytes, uploaded_by)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [
          context.tenantId,
          quoteId,
          name,
          storageKey,
          file.type || null,
          file.size,
          context.userId,
        ],
      );

      await putObject(storageKey, bytes);

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: row.department_id,
        action: "trade.quote.document_uploaded",
        targetType: "quote",
        targetId: quoteId,
        payload: { name, size: file.size, mime: file.type || null },
      });
    });
  } catch (error) {
    if (storageKey) {
      await deleteObject(storageKey);
    }
    if (error instanceof PermissionDeniedError) {
      return Response.json({ ok: false, error: error.message }, { status: 403 });
    }
    return Response.json({ ok: false, error: toPermissionMessage(error) }, { status: 400 });
  }

  revalidatePath("/crm/quotes");
  return Response.json({ ok: true, message: `已上传「${name}」` });
}
