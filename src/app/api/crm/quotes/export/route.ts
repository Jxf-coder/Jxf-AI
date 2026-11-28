import { auth } from "@/auth";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";
import { PermissionDeniedError } from "@/lib/permissions/guard";
import { resolveContextPermissions } from "@/lib/permissions/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUS_VALUES = new Set([
  "draft",
  "sent",
  "accepted",
  "rejected",
  "expired",
  "converted",
  "archived",
]);
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ROWS = 50_000;

function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

function csvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  // 防止 Excel 公式注入：以公式符号开头的文本前置单引号
  const safe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

function toCsv(header: string[], rows: unknown[][]): string {
  return [header.map(csvCell).join(","), ...rows.map((row) => row.map(csvCell).join(","))].join("\r\n");
}

/** 导出报价列表或明细查询结果（trade:export），跟随 RLS 可见范围 */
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
  const mode = url.searchParams.get("mode") === "items" ? "items" : "quotes";
  const statusRaw = url.searchParams.get("status")?.trim() ?? "";
  const status = STATUS_VALUES.has(statusRaw) ? statusRaw : "";
  const q = url.searchParams.get("q")?.trim().slice(0, 60) ?? "";
  const account = url.searchParams.get("account")?.trim().slice(0, 120) ?? "";
  const product = url.searchParams.get("product")?.trim().slice(0, 80) ?? "";
  const dateFromRaw = url.searchParams.get("dateFrom")?.trim() ?? "";
  const dateToRaw = url.searchParams.get("dateTo")?.trim() ?? "";
  // 与合同导出一致：非法日期直接忽略，避免把 PG 类型错误当成权限错误返回
  const dateFrom = DATE_PATTERN.test(dateFromRaw) ? dateFromRaw : "";
  const dateTo = DATE_PATTERN.test(dateToRaw) ? dateToRaw : "";

  try {
    const csv = await withUserContext(context, async (client) => {
      const permissions = await resolveContextPermissions(client, context);
      if (!permissions.grants.has("trade:quote_read") || !permissions.grants.has("trade:export")) {
        throw new PermissionDeniedError({
          allowed: false,
          reason: "当前账号没有导出报价的权限",
          missingKey: "trade:export",
        });
      }

      const values: unknown[] = [context.tenantId];
      const conditions: string[] = ["q.tenant_id = $1"];
      if (status) {
        values.push(status);
        conditions.push(`q.status = $${values.length}`);
      }
      if (q) {
        values.push(likePattern(q));
        const key = `$${values.length}`;
        // 明细导出与「报价明细查询」页同口径：单号 / 客户 / 产品代码 / 中文品名；
        // 列表模式没有 quote_items 连接，退化为单号 / 客户 / 客户询价单
        conditions.push(
          mode === "items"
            ? `(q.code ilike ${key} or coalesce(a.name, '') ilike ${key}
                or coalesce(i.product_code, '') ilike ${key} or coalesce(i.name_cn, '') ilike ${key})`
            : `(q.code ilike ${key} or coalesce(a.name, '') ilike ${key}
                or coalesce(q.inquiry_ref, '') ilike ${key})`,
        );
      }
      if (account) {
        values.push(likePattern(account));
        conditions.push(`coalesce(a.name, '') ilike $${values.length}`);
      }
      if (product) {
        values.push(likePattern(product));
        const key = `$${values.length}`;
        conditions.push(
          `(coalesce(i.product_code, '') ilike ${key} or coalesce(i.name_cn, '') ilike ${key}
            or coalesce(i.customer_sku, '') ilike ${key})`,
        );
      }
      if (dateFrom) {
        values.push(dateFrom);
        conditions.push(`q.quote_date >= $${values.length}::date`);
      }
      if (dateTo) {
        values.push(dateTo);
        conditions.push(`q.quote_date <= $${values.length}::date`);
      }
      const where = conditions.join(" and ");

      if (mode === "items") {
        const rows = await client.query<{
          quote_code: string;
          quote_date: string;
          account_name: string | null;
          status: string;
          product_code: string | null;
          customer_sku: string | null;
          hs_code: string | null;
          name_cn: string | null;
          spec_cn: string | null;
          model: string | null;
          material: string | null;
          unit: string | null;
          unit_price: string;
          qty: string;
          amount: string;
          currency: string;
          remark: string | null;
        }>(
          `select q.code as quote_code, q.quote_date::text as quote_date, a.name as account_name,
                  q.status, i.product_code, i.customer_sku, i.hs_code, i.name_cn, i.spec_cn,
                  i.model, i.material, i.unit, i.unit_price::text as unit_price,
                  i.qty::text as qty, i.amount::text as amount, i.currency, i.remark
             from quote_items i
             join quotes q on q.id = i.quote_id
             left join crm_accounts a on a.id = q.account_id
            where ${where}
            order by q.quote_date desc, q.code desc, i.line_no
            limit ${MAX_ROWS}`,
          values,
        );
        return toCsv(
          [
            "报价单号",
            "报价日期",
            "客户",
            "状态",
            "产品代码",
            "客户货号",
            "海关代码",
            "中文品名",
            "中文规格",
            "型号",
            "材质",
            "单位",
            "单价",
            "数量",
            "金额",
            "币种",
            "备注",
          ],
          rows.rows.map((row) => [
            row.quote_code,
            row.quote_date,
            row.account_name,
            row.status,
            row.product_code,
            row.customer_sku,
            row.hs_code,
            row.name_cn,
            row.spec_cn,
            row.model,
            row.material,
            row.unit,
            row.unit_price,
            row.qty,
            row.amount,
            row.currency,
            row.remark,
          ]),
        );
      }

      const rows = await client.query<{
        code: string;
        quote_date: string;
        valid_until: string | null;
        account_name: string | null;
        status: string;
        confirmed_on: string | null;
        sales_name: string | null;
        total_amount: string;
        currency: string;
        revision_no: number;
        inquiry_ref: string | null;
        sent_to: string | null;
        contract_code: string | null;
      }>(
        `select q.code, q.quote_date::text as quote_date, q.valid_until::text as valid_until,
                a.name as account_name, q.status, q.confirmed_on::text as confirmed_on,
                u.name as sales_name, q.total_amount::text as total_amount, q.currency,
                q.revision_no, q.inquiry_ref, q.sent_to, q.contract_code
           from quotes q
           left join crm_accounts a on a.id = q.account_id
           left join users u on u.id = q.sales_user_id
          where ${where}
          order by q.quote_date desc, q.code desc
          limit ${MAX_ROWS}`,
        values,
      );
      return toCsv(
        [
          "报价单号",
          "报价日期",
          "有效期",
          "客户",
          "状态",
          "客户确认日期",
          "业务员",
          "金额",
          "币种",
          "版本",
          "客户询价单",
          "发送收件人",
          "合同号",
        ],
        rows.rows.map((row) => [
          row.code,
          row.quote_date,
          row.valid_until,
          row.account_name,
          row.status,
          row.confirmed_on,
          row.sales_name,
          row.total_amount,
          row.currency,
          `V${row.revision_no}`,
          row.inquiry_ref,
          row.sent_to,
          row.contract_code,
        ]),
      );
    });

    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    return new Response(`\uFEFF${csv}`, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="quotes-${mode}-${stamp}.csv"`,
        "cache-control": "private, no-store",
      },
    });
  } catch (error) {
    if (error instanceof PermissionDeniedError) {
      return Response.json({ ok: false, error: error.message }, { status: 403 });
    }
    // 内部错误统一记日志并返回通用文案，避免把数据库/渲染细节回显给浏览器
    log("error", "quote_export_failed", { error: errorMessage(error) });
    return Response.json({ ok: false, error: "导出失败，请稍后重试" }, { status: 500 });
  }
}
