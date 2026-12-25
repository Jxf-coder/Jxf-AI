import { auth } from "@/auth";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { PermissionDeniedError } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";
import { getObject } from "@/lib/storage/local";
import { isCompanySealKey } from "@/lib/storage/layout";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 读取企业抬头公章：合同打印/预览通过 `<img src="/api/crm/contracts/letterhead-seal?key=...">` 渲染。
 * - 需要登录，且具备合同读取权限；
 * - key 必须落在当前租户的 company-seals 目录下，否则一律 404，避免探测他人文件。
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const key = (url.searchParams.get("key") ?? "").trim();
  if (!key) {
    return new Response("Not Found", { status: 404 });
  }

  const session = await auth();
  if (!session?.user?.id) {
    return new Response("Unauthorized", { status: 401 });
  }

  const context = await resolveUserContext(session.user.id);
  if (!context.accessLevel) {
    return new Response("Forbidden", { status: 403 });
  }

  if (!isCompanySealKey(key, context.tenantId)) {
    return new Response("Not Found", { status: 404 });
  }

  try {
    await withUserContext(context, async (client) => {
      await requireContextPermission(client, context, "trade:contract_read", {
        kind: "department",
        id: context.activeDepartmentId ?? undefined,
        departmentId: context.activeDepartmentId ?? null,
      });
    });
  } catch (error) {
    if (error instanceof PermissionDeniedError) {
      return new Response("Not Found", { status: 404 });
    }
    throw error;
  }

  let object: { body: Uint8Array; contentType: string };
  try {
    object = await getObject(key);
  } catch {
    return new Response("Not Found", { status: 404 });
  }

  const copy = new Uint8Array(object.body.byteLength);
  copy.set(object.body);

  return new Response(new Blob([copy.buffer], { type: object.contentType }), {
    headers: {
      "content-type": object.contentType,
      "content-length": String(object.body.byteLength),
      "cache-control": "private, max-age=300",
    },
  });
}
