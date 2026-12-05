import { headers } from "next/headers";

import { Alert } from "@/components/ui/alert";
import { emptyState, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { crmCurrencyValue, crmDictionaryPairKey } from "@/lib/crm/dictionary";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { toMailSyncSummary } from "@/lib/mail/summary";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { ProductsClient, type ProductCategoryNode, type ProductFilters, type ProductRow } from "./ProductsClient";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

interface ProductQueryRow {
  id: string;
  code: string;
  name: string;
  name_cn: string | null;
  spec_cn: string | null;
  category_id: string | null;
  category_name: string | null;
  unit: string | null;
  packaging: string | null;
  pack_unit: string | null;
  pack_qty: string | null;
  ref_price: string | null;
  currency: string;
  weight: string | null;
  carton_gross: string | null;
  volume: string | null;
  hs_code: string | null;
  description: string | null;
  image_key: string | null;
  image_version: string;
  qr_payload: string | null;
  remark: string | null;
  status: string;
  updated_at: Date;
}

interface MailAccountQueryRow {
  id: string;
  email: string;
  display_name: string | null;
  can_send: boolean;
  can_manage: boolean;
  last_sync_at: Date | null;
  last_sync_summary: Record<string, unknown> | null;
}

function single(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

export default async function CrmProductsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const filters: ProductFilters = {
    q: single(raw.q),
    category: single(raw.category),
    status: single(raw.status),
  };
  const page = Math.max(1, Number.parseInt(single(raw.page), 10) || 1);

  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法查看产品。</div>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);

    const categories = await client.query<{
      id: string;
      parent_id: string | null;
      code: string;
      name: string;
      sort: number;
    }>(
      `select id, parent_id, code, name, sort
         from product_categories
        where tenant_id = $1
        order by sort, code`,
      [context.tenantId],
    );

    const values: unknown[] = [context.tenantId];
    const conditions: string[] = ["p.tenant_id = $1"];

    if (filters.status === "active" || filters.status === "inactive") {
      values.push(filters.status);
      conditions.push(`p.status = $${values.length}`);
    }
    if (filters.q) {
      values.push(likePattern(filters.q));
      const key = `$${values.length}`;
      conditions.push(
        `(p.code ilike ${key}
          or p.name ilike ${key}
          or coalesce(p.name_cn, '') ilike ${key}
          or coalesce(p.spec_cn, '') ilike ${key}
          or coalesce(p.hs_code, '') ilike ${key}
          or coalesce(p.description, '') ilike ${key})`,
      );
    }

    let withSql = "";
    if (filters.category) {
      values.push(filters.category);
      withSql = `with recursive selected as (
        select id from product_categories where id = $${values.length} and tenant_id = $1
        union all
        select c.id from product_categories c join selected s on c.parent_id = s.id
      )`;
      conditions.push("p.category_id in (select id from selected)");
    }

    const fromSql = `from products p
      left join product_categories c on c.id = p.category_id
      where ${conditions.join(" and ")}`;

    const rows = await client.query<ProductQueryRow>(
      `${withSql}
       select p.id, p.code, p.name, p.name_cn, p.spec_cn, p.category_id,
              c.name as category_name, p.unit, p.packaging, p.pack_unit,
              p.pack_qty::text as pack_qty,
              p.ref_price::text as ref_price, p.currency,
              p.weight::text as weight, p.carton_gross::text as carton_gross,
              p.volume::text as volume, p.hs_code, p.description,
              p.image_key,
              coalesce(p.image_key, p.updated_at::text) as image_version,
              p.qr_payload, p.remark, p.status, p.updated_at
       ${fromSql}
       order by p.updated_at desc, p.code
       limit $${values.length + 1} offset $${values.length + 2}`,
      [...values, PAGE_SIZE, (page - 1) * PAGE_SIZE],
    );
    const total = await client.query<{ total: number }>(
      `${withSql} select count(*)::int as total ${fromSql}`,
      values,
    );

    // 产品页直接写邮件：取可见邮箱与客户下拉（同一事务内严格顺序 await）
    const mailAccounts = await client.query<MailAccountQueryRow>(
      `select a.id, a.email, a.display_name,
              (
                a.status = 'active'
                and (
                  a.owner_user_id = app.current_user_id()
                  or app.current_access_level() = 'L1'
                  or (app.current_access_level() = 'L2' and app.can_write(a.department_id))
                  or app.has_resource_capability('mail_account', a.id, 'send')
                )
              ) as can_send,
              app.can_manage_mail_account(a.id) as can_manage,
              a.last_sync_at, a.last_sync_summary
         from mail_accounts a
        where a.tenant_id = $1
        order by a.created_at`,
      [context.tenantId],
    );
    // 产品档案下拉取自 CRM 自定义选项（产品管理一组）
    const dictionaries = await client.query<{ dict_type: string; code: string; label: string }>(
      `select dict_type, code, label
         from trade_dictionaries
        where tenant_id = $1 and enabled
          and dict_type in ('product', 'product_name', 'product_spec', 'price_unit',
                            'packaging', 'pack_unit', 'currency', 'hs_code')
        order by dict_type, sort, code`,
      [context.tenantId],
    );
    const labels = (type: string) =>
      dictionaries.rows
        .filter((row) => row.dict_type === type)
        .map((row) => ({
          value: row.label,
          label: row.label,
          code: row.code,
          pairKey: crmDictionaryPairKey(row.dict_type, row.code),
        }));
    const currencyOptions = [
      ...new Map(
        dictionaries.rows
          .filter((row) => row.dict_type === "currency")
          .map((row) => {
            const value = crmCurrencyValue(row.label);
            return [value, { value, label: row.label }] as const;
          }),
      ).values(),
    ];

    return {
      categories: categories.rows,
      mailAccounts: mailAccounts.rows,
      rows: rows.rows,
      total: total.rows[0]?.total ?? 0,
      canRead: permissions.grants.has("trade:product_read"),
      canWrite: permissions.grants.has("trade:product_write"),
      canPrice: permissions.grants.has("trade:price_read"),
      canFloor: permissions.grants.has("trade:floor_price_read"),
      dictionaries: {
        product: labels("product"),
        productName: labels("product_name"),
        productSpec: labels("product_spec"),
        priceUnit: labels("price_unit"),
        packaging: labels("packaging"),
        packUnit: labels("pack_unit"),
        currency: currencyOptions,
        hsCode: labels("hs_code"),
      },
    };
  });

  if (!data.canRead) {
    return (
      <section className={pageWrap}>
        <Alert tone="warning">当前账号没有「查看产品」权限，无法查看产品档案。</Alert>
      </section>
    );
  }

  const categories: ProductCategoryNode[] = data.categories.map((row) => ({
    id: row.id,
    parentId: row.parent_id,
    code: row.code,
    name: row.name,
    sort: row.sort,
  }));

  const products: ProductRow[] = data.rows.map((row) => ({
    id: row.id,
    code: row.code,
    name: row.name,
    nameCn: row.name_cn ?? "",
    specCn: row.spec_cn ?? "",
    categoryId: row.category_id ?? "",
    categoryName: row.category_name ?? "",
    unit: row.unit ?? "",
    packaging: row.packaging ?? "",
    packUnit: row.pack_unit ?? "",
    packQty: row.pack_qty ?? "",
    refPrice: row.ref_price ?? "",
    currency: row.currency,
    weight: row.weight ?? "",
    cartonGross: row.carton_gross ?? "",
    volume: row.volume ?? "",
    hsCode: row.hs_code ?? "",
    description: row.description ?? "",
    hasImage: Boolean(row.image_key),
    imageVersion: row.image_version,
    qrPayload: row.qr_payload ?? "",
    remark: row.remark ?? "",
    status: row.status,
    updatedAt: row.updated_at.toISOString(),
  }));

  return (
    <ProductsClient
      products={products}
      categories={categories}
      filters={filters}
      total={data.total}
      page={page}
      pageSize={PAGE_SIZE}
      canWrite={data.canWrite}
      canPrice={data.canPrice}
      canFloor={data.canFloor}
      dictionaries={data.dictionaries}
      mailAccounts={data.mailAccounts.map((row) => ({
        id: row.id,
        email: row.email,
        displayName: row.display_name ?? row.email,
        canSend: row.can_send,
        canManage: row.can_manage,
        lastSyncAt: row.last_sync_at ? row.last_sync_at.toISOString() : null,
        lastSyncSummary: toMailSyncSummary(row.last_sync_summary),
      }))}
    />
  );
}
