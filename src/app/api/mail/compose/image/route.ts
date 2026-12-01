import { createHash } from "node:crypto";

import { auth } from "@/auth";
import { resolveUserContext } from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";
import { putObject, uploadKey } from "@/lib/storage/local";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/**
 * 写邮件正文图片上传：落盘到 uploads/mail/<user>/compose-images/。
 * 返回站内相对地址，编辑器直接插入；发信时由 sendMailCore 转成 cid 内嵌，
 * 草稿只保存短地址，不会把大段 base64 写进数据库。
 */
export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return Response.json({ ok: false, message: "未登录" }, { status: 401 });
  }
  const context = await resolveUserContext(session.user.id);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ ok: false, message: "请求格式不正确（需要 multipart/form-data）" }, { status: 400 });
  }

  const file = form.get("image");
  if (!(file instanceof File) || file.size === 0) {
    return Response.json({ ok: false, message: "没有收到图片文件" }, { status: 400 });
  }
  if (!IMAGE_MIME.has(file.type)) {
    return Response.json({ ok: false, message: "只支持 PNG、JPG、GIF、WEBP 图片" }, { status: 415 });
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return Response.json({ ok: false, message: "图片不能超过 5MB" }, { status: 413 });
  }

  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const key = uploadKey({
      department: "mail",
      role: context.userId,
      folder: "compose-images",
      filename: `${sha256.slice(0, 12)}-${file.name}`,
    });
    await putObject(key, bytes);
    return Response.json({ ok: true, url: `/${key}` });
  } catch (error) {
    log("error", "mail_compose_image_upload_failed", {
      user_id: context.userId,
      error: errorMessage(error),
    });
    return Response.json({ ok: false, message: "图片上传失败，请稍后重试" }, { status: 500 });
  }
}
