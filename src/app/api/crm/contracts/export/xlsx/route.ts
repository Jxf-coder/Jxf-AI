import { auth } from "@/auth";
import {
  contractDownloadDisposition,
  contractXlsxFilename,
  loadContractDocumentData,
  renderContractXlsx,
} from "@/lib/crm/contract-document";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";
import { PermissionDeniedError } from "@/lib/permissions/guard";
import { resolveContextPermissions } from "@/lib/permissions/server";
import { buildZip } from "@/lib/storage/zip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_EXPORT = 200;
const SCOPES = new Set(["selected", "shipped", "all"]);

function stamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}

/**
 * 一键导出合同 Excel：按与预览同版式的 XLSX 生成（审批通过的合同含公章），
 * 单份直接下载 xlsx，多份打包为 zip；权限走 trade:contract_read + trade:export。
 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return Response.json({ ok: false, error: "未登录" }, { status: 401 });
  }
  const context = await resolveUserContext(session.user.id);
  if (!context.accessLevel) {
    return Response.json({ ok: false, error: "没有有效任用" }, { status: 403 });
  }

  const url = new URL(request.url);
  const scopeRaw = url.searchParams.get("scope")?.trim() ?? "all";
  const scope = SCOPES.has(scopeRaw) ? scopeRaw : "all";
  const rawIds = (url.searchParams.get("ids") ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const ids = Array.from(new Set(rawIds.filter((item) => UUID_PATTERN.test(item))));

  if (scope === "selected" && ids.length === 0) {
    return Response.json({ ok: false, error: "请先勾选要导出的合同" }, { status: 400 });
  }
  if (ids.length > MAX_EXPORT) {
    return Response.json({ ok: false, error: `单次最多导出 ${MAX_EXPORT} 份合同` }, { status: 400 });
  }

  try {
    const targetIds = await withUserContext(context, async (client) => {
      const permissions = await resolveContextPermissions(client, context);
      if (!permissions.grants.has("trade:contract_read") || !permissions.grants.has("trade:export")) {
        throw new PermissionDeniedError({
          allowed: false,
          reason: "当前账号没有导出合同的权限",
          missingKey: "trade:export",
        });
      }

      if (scope === "selected") {
        const result = await client.query<{ id: string }>(
          `select id from contracts
            where tenant_id = $1 and id = any($2::uuid[])
            order by contract_date desc, code desc`,
          [context.tenantId, ids],
        );
        return result.rows.map((row) => row.id);
      }

      const condition =
        scope === "shipped"
          ? ` and exists (
                select 1 from contract_shipments s
                 where s.contract_id = c.id and s.tenant_id = c.tenant_id
              )`
          : "";
      const result = await client.query<{ id: string }>(
        `select c.id from contracts c
          where c.tenant_id = $1${condition}
          order by c.contract_date desc, c.code desc
          limit $2`,
        [context.tenantId, MAX_EXPORT + 1],
      );
      return result.rows.map((row) => row.id);
    });

    if (targetIds.length === 0) {
      return Response.json({ ok: false, error: "没有可导出的合同" }, { status: 400 });
    }
    if (targetIds.length > MAX_EXPORT) {
      return Response.json(
        { ok: false, error: `单次最多导出 ${MAX_EXPORT} 份合同，请筛选或分批导出` },
        { status: 400 },
      );
    }

    const files: Array<{ name: string; data: Uint8Array }> = [];
    for (const id of targetIds) {
      const data = await loadContractDocumentData(context, id);
      if (!data) {
        continue;
      }
      files.push({ name: contractXlsxFilename(data), data: await renderContractXlsx(data) });
    }
    if (files.length === 0) {
      return Response.json({ ok: false, error: "没有可导出的合同" }, { status: 404 });
    }

    if (files.length === 1) {
      const single = files[0];
      const copy = new Uint8Array(single.data.byteLength);
      copy.set(single.data);
      return new Response(new Blob([copy.buffer], { type: XLSX_MIME }), {
        headers: {
          "content-type": XLSX_MIME,
          "content-length": String(single.data.byteLength),
          "content-disposition": contractDownloadDisposition(single.name),
          "cache-control": "private, no-store",
        },
      });
    }

    const zip = buildZip(files);
    const copy = new Uint8Array(zip.byteLength);
    copy.set(zip);
    return new Response(new Blob([copy.buffer], { type: "application/zip" }), {
      headers: {
        "content-type": "application/zip",
        "content-length": String(zip.byteLength),
        "content-disposition": contractDownloadDisposition(`合同导出-${stamp()}.zip`),
        "cache-control": "private, no-store",
      },
    });
  } catch (error) {
    if (error instanceof PermissionDeniedError) {
      return Response.json({ ok: false, error: error.message }, { status: 403 });
    }
    log("error", "contract_bulk_xlsx_export_failed", { error: errorMessage(error), scope });
    return Response.json({ ok: false, error: "导出 Excel 失败，请稍后重试" }, { status: 500 });
  }
}
