import { revalidatePath } from "next/cache";

import { auth } from "@/auth";
import { auditInTx } from "@/lib/audit";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { PermissionDeniedError, toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";
import { deleteObject, putObject, uploadKey } from "@/lib/storage/local";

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

/** 上传合同相关文件：multipart/form-data（contractId, file） */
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

  const contractId = String(form.get("contractId") ?? "").trim();
  const kind = String(form.get("kind") ?? "").trim() === "signed" ? "signed" : "attachment";
  const file = form.get("file");
  if (!UUID_PATTERN.test(contractId)) {
    return Response.json({ ok: false, error: "缺少合同标识" }, { status: 400 });
  }
  if (!(file instanceof File) || file.size === 0) {
    return Response.json({ ok: false, error: "请选择要上传的文件" }, { status: 400 });
  }
  if (file.size > MAX_DOCUMENT_BYTES) {
    return Response.json(
      { ok: false, error: "单个文件不超过 20 MB，请压缩后重试" },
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
      const contract = await client.query<{
        code: string;
        department_id: string;
        sales_user_id: string | null;
        status: string;
      }>(
        `select code, department_id, sales_user_id, status
           from contracts
          where id = $1 and tenant_id = $2`,
        [contractId, context.tenantId],
      );
      const row = contract.rows[0];
      if (!row) {
        throw new Error("合同不存在或你无权操作");
      }
      await requireContextPermission(client, context, "trade:contract_write", {
        kind: "contract",
        id: contractId,
        departmentId: row.department_id,
        ownerUserId: row.sales_user_id,
      });
      if (kind === "signed" && row.status !== "approved" && row.status !== "signed") {
        throw new Error("只有已审批的合同可以上传签署件");
      }

      storageKey = uploadKey({
        department: "crm",
        role: row.code,
        folder: "contract-documents",
        filename: `${Date.now()}-${name}`,
      });

      await client.query(
        `insert into contract_documents
           (tenant_id, contract_id, name, storage_key, mime, size_bytes, uploaded_by, kind)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [context.tenantId, contractId, name, storageKey, file.type || null, file.size, context.userId, kind],
      );

      if (kind === "signed") {
        const signed = await client.query(
          `update contracts
              set status = 'signed',
                  signed_at = coalesce(signed_at, now()),
                  signed_by = $1,
                  updated_at = now()
            where id = $2 and tenant_id = $3 and status in ('approved', 'signed')`,
          [context.userId, contractId, context.tenantId],
        );
        if (!signed.rowCount) {
          throw new Error("合同状态已变化，请刷新后重试");
        }
      }

      await putObject(storageKey, bytes);

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: row.department_id,
        action: kind === "signed" ? "trade.contract.signed" : "trade.contract.document_uploaded",
        targetType: "contract",
        targetId: contractId,
        payload: { name, size: file.size, mime: file.type || null, kind },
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

  revalidatePath("/crm/contracts");
  return Response.json({
    ok: true,
    message: kind === "signed" ? `已上传签署件「${name}」，合同已锁定为已签署` : `已上传「${name}」`,
  });
}
