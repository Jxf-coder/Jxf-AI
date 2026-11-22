import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { emptyState, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { buildCrmDictionaryOptions } from "@/lib/crm/dictionary";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { loadMailComposeLibrary } from "@/lib/mail/library";
import { toMailSyncSummary } from "@/lib/mail/summary";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { AccountDetailClient, type AccountDetail, type ContactRow, type DocumentRow, type HistoryEntry, type InteractionRow } from "./AccountDetailClient";
import type { CustomerProductRow, ProductOption } from "./AccountProductsTab";

export const dynamic = "force-dynamic";

interface AccountQueryRow {
  id: string;
  code: string;
  name: string;
  company_name: string | null;
  region: string | null;
  country: string | null;
  address: string | null;
  email: string | null;
  website: string | null;
  fax: string | null;
  postal_code: string | null;
  sales_region: string | null;
  enterprise_type: string | null;
  brand: string | null;
  sales_channel: string | null;
  source: string | null;
  grade: string | null;
  customer_type: string | null;
  main_products: string | null;
  interested_products: string | null;
  competitors: string | null;
  annual_revenue: string | null;
  employee_count: string | null;
  founded_year: string | null;
  market_contact: string | null;
  purchase_frequency: string | null;
  required_quality: string | null;
  traffic_content: string | null;
  analysis: string | null;
  contact_status: string;
  deal_status: string;
  pool_status: string;
  owner_user_id: string | null;
  owner_name: string | null;
  created_at: Date;
  updated_at: Date;
}

interface ContactQueryRow {
  id: string;
  name: string;
  job_title: string | null;
  role_type: string | null;
  mobile: string | null;
  phone: string | null;
  email: string | null;
  wechat: string | null;
  whatsapp: string | null;
  is_primary: boolean;
}

interface HistoryQueryRow {
  action: string;
  actor_name: string | null;
  payload: Record<string, unknown> | null;
  created_at: Date;
}

interface InteractionQueryRow {
  id: string;
  purpose: string | null;
  direction: string;
  channel: string;
  occurred_at: Date;
  next_follow_at: Date | null;
  subject: string | null;
  content: string | null;
  status: string;
  is_opportunity: boolean;
  interested_products: string | null;
  category: string | null;
  contact_id: string | null;
  contact_name: string | null;
  owner_name: string | null;
  mail_message_id: string | null;
}

interface DocumentQueryRow {
  id: string;
  name: string;
  mime: string | null;
  size_bytes: string | number;
  uploader_name: string | null;
  created_at: Date;
}

interface DictionaryQueryRow {
  dict_type: string;
  code: string;
  label: string;
}

interface CustomerProductQueryRow {
  id: string;
  product_id: string | null;
  product_code: string | null;
  product_name: string | null;
  customer_sku: string | null;
  customer_name: string | null;
  price: string | null;
  currency: string;
  valid_from: string | null;
  valid_until: string | null;
  packaging: string | null;
  length: string | null;
  width: string | null;
  height: string | null;
  gross_weight: string | null;
  net_weight: string | null;
  qty_per_carton: string | null;
  remark: string | null;
}

interface ProductOptionQueryRow {
  id: string;
  code: string;
  name: string;
  name_cn: string | null;
  unit: string | null;
  ref_price: string | null;
  packaging: string | null;
}

interface MailAccountQueryRow {
  id: string;
  email: string;
  display_name: string | null;
  can_send: boolean;
  can_manage: boolean;
  last_sync_at: Date | null;
  last_sync_summary: unknown;
}

export default async function CrmArchiveDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法查看客户。</div>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    const accountResult = await client.query<AccountQueryRow>(
      `select a.*, u.name as owner_name
         from crm_accounts a
         left join users u on u.id = a.owner_user_id
        where a.id = $1
          and a.archived_at is null`,
      [id],
    );
    const account = accountResult.rows[0];
    if (!account) {
      return null;
    }

    // 同一个事务连接上不能并发执行查询（pg@9 会直接报错），这里按顺序串行读取
    const contacts = await client.query<ContactQueryRow>(
      `select id, name, job_title, role_type, mobile, phone, email, wechat, whatsapp, is_primary
         from crm_contacts
        where account_id = $1
        order by is_primary desc, created_at asc`,
      [id],
    );
    const history = await client.query<HistoryQueryRow>(
      `select e.action, u.name as actor_name, e.payload, e.created_at
         from audit_events e
         left join users u on u.id = e.actor_user_id
        where e.tenant_id = $1
          and e.target_type = 'crm_account'
          and e.target_id = $2
        order by e.created_at desc
        limit 50`,
      [context.tenantId, id],
    );
    const mergeCandidates = permissions.grants.has("crm:merge")
      ? await client.query<{ id: string; code: string; name: string }>(
          `select id, code, name
             from crm_accounts
            where id <> $1
              and archived_at is null
              and merged_into_id is null
              and pool_status = 'private'
            order by updated_at desc
            limit 100`,
          [id],
        )
      : { rows: [] as { id: string; code: string; name: string }[] };
    const interactions = await client.query<InteractionQueryRow>(
      `select i.id, i.purpose, i.direction, i.channel, i.occurred_at, i.next_follow_at,
              i.subject, i.content, i.status, i.is_opportunity, i.interested_products,
              i.category, i.contact_id, i.mail_message_id,
              c.name as contact_name, u.name as owner_name
         from crm_interactions i
         left join crm_contacts c on c.id = i.contact_id
         left join users u on u.id = i.owner_user_id
        where i.account_id = $1
        order by i.occurred_at desc
        limit 100`,
      [id],
    );
    const documents = await client.query<DocumentQueryRow>(
      `select d.id, d.name, d.mime, d.size_bytes, u.name as uploader_name, d.created_at
         from crm_documents d
         left join users u on u.id = d.uploaded_by
        where d.account_id = $1
        order by d.created_at desc`,
      [id],
    );
    const customerProducts = await client.query<CustomerProductQueryRow>(
      `select cp.id, cp.product_id, p.code as product_code, p.name as product_name,
              cp.customer_sku, cp.customer_name, cp.price::text as price, cp.currency,
              cp.valid_from::text as valid_from, cp.valid_until::text as valid_until,
              cp.packaging, cp.length::text as length, cp.width::text as width,
              cp.height::text as height, cp.gross_weight::text as gross_weight,
              cp.net_weight::text as net_weight, cp.qty_per_carton::text as qty_per_carton,
              cp.remark
         from crm_customer_products cp
         left join products p on p.id = cp.product_id
        where cp.account_id = $1
        order by cp.created_at desc`,
      [id],
    );
    const productOptions = await client.query<ProductOptionQueryRow>(
      `select id, code, name, name_cn, unit, ref_price::text as ref_price, packaging
         from products
        where tenant_id = $1 and status = 'active'
        order by code
        limit 500`,
      [context.tenantId],
    );
    const dictionaries = await client.query<DictionaryQueryRow>(
      `select dict_type, code, label
         from trade_dictionaries
        where tenant_id = $1 and enabled
        order by dict_type, sort, code`,
      [context.tenantId],
    );

    const hasWrite = permissions.grants.has("crm:write");
    const canWriteRecord =
      hasWrite &&
      (context.accessLevel === "L1" ||
        context.accessLevel === "L2" ||
        account.owner_user_id === context.userId);
    // L1 或该客户当前负责人可以在详情页发起「只读共享」
    const canShare = permissions.level === "L1" || account.owner_user_id === context.userId;
    // 公海客户在详情页可领用（L1）/ 提交领用申请（L2、L3）
    const canClaim = permissions.grants.has("crm:claim");
    const pendingClaim =
      canClaim && account.pool_status === "public"
        ? await client.query(
            `select 1
               from crm_claim_requests
              where tenant_id = $1
                and account_id = $2
                and requester_user_id = $3
                and status = 'pending'
              limit 1`,
            [context.tenantId, id, context.userId],
          )
        : { rows: [] as unknown[] };

    const shares = canShare
      ? await client.query<{
          id: string;
          grantee_user_id: string;
          grantee_name: string | null;
          valid_until: Date | null;
          reason: string | null;
          created_at: Date;
        }>(
          `select s.id, s.grantee_user_id, u.name as grantee_name,
                  s.valid_until, s.reason, s.created_at
             from resource_shares s
             left join users u on u.id = s.grantee_user_id
            where s.tenant_id = $1
              and s.resource_type = 'crm_account'
              and s.resource_id = $2
              and s.capability = 'read'
            order by s.created_at desc`,
          [context.tenantId, id],
        )
      : { rows: [] as {
          id: string;
          grantee_user_id: string;
          grantee_name: string | null;
          valid_until: Date | null;
          reason: string | null;
          created_at: Date;
        }[] };
    const shareMembers = canShare
      ? await client.query<{ id: string; name: string; department_name: string }>(
          `select distinct u.id, u.name, d.name as department_name
             from users u
             join memberships m
               on m.user_id = u.id
              and m.status = 'active'
              and m.tenant_id = $1
             join departments d on d.id = m.department_id
            where u.status = 'active'
            order by u.name`,
          [context.tenantId],
        )
      : { rows: [] as { id: string; name: string; department_name: string }[] };

    // 客户档案内直接写邮件：取可见的邮箱与客户下拉（同一事务内严格顺序 await）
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
    const mailCrmOptions = await client.query<{ id: string; name: string; code: string }>(
      `select id, name, code
         from crm_accounts
        where tenant_id = $1 and archived_at is null
        order by name
        limit 300`,
      [context.tenantId],
    );
    const mailLibrary = await loadMailComposeLibrary(client, context);

    return {
      account,
      contacts: contacts.rows,
      history: history.rows,
      canWrite: canWriteRecord,
      canMerge: permissions.grants.has("crm:merge"),
      canShare,
      canClaim,
      isL1: permissions.level === "L1",
      hasPendingClaim: pendingClaim.rows.length > 0,
      mergeCandidates: mergeCandidates.rows,
      interactions: interactions.rows,
      documents: documents.rows,
      customerProducts: customerProducts.rows,
      productOptions: productOptions.rows,
      canWriteProduct: permissions.grants.has("trade:product_write"),
      dictionaries: dictionaries.rows,
      shares: shares.rows,
      shareMembers: shareMembers.rows,
      mailAccounts: mailAccounts.rows,
      mailCrmOptions: mailCrmOptions.rows,
      mailLibrary,
    };
  });

  if (!data) {
    notFound();
  }

  const account: AccountDetail = {
    id: data.account.id,
    code: data.account.code,
    name: data.account.name,
    companyName: data.account.company_name ?? "",
    region: data.account.region ?? "",
    country: data.account.country ?? "",
    address: data.account.address ?? "",
    email: data.account.email ?? "",
    website: data.account.website ?? "",
    fax: data.account.fax ?? "",
    postalCode: data.account.postal_code ?? "",
    salesRegion: data.account.sales_region ?? "",
    enterpriseType: data.account.enterprise_type ?? "",
    brand: data.account.brand ?? "",
    salesChannel: data.account.sales_channel ?? "",
    source: data.account.source ?? "",
    grade: data.account.grade ?? "",
    customerType: data.account.customer_type ?? "",
    mainProducts: data.account.main_products ?? "",
    interestedProducts: data.account.interested_products ?? "",
    competitors: data.account.competitors ?? "",
    annualRevenue: data.account.annual_revenue ?? "",
    employeeCount: data.account.employee_count ?? "",
    foundedYear: data.account.founded_year ?? "",
    marketContact: data.account.market_contact ?? "",
    purchaseFrequency: data.account.purchase_frequency ?? "",
    requiredQuality: data.account.required_quality ?? "",
    trafficContent: data.account.traffic_content ?? "",
    analysis: data.account.analysis ?? "",
    contactStatus: data.account.contact_status,
    dealStatus: data.account.deal_status,
    poolStatus: data.account.pool_status,
    ownerName: data.account.owner_name ?? "未分配",
    createdAt: data.account.created_at.toISOString(),
    updatedAt: data.account.updated_at.toISOString(),
  };

  const contacts: ContactRow[] = data.contacts.map((row) => ({
    id: row.id,
    name: row.name,
    jobTitle: row.job_title ?? "",
    roleType: row.role_type ?? "",
    mobile: row.mobile ?? "",
    phone: row.phone ?? "",
    email: row.email ?? "",
    wechat: row.wechat ?? "",
    whatsapp: row.whatsapp ?? "",
    isPrimary: row.is_primary,
  }));

  const history: HistoryEntry[] = data.history.map((row) => ({
    action: row.action,
    actorName: row.actor_name ?? "系统",
    createdAt: row.created_at.toISOString(),
    payload: row.payload ?? {},
  }));

  const interactions: InteractionRow[] = data.interactions.map((row) => ({
    id: row.id,
    purpose: row.purpose ?? "",
    direction: row.direction,
    channel: row.channel,
    occurredAt: row.occurred_at.toISOString(),
    nextFollowAt: row.next_follow_at ? row.next_follow_at.toISOString() : null,
    subject: row.subject ?? "",
    content: row.content ?? "",
    status: row.status,
    isOpportunity: row.is_opportunity,
    interestedProducts: row.interested_products ?? "",
    category: row.category ?? "",
    contactId: row.contact_id ?? "",
    contactName: row.contact_name ?? "",
    ownerName: row.owner_name ?? "—",
    mailMessageId: row.mail_message_id ?? "",
  }));

  const documents: DocumentRow[] = data.documents.map((row) => ({
    id: row.id,
    name: row.name,
    mime: row.mime ?? "",
    sizeBytes: Number(row.size_bytes ?? 0),
    uploaderName: row.uploader_name ?? "—",
    createdAt: row.created_at.toISOString(),
  }));

  const customerProducts: CustomerProductRow[] = data.customerProducts.map((row) => ({
    id: row.id,
    productId: row.product_id ?? "",
    productCode: row.product_code ?? "",
    productName: row.product_name ?? "",
    customerSku: row.customer_sku ?? "",
    customerName: row.customer_name ?? "",
    price: row.price ?? "",
    currency: row.currency,
    validFrom: row.valid_from ?? "",
    validUntil: row.valid_until ?? "",
    packaging: row.packaging ?? "",
    length: row.length ?? "",
    width: row.width ?? "",
    height: row.height ?? "",
    grossWeight: row.gross_weight ?? "",
    netWeight: row.net_weight ?? "",
    qtyPerCarton: row.qty_per_carton ?? "",
    remark: row.remark ?? "",
  }));

  const productOptions: ProductOption[] = data.productOptions.map((row) => ({
    id: row.id,
    code: row.code,
    name: row.name,
    nameCn: row.name_cn ?? "",
    unit: row.unit ?? "",
    refPrice: row.ref_price ?? "",
    packaging: row.packaging ?? "",
  }));

  return (
    <AccountDetailClient
      account={account}
      contacts={contacts}
      history={history}
      interactions={interactions}
      documents={documents}
      customerProducts={customerProducts}
      productOptions={productOptions}
      canWriteProduct={data.canWriteProduct}
      dictOptions={buildCrmDictionaryOptions(data.dictionaries)}
      canWrite={data.canWrite}
      canMerge={data.canMerge}
      canShare={data.canShare}
      canClaim={data.canClaim}
      isL1={data.isL1}
      hasPendingClaim={data.hasPendingClaim}
      mergeCandidates={data.mergeCandidates}
      shareMembers={data.shareMembers.map((member) => ({
        id: member.id,
        name: member.name,
        departmentName: member.department_name,
      }))}
      shares={data.shares.map((share) => ({
        id: share.id,
        granteeUserId: share.grantee_user_id,
        granteeName: share.grantee_name?.trim() || "未知成员",
        validUntil: share.valid_until ? share.valid_until.toISOString() : null,
        reason: share.reason ?? "",
        createdAt: share.created_at.toISOString(),
      }))}
      mailAccounts={data.mailAccounts.map((row) => ({
        id: row.id,
        email: row.email,
        displayName: row.display_name ?? "",
        canSend: Boolean(row.can_send),
        canManage: Boolean(row.can_manage),
        lastSyncAt: row.last_sync_at ? row.last_sync_at.toISOString() : null,
        lastSyncSummary: toMailSyncSummary(row.last_sync_summary),
      }))}
      mailCrmOptions={data.mailCrmOptions.map((row) => ({
        id: row.id,
        name: row.name,
        code: row.code,
      }))}
      mailLibrary={data.mailLibrary}
    />
  );
}
