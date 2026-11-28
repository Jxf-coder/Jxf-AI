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

const MAX_EVIDENCE_BYTES = 20 * 1024 * 1024;
const EVIDENCE_TYPES = new Set(["email", "signed", "chat", "file", "note"]);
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

/**
 * 登记客户确认证据并把报价从 sent 推进到 accepted。
 * 证据文件与数据库记录同事务：文件写入失败会回滚并清理磁盘。
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!UUID_PATTERN.test(id)) {
    return Response.json({ ok: false, error: "报价单标识格式不正确" }, { status: 400 });
  }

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

  const evidenceType = String(form.get("evidenceType") ?? "note").trim();
  if (!EVIDENCE_TYPES.has(evidenceType)) {
    return Response.json({ ok: false, error: "确认证据类型不正确" }, { status: 400 });
  }
  const note = String(form.get("note") ?? "").trim().slice(0, 2000);
  const rawFile = form.get("file");
  const file = rawFile instanceof File && rawFile.size > 0 ? rawFile : null;
  if (!note && !file) {
    return Response.json(
      { ok: false, error: "请填写确认说明或上传客户确认证据" },
      { status: 400 },
    );
  }
  if (file) {
    if (file.size > MAX_EVIDENCE_BYTES) {
      return Response.json({ ok: false, error: "单个证据文件不超过 20 MB" }, { status: 413 });
    }
    if (!ALLOWED_EXTENSIONS.has(extensionOf(file.name.trim()))) {
      return Response.json(
        { ok: false, error: "仅支持 PDF / Word / Excel / 文本 / 图片 / 邮件文件 / ZIP" },
        { status: 415 },
      );
    }
  }

  const fileBytes = file ? new Uint8Array(await file.arrayBuffer()) : null;
  const fileName = file?.name.trim().slice(0, 200) ?? "";
  let storageKey = "";

  try {
    const result = await withUserContext(context, async (client) => {
      const quote = await client.query<{
        code: string;
        status: string;
        department_id: string;
        sales_user_id: string | null;
      }>(
        `select code, status, department_id, sales_user_id
           from quotes
          where id = $1 and tenant_id = $2`,
        [id, context.tenantId],
      );
      const row = quote.rows[0];
      if (!row) {
        throw new Error("报价单不存在或你无权操作");
      }
      await requireContextPermission(client, context, "trade:quote_write", {
        kind: "quote",
        id,
        departmentId: row.department_id,
        ownerUserId: row.sales_user_id,
      });
      if (row.status !== "sent") {
        throw new Error("只有已发送的报价可以登记客户确认");
      }

      if (file && fileBytes) {
        storageKey = quoteFileKey({
          tenantId: context.tenantId,
          quoteId: id,
          kind: "evidence",
          filename: fileName,
        });
        await putObject(storageKey, fileBytes);
      }

      await client.query(
        `insert into quote_confirmations
           (tenant_id, quote_id, evidence_type, note, file_storage_key, file_name,
            file_mime, file_size_bytes, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          context.tenantId,
          id,
          evidenceType,
          note || null,
          storageKey || null,
          fileName || null,
          file?.type || null,
          file?.size ?? null,
          context.userId,
        ],
      );

      const updated = await client.query(
        `update quotes
            set status = 'accepted',
                accepted_at = now(),
                confirmed_on = current_date,
                updated_at = now()
          where id = $1 and tenant_id = $2 and status = 'sent'`,
        [id, context.tenantId],
      );
      if (!updated.rowCount) {
        throw new Error("报价状态已变化，请刷新后重试");
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: row.department_id,
        action: "trade.quote.accept",
        targetType: "quote",
        targetId: id,
        payload: {
          code: row.code,
          from: "sent",
          to: "accepted",
          evidenceType,
          noteLength: note.length,
          fileName: fileName || null,
          fileSize: file?.size ?? null,
        },
      });

      return { code: row.code };
    });

    revalidatePath("/crm/quotes");
    revalidatePath(`/crm/quotes/${id}/print`);
    return Response.json({ ok: true, message: `已登记客户确认：${result.code}` });
  } catch (error) {
    if (storageKey) {
      await deleteObject(storageKey);
    }
    if (error instanceof PermissionDeniedError) {
      return Response.json({ ok: false, error: error.message }, { status: 403 });
    }
    return Response.json({ ok: false, error: toPermissionMessage(error) }, { status: 400 });
  }
}
