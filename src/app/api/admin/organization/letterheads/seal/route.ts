import { auth } from "@/auth";
import {
  LETTERHEAD_LOGO_MIME_EXTENSION,
  LETTERHEAD_SEAL_MAX_BYTES,
} from "@/lib/crm/letterheads";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { PermissionDeniedError, toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";
import { deleteObject, getObject, putObject } from "@/lib/storage/local";
import { companySealKey, isCompanySealKey } from "@/lib/storage/layout";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 企业抬头公章：读取 / 上传 / 删除，统一落在 uploads/<租户ID>/company-seals/ 下 */
async function requireOrganisationPermission(permission: "org:view" | "org:manage") {
  const session = await auth();
  if (!session?.user?.id) {
    return { error: Response.json({ ok: false, error: "未登录" }, { status: 401 }) };
  }
  const context = await resolveUserContext(session.user.id);
  if (!context.accessLevel) {
    return { error: Response.json({ ok: false, error: "没有有效任用" }, { status: 403 }) };
  }
  try {
    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, permission, {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId ?? null,
      });
    });
  } catch (error) {
    const denied = error instanceof PermissionDeniedError;
    return {
      error: Response.json(
        { ok: false, error: denied ? "无权限执行该操作" : toPermissionMessage(error) },
        { status: 403 },
      ),
    };
  }
  return { context };
}

export async function GET(request: Request) {
  const authorized = await requireOrganisationPermission("org:view");
  if ("error" in authorized) {
    return authorized.error;
  }
  const { context } = authorized;
  const key = new URL(request.url).searchParams.get("key")?.trim() ?? "";
  if (!key || !isCompanySealKey(key, context.tenantId)) {
    return new Response("没有该公章", { status: 404 });
  }
  try {
    const object = await getObject(key);
    return new Response(Buffer.from(object.body), {
      headers: {
        "content-type": object.contentType || "application/octet-stream",
        "x-content-type-options": "nosniff",
        "cache-control": "private, max-age=300",
      },
    });
  } catch {
    return new Response("没有该公章", { status: 404 });
  }
}

export async function POST(request: Request) {
  const authorized = await requireOrganisationPermission("org:manage");
  if ("error" in authorized) {
    return authorized.error;
  }
  const { context } = authorized;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ ok: false, error: "请求格式不正确（需要 multipart/form-data）" }, {
      status: 400,
    });
  }

  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return Response.json({ ok: false, error: "请选择要上传的公司公章" }, { status: 400 });
  }
  if (file.size > LETTERHEAD_SEAL_MAX_BYTES) {
    return Response.json({ ok: false, error: "公章不超过 2 MB" }, { status: 413 });
  }
  // pdf-lib 只支持 PNG / JPG，公章推荐透明底 PNG
  if (!["image/png", "image/jpeg"].includes(file.type)) {
    return Response.json({ ok: false, error: "公章仅支持 PNG / JPG" }, { status: 415 });
  }
  const extension = LETTERHEAD_LOGO_MIME_EXTENSION[file.type];

  const name = (file.name.trim() || `company-seal.${extension}`).slice(0, 160);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const key = companySealKey(context.tenantId, name);

  try {
    await putObject(key, bytes);
  } catch {
    await deleteObject(key).catch(() => undefined);
    return Response.json({ ok: false, error: "公章保存失败，请稍后重试" }, { status: 500 });
  }

  return Response.json({
    ok: true,
    seal: { key, mime: file.type, name, size: bytes.byteLength },
  });
}

export async function DELETE(request: Request) {
  const authorized = await requireOrganisationPermission("org:manage");
  if ("error" in authorized) {
    return authorized.error;
  }
  const { context } = authorized;
  const key = new URL(request.url).searchParams.get("key")?.trim() ?? "";
  if (!key || !isCompanySealKey(key, context.tenantId)) {
    return Response.json({ ok: false, error: "公章标识无效" }, { status: 400 });
  }
  await deleteObject(key).catch(() => undefined);
  return Response.json({ ok: true });
}
