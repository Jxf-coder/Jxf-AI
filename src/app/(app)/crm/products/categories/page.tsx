import { headers } from "next/headers";

import { Alert } from "@/components/ui/alert";
import { emptyState, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { CategoriesClient, type CategoryRow } from "./CategoriesClient";

export const dynamic = "force-dynamic";

export default async function CrmProductCategoriesPage() {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法维护产品类别。</div>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    const { rows } = await client.query<{
      id: string;
      parent_id: string | null;
      code: string;
      name: string;
      short_code: string | null;
      sort: number;
      product_count: number;
    }>(
      `select c.id, c.parent_id, c.code, c.name, c.short_code, c.sort,
              count(p.id)::int as product_count
         from product_categories c
         left join products p on p.category_id = c.id and p.tenant_id = c.tenant_id
        where c.tenant_id = $1
        group by c.id, c.parent_id, c.code, c.name, c.short_code, c.sort
        order by c.sort, c.code`,
      [context.tenantId],
    );
    return {
      rows,
      canRead: permissions.grants.has("trade:product_read"),
      canWrite: permissions.grants.has("trade:product_write"),
    };
  });

  if (!data.canRead) {
    return (
      <section className={pageWrap}>
        <Alert tone="warning">当前账号没有「查看产品」权限，无法查看产品类别。</Alert>
      </section>
    );
  }

  const categories: CategoryRow[] = data.rows.map((row) => ({
    id: row.id,
    parentId: row.parent_id,
    code: row.code,
    name: row.name,
    shortCode: row.short_code ?? "",
    sort: row.sort,
    productCount: row.product_count,
  }));

  return <CategoriesClient categories={categories} canWrite={data.canWrite} />;
}
