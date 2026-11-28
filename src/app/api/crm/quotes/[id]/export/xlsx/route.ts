import { auth } from "@/auth";
import {
  loadQuoteDocumentData,
  quoteDownloadDisposition,
  quoteXlsxFilename,
  renderQuoteXlsx,
} from "@/lib/crm/quote-document";
import { resolveUserContext } from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";
import { PermissionDeniedError } from "@/lib/permissions/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** 导出单张报价单 Excel：贸易单据只读，权限走 trade:quote_read */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) {
    return Response.json({ ok: false, error: "未登录" }, { status: 401 });
  }
  const context = await resolveUserContext(session.user.id);
  if (!context.accessLevel) {
    return Response.json({ ok: false, error: "没有有效任用" }, { status: 403 });
  }

  const { id } = await params;
  if (!UUID_PATTERN.test(id)) {
    return Response.json({ ok: false, error: "报价单标识格式不正确" }, { status: 400 });
  }

  try {
    const data = await loadQuoteDocumentData(context, id);
    if (!data) {
      return Response.json({ ok: false, error: "报价单不存在或你无权导出" }, { status: 404 });
    }
    const bytes = await renderQuoteXlsx(data);
    const filename = quoteXlsxFilename(data);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return new Response(new Blob([copy.buffer], { type: XLSX_MIME }), {
      headers: {
        "content-type": XLSX_MIME,
        "content-length": String(bytes.byteLength),
        "content-disposition": quoteDownloadDisposition(filename),
        "cache-control": "private, no-store",
      },
    });
  } catch (error) {
    if (error instanceof PermissionDeniedError) {
      return Response.json({ ok: false, error: error.message }, { status: 403 });
    }
    log("error", "quote_xlsx_export_failed", { error: errorMessage(error) });
    return Response.json({ ok: false, error: "导出 Excel 失败，请稍后重试" }, { status: 500 });
  }
}
