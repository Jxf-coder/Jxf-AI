import { headers } from "next/headers";

import { Alert } from "@/components/ui/alert";
import { emptyState, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { ProductQueryClient, type ProductQueryFilters, type ProductQueryRow } from "./ProductQueryClient";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

interface ProductQueryDbRow {
  id: string;
  code: string;
  name: string;
  name_cn: string | null;
  spec_cn: string | null;
  category_name: string | null;
  unit: string | null;
  packaging: string | null;
  pack_unit: string | null;
  ref_price: string | null;
  currency: string;
  hs_code: string | null;
  description: string | null;
  image_key: string | null;
  image_version: string;
}

function single(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

export default async function CrmProductQueryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const filters: ProductQueryFilters = {
    name: single(raw.name),
    code: single(raw.code),
    spec: single(raw.spec),
    packaging: single(raw.packaging),
    priceMin: single(raw.priceMin),
    priceMax: single(raw.priceMax),
    category: single(raw.category),
    q: single(raw.q),
    hsCode: single(raw.hsCode),
    packUnit: single(raw.packUnit),
    unit: single(raw.unit),
    status: single(raw.status),
  };
  const page = Math.max(1, Number.parseInt(single(raw.page), 10) || 1);

  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法查询产品。</div>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const categories = await client.query<{ id: string; parent_id: string | null; code: string; name: string }>(
      `select id, parent_id, code, name
         from product_categories
        where tenant_id = $1
        order by sort, code`,
      [context.tenantId],
    );

    const permissions = await resolveContextPermissions(client, context);

    const values: unknown[] = [context.tenantId];
    const conditions: string[] = ["p.tenant_id = $1"];

    if (filters.name) {
      values.push(likePattern(filters.name));
      conditions.push(`(p.name ilike $${values.length} or coalesce(p.name_cn, '') ilike $${values.length})`);
    }
    if (filters.code) {
      values.push(likePattern(filters.code));
      conditions.push(`p.code ilike $${values.length}`);
    }
    if (filters.spec) {
      values.push(likePattern(filters.spec));
      conditions.push(`coalesce(p.spec_cn, '') ilike $${values.length}`);
    }
    if (filters.packaging) {
      values.push(likePattern(filters.packaging));
      conditions.push(`coalesce(p.packaging, '') ilike $${values.length}`);
    }
    if (filters.hsCode) {
      values.push(likePattern(filters.hsCode));
      conditions.push(`coalesce(p.hs_code, '') ilike $${values.length}`);
    }
    if (filters.packUnit) {
      values.push(likePattern(filters.packUnit));
      conditions.push(`coalesce(p.pack_unit, '') ilike $${values.length}`);
    }
    if (filters.unit) {
      values.push(likePattern(filters.unit));
      conditions.push(`coalesce(p.unit, '') ilike $${values.length}`);
    }
    if (filters.status === "active" || filters.status === "inactive") {
      values.push(filters.status);
      conditions.push(`p.status = $${values.length}`);
    }
    const priceMin = Number(filters.priceMin);
    if (filters.priceMin && Number.isFinite(priceMin)) {
      values.push(priceMin);
      conditions.push(`p.ref_price >= $${values.length}`);
    }
    const priceMax = Number(filters.priceMax);
    if (filters.priceMax && Number.isFinite(priceMax)) {
      values.push(priceMax);
      conditions.push(`p.ref_price <= $${values.length}`);
    }
    if (filters.q) {
      values.push(likePattern(filters.q));
      const key = `$${values.length}`;
      conditions.push(
        `(p.code ilike ${key}
          or p.name ilike ${key}
          or coalesce(p.name_cn, '') ilike ${key}
          or coalesce(p.spec_cn, '') ilike ${key}
          or coalesce(p.description, '') ilike ${key}
          or coalesce(p.hs_code, '') ilike ${key})`,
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

    const { rows } = await client.query<ProductQueryDbRow>(
      `${withSql}
       select p.id, p.code, p.name, p.name_cn, p.spec_cn,
              c.name as category_name, p.unit, p.packaging, p.pack_unit,
              p.ref_price::text as ref_price, p.currency,
              p.hs_code, p.description, p.image_key,
              coalesce(p.image_key, p.updated_at::text) as image_version
         from products p
         left join product_categories c on c.id = p.category_id
        where ${conditions.join(" and ")}
        order by p.code
        limit $${values.length + 1} offset $${values.length + 2}`,
      [...values, PAGE_SIZE, (page - 1) * PAGE_SIZE],
    );
    const total = await client.query<{ total: number }>(
      `${withSql} select count(*)::int as total
         from products p
        where ${conditions.join(" and ")}`,
      values,
    );

    return {
      rows,
      categories: categories.rows,
      total: total.rows[0]?.total ?? 0,
      canRead: permissions.grants.has("trade:product_read"),
    };
  });

  if (!data.canRead) {
    return (
      <section className={pageWrap}>
        <Alert tone="warning">当前账号没有「查看产品」权限，无法查询产品。</Alert>
      </section>
    );
  }

  const products: ProductQueryRow[] = data.rows.map((row) => ({
    id: row.id,
    code: row.code,
    name: row.name,
    nameCn: row.name_cn ?? "",
    specCn: row.spec_cn ?? "",
    categoryName: row.category_name ?? "",
    unit: row.unit ?? "",
    packaging: row.packaging ?? "",
    packUnit: row.pack_unit ?? "",
    refPrice: row.ref_price ?? "",
    currency: row.currency,
    hsCode: row.hs_code ?? "",
    description: row.description ?? "",
    hasImage: Boolean(row.image_key),
    imageVersion: row.image_version,
  }));

  return (
    <ProductQueryClient
      products={products}
      categories={data.categories.map((row) => ({
        id: row.id,
        parentId: row.parent_id,
        code: row.code,
        name: row.name,
      }))}
      filters={filters}
      total={data.total}
      page={page}
      pageSize={PAGE_SIZE}
    />
  );
}
