import { auth } from "@/auth";
import { resolveUserContext } from "@/lib/db/user-context";
import { isUploadableFolder } from "@/lib/knowledge/folders";
import { formatFileSizeLimit, ingestUpload, maxFileBytes } from "@/lib/knowledge/ingest";
import { errorMessage, log } from "@/lib/logger";
import { PermissionDeniedError } from "@/lib/permissions/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 逐文件入库：multipart/form-data（file, runId?, goal?, path?, folder?, category?）。
 * 带 runId 时追加到同一批次；不带则新建一个批次并返回 runId。
 * folder 为 10 个标准目录的 key，category 为产品类别 id；落盘路径与数据库 key 都由服务端拼装。
 * 归属部门固定为当前任用部门，不再由前端选择。
 * 单文件同步解析，前端按顺序调用即可拿到逐文件进度。
 */
export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return Response.json({ ok: false, error: "未登录" }, { status: 401 });
  }

  const context = await resolveUserContext(session.user.id);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ ok: false, error: "请求格式不正确（需要 multipart/form-data）" }, { status: 400 });
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return Response.json({ ok: false, error: "没有收到文件" }, { status: 400 });
  }
  if (file.size === 0) {
    return Response.json({ ok: false, error: "文件为空" }, { status: 400 });
  }
  const limit = maxFileBytes();
  if (file.size > limit) {
    return Response.json(
      { ok: false, error: `${file.name} 超过 ${formatFileSizeLimit(limit)} 上限，请压缩或拆分后上传` },
      { status: 413 },
    );
  }

  const runId = String(form.get("runId") ?? "").trim() || undefined;
  // runId 直接进入 uuid 列比较：非法值先拒绝，避免把 PG 类型错误当成 500 回显
  if (runId && !UUID_PATTERN.test(runId)) {
    return Response.json({ ok: false, error: "入库批次标识格式不正确" }, { status: 400 });
  }
  const goal = String(form.get("goal") ?? "");
  const relativePath = String(form.get("path") ?? "").trim() || file.name;
  const folder = String(form.get("folder") ?? "").trim();
  const categoryId = String(form.get("category") ?? "").trim();

  try {
    const result = await ingestUpload(
      context,
      [
        {
          name: relativePath,
          mime: file.type,
          bytes: new Uint8Array(await file.arrayBuffer()),
        },
      ],
      goal,
      {
        runId,
        folderKey: isUploadableFolder(folder) ? folder : undefined,
        categoryId,
      },
    );

    return Response.json({
      ok: true,
      runId: result.runId,
      counts: result.counts,
      file: result.files[0] ?? null,
    });
  } catch (error) {
    if (error instanceof PermissionDeniedError) {
      return Response.json({ ok: false, error: error.message }, { status: 403 });
    }
    log("error", "knowledge_upload_one_failed", {
      user_id: context.userId,
      department_id: context.activeDepartmentId,
      file: relativePath,
      run_id: runId ?? null,
      error: errorMessage(error),
    });
    return Response.json(
      { ok: false, error: "入库失败，请稍后重试", runId: runId ?? null },
      { status: 500 },
    );
  }
}
