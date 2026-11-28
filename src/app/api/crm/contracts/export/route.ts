import { auth } from "@/auth";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";
import { PermissionDeniedError } from "@/lib/permissions/guard";
import { resolveContextPermissions } from "@/lib/permissions/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUS_VALUES = new Set([
  "draft",
  "revising",
  "pending_approval",
  "approved",
  "approved_group",
  "rejected",
  "shipping",
  "completed",
  "cancelled",
  "archived",
]);
const EXECUTION_VALUES = new Set(["not_started", "partial", "completed"]);
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ROWS = 50_000;

function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

function csvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const safe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

function toCsv(header: string[], rows: unknown[][]): string {
  return [header.map(csvCell).join(","), ...rows.map((row) => row.map(csvCell).join(","))].join("\r\n");
}

/** 导出合同列表 / 合同明细 / 出货明细 / 销售明细（trade:export），跟随 RLS 可见范围 */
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
  const mode = ["items", "shipments", "sales"].includes(url.searchParams.get("mode") ?? "")
    ? (url.searchParams.get("mode") as "items" | "shipments" | "sales")
    : "contracts";
  const statusRaw = url.searchParams.get("status")?.trim() ?? "";
  const status = STATUS_VALUES.has(statusRaw) ? statusRaw : "";
  const executionRaw = url.searchParams.get("execution")?.trim() ?? "";
  const execution = EXECUTION_VALUES.has(executionRaw) ? executionRaw : "";
  const q = url.searchParams.get("q")?.trim().slice(0, 60) ?? "";
  const account = url.searchParams.get("account")?.trim().slice(0, 120) ?? "";
  const contractCode = url.searchParams.get("contractCode")?.trim().slice(0, 60) ?? "";
  const exporter = url.searchParams.get("exporter")?.trim().slice(0, 120) ?? "";
  // 合同查询页支持按币种筛选（c.currency），导出必须同口径
  const currency = url.searchParams.get("currency")?.trim().toUpperCase().slice(0, 3) ?? "";
  const product = url.searchParams.get("product")?.trim().slice(0, 80) ?? "";
  const hsCode = url.searchParams.get("hsCode")?.trim().slice(0, 40) ?? "";
  const dateFromRaw = url.searchParams.get("dateFrom")?.trim() ?? "";
  const dateToRaw = url.searchParams.get("dateTo")?.trim() ?? "";
  const dateFrom = DATE_PATTERN.test(dateFromRaw) ? dateFromRaw : "";
  const dateTo = DATE_PATTERN.test(dateToRaw) ? dateToRaw : "";
  // 各报表页额外支持的筛选维度，导出必须与页面口径一致，否则 CSV 会多出页面看不到的行
  const department = url.searchParams.get("department")?.trim().slice(0, 80) ?? "";
  const sales = url.searchParams.get("sales")?.trim().slice(0, 80) ?? "";
  const priceMin = url.searchParams.get("priceMin")?.trim() ?? "";
  const priceMax = url.searchParams.get("priceMax")?.trim() ?? "";
  const invoiceNo = url.searchParams.get("invoiceNo")?.trim().slice(0, 60) ?? "";
  const customerSku = url.searchParams.get("customerSku")?.trim().slice(0, 80) ?? "";
  const shipFromRaw = url.searchParams.get("shipFrom")?.trim() ?? "";
  const shipToRaw = url.searchParams.get("shipTo")?.trim() ?? "";
  const shipFrom = DATE_PATTERN.test(shipFromRaw) ? shipFromRaw : "";
  const shipTo = DATE_PATTERN.test(shipToRaw) ? shipToRaw : "";

  try {
    const csv = await withUserContext(context, async (client) => {
      const permissions = await resolveContextPermissions(client, context);
      if (!permissions.grants.has("trade:contract_read") || !permissions.grants.has("trade:export")) {
        throw new PermissionDeniedError({
          allowed: false,
          reason: "当前账号没有导出合同的权限",
          missingKey: "trade:export",
        });
      }

      const values: unknown[] = [context.tenantId];
      const conditions: string[] = ["c.tenant_id = $1"];
      if (status === "approved_group") {
        conditions.push("c.status in ('approved', 'shipping', 'completed')");
      } else if (status) {
        values.push(status);
        conditions.push(`c.status = $${values.length}`);
      }
      if (execution) {
        values.push(execution);
        conditions.push(`c.execution_status = $${values.length}`);
      }
      if (q) {
        values.push(likePattern(q));
        const key = `$${values.length}`;
        conditions.push(
          `(c.code ilike ${key} or coalesce(a.name, '') ilike ${key} or coalesce(c.quote_code, '') ilike ${key})`,
        );
      }
      if (account) {
        values.push(likePattern(account));
        conditions.push(`coalesce(a.name, '') ilike $${values.length}`);
      }
      if (contractCode) {
        values.push(likePattern(contractCode));
        conditions.push(`c.code ilike $${values.length}`);
      }
      if (exporter) {
        values.push(likePattern(exporter));
        conditions.push(`coalesce(c.exporter, '') ilike $${values.length}`);
      }
      if (currency) {
        values.push(currency);
        conditions.push(`c.currency = $${values.length}`);
      }
      if (product || hsCode) {
        const sub: string[] = ["ci.contract_id = c.id", "ci.tenant_id = c.tenant_id"];
        if (product) {
          values.push(likePattern(product));
          const key = `$${values.length}`;
          sub.push(`(coalesce(ci.product_code, '') ilike ${key} or coalesce(ci.name_cn, '') ilike ${key})`);
        }
        if (hsCode) {
          values.push(likePattern(hsCode));
          sub.push(`coalesce(ci.hs_code, '') ilike $${values.length}`);
        }
        conditions.push(`exists (select 1 from contract_items ci where ${sub.join(" and ")})`);
      }
      if (dateFrom) {
        values.push(dateFrom);
        conditions.push(`c.contract_date >= $${values.length}::date`);
      }
      if (dateTo) {
        values.push(dateTo);
        conditions.push(`c.contract_date <= $${values.length}::date`);
      }
      if (department) {
        values.push(likePattern(department));
        conditions.push(`coalesce(d.name, '') ilike $${values.length}`);
      }
      if (sales) {
        values.push(likePattern(sales));
        conditions.push(`coalesce(u.name, '') ilike $${values.length}`);
      }
      if (mode === "items") {
        const min = Number(priceMin);
        if (priceMin && Number.isFinite(min)) {
          values.push(min);
          conditions.push(`i.unit_price >= $${values.length}`);
        }
        const max = Number(priceMax);
        if (priceMax && Number.isFinite(max)) {
          values.push(max);
          conditions.push(`i.unit_price <= $${values.length}`);
        }
      }
      if (mode === "shipments" || mode === "sales") {
        if (invoiceNo) {
          values.push(likePattern(invoiceNo));
          conditions.push(`coalesce(s.invoice_no, '') ilike $${values.length}`);
        }
        if (customerSku) {
          values.push(likePattern(customerSku));
          conditions.push(`coalesce(i.customer_sku, '') ilike $${values.length}`);
        }
        if (shipFrom) {
          values.push(shipFrom);
          conditions.push(`s.ship_date >= $${values.length}::date`);
        }
        if (shipTo) {
          values.push(shipTo);
          conditions.push(`s.ship_date <= $${values.length}::date`);
        }
      }
      const where = conditions.join(" and ");

      if (mode === "items") {
        const rows = await client.query(
          `select c.code, c.contract_date::text as contract_date, a.name as account_name,
                  c.currency, i.product_code, i.customer_sku, i.hs_code, i.name_cn, i.name_en,
                  i.spec_cn, i.unit, i.unit_price::text as unit_price, i.qty::text as qty,
                  i.amount::text as amount, i.remark
             from contract_items i
             join contracts c on c.id = i.contract_id
             left join crm_accounts a on a.id = c.account_id
             left join users u on u.id = c.sales_user_id
             left join departments d on d.id = c.department_id
            where ${where}
            order by c.contract_date desc, c.code desc, i.line_no
            limit ${MAX_ROWS}`,
          values,
        );
        return toCsv(
          ["合同号", "签约日期", "客户", "币种", "产品代码", "客户货号", "海关代码", "中文品名", "英文品名", "中文规格", "单位", "单价", "数量", "金额", "备注"],
          rows.rows.map((row) => [
            row.code, row.contract_date, row.account_name, row.currency,
            row.product_code, row.customer_sku, row.hs_code, row.name_cn, row.name_en,
            row.spec_cn, row.unit, row.unit_price, row.qty, row.amount, row.remark,
          ]),
        );
      }

      if (mode === "shipments") {
        const rows = await client.query(
          `select s.invoice_no, s.ship_date::text as ship_date, c.code, a.name as account_name,
                  c.exporter, c.port_loading, c.port_destination, c.price_term,
                  i.product_code, i.name_cn, i.customer_sku,
                  si.qty::text as qty, si.amount::text as amount,
                  si.carton_20ft_single, si.carton_20ft_double, si.carton_20ft_bulk,
                  si.carton_net_weight::text as carton_net_weight,
                  si.carton_gross_weight::text as carton_gross_weight
             from contract_shipment_items si
             join contract_shipments s on s.id = si.shipment_id
             join contracts c on c.id = s.contract_id
             left join contract_items i on i.id = si.contract_item_id
             left join crm_accounts a on a.id = c.account_id
             left join users u on u.id = c.sales_user_id
             left join departments d on d.id = c.department_id
            where ${where}
            order by s.ship_date desc, c.code desc, i.line_no
            limit ${MAX_ROWS}`,
          values,
        );
        return toCsv(
          ["发票号", "出货日期", "合同号", "客户", "出口公司", "装运港", "目的港", "价格条款", "产品代码", "中文品名", "客户货号", "数量", "金额", "20'FT*1", "20'FT*2", "20'不打托", "单箱净重", "单箱毛重"],
          rows.rows.map((row) => [
            row.invoice_no, row.ship_date, row.code, row.account_name, row.exporter,
            row.port_loading, row.port_destination, row.price_term,
            row.product_code, row.name_cn, row.customer_sku, row.qty, row.amount,
            row.carton_20ft_single, row.carton_20ft_double, row.carton_20ft_bulk,
            row.carton_net_weight, row.carton_gross_weight,
          ]),
        );
      }

      if (mode === "sales") {
        const rows = await client.query(
          `select s.invoice_no, s.ship_date::text as ship_date, c.code, a.name as account_name,
                  i.product_code, i.customer_sku, i.name_cn, i.spec_cn, i.unit,
                  si.qty::text as qty, c.currency, i.unit_price::text as unit_price,
                  si.amount::text as amount
             from contract_shipment_items si
             join contract_shipments s on s.id = si.shipment_id
             join contracts c on c.id = s.contract_id
             left join contract_items i on i.id = si.contract_item_id
             left join crm_accounts a on a.id = c.account_id
             left join users u on u.id = c.sales_user_id
             left join departments d on d.id = c.department_id
            where ${where}
            order by s.ship_date desc, c.code desc, i.line_no
            limit ${MAX_ROWS}`,
          values,
        );
        return toCsv(
          ["发票号", "出货日期", "合同号", "客户", "产品代码", "客户货号", "中文品名", "中文规格", "单位", "数量", "币种", "单价", "金额"],
          rows.rows.map((row) => [
            row.invoice_no, row.ship_date, row.code, row.account_name, row.product_code,
            row.customer_sku, row.name_cn, row.spec_cn, row.unit, row.qty, row.currency,
            row.unit_price, row.amount,
          ]),
        );
      }

      const rows = await client.query(
        `select c.code, c.contract_date::text as contract_date, a.name as account_name,
                u.name as sales_name, c.currency, c.exporter, c.total_amount::text as total_amount,
                c.shipping_deadline, c.port_destination, c.status, c.execution_status,
                c.rejected_reason
           from contracts c
           left join crm_accounts a on a.id = c.account_id
           left join users u on u.id = c.sales_user_id
           left join departments d on d.id = c.department_id
          where ${where}
          order by c.contract_date desc, c.code desc
          limit ${MAX_ROWS}`,
        values,
      );
      return toCsv(
        ["合同号", "签约日期", "客户", "业务员", "币种", "出口公司", "金额", "装运期限", "目的口岸", "合同状态", "执行进度", "审批退回原因"],
        rows.rows.map((row) => [
          row.code, row.contract_date, row.account_name, row.sales_name, row.currency,
          row.exporter, row.total_amount, row.shipping_deadline, row.port_destination,
          row.status, row.execution_status, row.rejected_reason,
        ]),
      );
    });

    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    return new Response(`\uFEFF${csv}`, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="contracts-${mode}-${stamp}.csv"`,
        "cache-control": "private, no-store",
      },
    });
  } catch (error) {
    if (error instanceof PermissionDeniedError) {
      return Response.json({ ok: false, error: error.message }, { status: 403 });
    }
    // 内部错误统一记日志并返回通用文案，避免把数据库/渲染细节回显给浏览器
    log("error", "contract_export_failed", { error: errorMessage(error) });
    return Response.json({ ok: false, error: "导出失败，请稍后重试" }, { status: 500 });
  }
}
