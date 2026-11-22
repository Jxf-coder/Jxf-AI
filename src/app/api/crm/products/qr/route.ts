import QRCode from "qrcode";

import { auth } from "@/auth";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_PAYLOAD_LENGTH = 500;
const DEFAULT_SIZE = 240;

/**
 * 生成产品二维码图形（SVG）。
 * 二维码内容由前端传入，仅要求登录 + trade:product_read，
 * 避免未授权账号借接口批量生成任意内容。
 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return new Response("未登录", { status: 401 });
  }
  const context = await resolveUserContext(session.user.id);
  if (!context.accessLevel) {
    return new Response("没有有效任用", { status: 403 });
  }

  const url = new URL(request.url);
  const payload = (url.searchParams.get("payload") ?? "").trim();
  if (!payload) {
    return new Response("缺少二维码内容", { status: 400 });
  }
  if (payload.length > MAX_PAYLOAD_LENGTH) {
    return new Response(`二维码内容不超过 ${MAX_PAYLOAD_LENGTH} 个字符`, { status: 400 });
  }
  const requestedSize = Number.parseInt(url.searchParams.get("size") ?? "", 10);
  const width = Number.isFinite(requestedSize)
    ? Math.min(Math.max(requestedSize, 120), 480)
    : DEFAULT_SIZE;

  const permissions = await withUserContext(context, (client) =>
    resolveContextPermissions(client, context),
  );
  if (!permissions.grants.has("trade:product_read")) {
    return new Response("没有查看产品的权限", { status: 403 });
  }

  let svg: string;
  try {
    svg = await QRCode.toString(payload, {
      type: "svg",
      margin: 1,
      width,
      errorCorrectionLevel: "M",
      color: { dark: "#18181b", light: "#ffffff" },
    });
  } catch {
    return new Response("二维码内容无法编码，请缩短后重试", { status: 400 });
  }

  const download = url.searchParams.get("download") === "1";
  const filename = encodeURIComponent(`product-qr-${payload.slice(0, 24)}.svg`);
  return new Response(svg, {
    headers: {
      "content-type": "image/svg+xml; charset=utf-8",
      "cache-control": "private, max-age=300",
      "x-content-type-options": "nosniff",
      ...(download ? { "content-disposition": `attachment; filename*=UTF-8''${filename}` } : {}),
    },
  });
}
