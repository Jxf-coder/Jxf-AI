import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { buildCrmDictionaryOptions } from "@/lib/crm/dictionary";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { loadMailComposeLibrary } from "@/lib/mail/library";
import { toMailSyncSummary } from "@/lib/mail/summary";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { AccountDetailClient, type AccountDetail, type ContactRow, type DocumentRow, type HistoryEntry, type InteractionRow } from "./AccountDetailClient";
import type { CustomerProductRow, ProductOption } from "./AccountProductsTab";
import { EmptyState } from "@/components/knowledge/EmptyState";

export const dynamic = "force-dynamic";

/** 可懒加载的页签：详情页只查当前页签的数据，避免一次拉完 20+ 组查询 */
const ARCHIVE_TAB_KEYS = new Set([
  "profile",
  "interactions",
  "products",
  "documents",
  "quotes",
  "deals",
  "samples",
  "shipments",
  "complaints",
  "banks",
  "insurance",
  "history",
  "chat",
]);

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

interface QuoteHistoryQueryRow {
  id: string;
  code: string;
  quote_date: string | null;
  valid_until: string | null;
  status: string;
  currency: string;
  total_amount: string;
  revision_no: number;
  contract_code: string | null;
}

interface DealHistoryQueryRow {
  id: string;
  code: string;
  contract_date: string;
  latest_ship_date: string | null;
  status: string;
  execution_status: string;
  currency: string;
  total_amount: string;
}

interface ShipmentHistoryQueryRow {
  id: string;
  contract_code: string;
  invoice_no: string | null;
  ship_date: string;
  transport_mode: string | null;
  port_loading: string | null;
  port_destination: string | null;
  currency: string;
  amount: string;
}

interface SampleHistoryQueryRow {
  id: string;
  code: string;
  ship_date: string | null;
  target_type: string;
  status: string;
  courier_company: string | null;
  tracking_no: string | null;
  receiver_name: string | null;
  currency: string;
  sample_fee: string;
  courier_fee: string;
  item_count: number;
}

interface ComplaintQueryRow {
  id: string;
  title: string;
  complaint_type: string | null;
  description: string | null;
  invoice_no: string | null;
  contract_code: string | null;
  recorded_at: string;
  recorder_name: string | null;
  handler_name: string | null;
  claim_amount: string | null;
  currency: string;
  status: string;
  result: string | null;
  closed_at: string | null;
}

interface BankAccountQueryRow {
  id: string;
  beneficiary: string;
  bank_name: string | null;
  bank_address: string | null;
  swift_code: string | null;
  account_no_last4: string;
  currency: string;
  is_primary: boolean;
  remark: string | null;
}

interface CreditInsuranceQueryRow {
  id: string;
  buyer_code: string | null;
  buyer_name: string | null;
  buyer_country: string | null;
  buyer_address: string | null;
  limit_amount: string | null;
  limit_unused: string | null;
  used_percent: string | null;
  currency: string;
  effective_on: string | null;
  special_terms: string | null;
  remark: string | null;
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

export default async function CrmArchiveDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const rawTab = (await searchParams).tab;
  const tab = typeof rawTab === "string" && ARCHIVE_TAB_KEYS.has(rawTab) ? rawTab : "profile";
  // 只有档案与联系记录会打开「写邮件」抽屉，其余页签不需要邮箱与素材
  const needsMail = tab === "profile" || tab === "interactions";
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有有效任用，无法查看客户。</EmptyState>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    // 页面入口按 crm:read 收口：无权限时按不存在处理，避免泄露客户是否存在
    if (!permissions.grants.has("crm:read")) {
      return null;
    }
    const accountResult = await client.query<AccountQueryRow>(
      `select a.*, u.name as owner_name
         from crm_accounts a
         left join users u on u.id = a.owner_user_id
        where a.id = $1
          and a.tenant_id = $2
          and a.archived_at is null`,
      [id, context.tenantId],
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
        order by is_primary desc, created_at asc
        limit 200`,
      [id],
    );
    const history = tab === "history"
      ? await client.query<HistoryQueryRow>(
          `select e.action, u.name as actor_name, e.payload, e.created_at
             from audit_events e
             left join users u on u.id = e.actor_user_id
            where e.tenant_id = $1
              and e.target_type = 'crm_account'
              and e.target_id = $2
            order by e.created_at desc
            limit 50`,
          [context.tenantId, id],
        )
      : { rows: [] as HistoryQueryRow[] };
    const mergeCandidates = permissions.grants.has("crm:merge") && tab === "profile"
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
    const interactions = tab === "interactions"
      ? await client.query<InteractionQueryRow>(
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
        )
      : { rows: [] as InteractionQueryRow[] };
    const documents = tab === "documents"
      ? await client.query<DocumentQueryRow>(
          `select d.id, d.name, d.mime, d.size_bytes, u.name as uploader_name, d.created_at
             from crm_documents d
             left join users u on u.id = d.uploaded_by
            where d.account_id = $1
            order by d.created_at desc
            limit 200`,
          [id],
        )
      : { rows: [] as DocumentQueryRow[] };
    const customerProducts = tab === "products"
      ? await client.query<CustomerProductQueryRow>(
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
        )
      : { rows: [] as CustomerProductQueryRow[] };
    const productOptions = tab === "products"
      ? await client.query<ProductOptionQueryRow>(
          `select id, code, name, name_cn, unit, ref_price::text as ref_price, packaging
             from products
            where tenant_id = $1 and status = 'active'
            order by code
            limit 500`,
          [context.tenantId],
        )
      : { rows: [] as ProductOptionQueryRow[] };
    const dictionaries = tab === "profile"
      ? await client.query<DictionaryQueryRow>(
          `select dict_type, code, label
             from trade_dictionaries
            where tenant_id = $1 and enabled
            order by dict_type, sort, code`,
          [context.tenantId],
        )
      : { rows: [] as DictionaryQueryRow[] };

    // 客户生命周期只读投影：分别受报价与合同读取权限约束，RLS 再按可见范围过滤
    const quoteHistory = permissions.grants.has("trade:quote_read") && tab === "quotes"
      ? await client.query<QuoteHistoryQueryRow>(
          `select q.id, q.code, q.quote_date::text as quote_date, q.valid_until::text as valid_until,
                  q.status, q.currency, q.total_amount::text as total_amount, q.revision_no,
                  c.code as contract_code
             from quotes q
             left join contracts c on c.id = q.contract_id
            where q.tenant_id = $1 and q.account_id = $2
            order by q.quote_date desc nulls last, q.code desc
            limit 50`,
          [context.tenantId, id],
        )
      : { rows: [] as QuoteHistoryQueryRow[] };
    const dealHistory = permissions.grants.has("trade:contract_read") && tab === "deals"
      ? await client.query<DealHistoryQueryRow>(
          `select c.id, c.code, c.contract_date::text as contract_date,
                  c.latest_ship_date::text as latest_ship_date, c.status, c.execution_status,
                  c.currency, c.total_amount::text as total_amount
             from contracts c
            where c.tenant_id = $1 and c.account_id = $2
            order by c.contract_date desc, c.code desc
            limit 50`,
          [context.tenantId, id],
        )
      : { rows: [] as DealHistoryQueryRow[] };
    const shipmentHistory = permissions.grants.has("trade:contract_read") && tab === "shipments"
      ? await client.query<ShipmentHistoryQueryRow>(
          `select s.id, c.code as contract_code, s.invoice_no, s.ship_date::text as ship_date,
                  s.transport_mode, s.port_loading, s.port_destination, c.currency,
                  coalesce((
                    select sum(si.amount) from contract_shipment_items si
                     where si.shipment_id = s.id and si.tenant_id = s.tenant_id
                  ), 0)::text as amount
             from contract_shipments s
             join contracts c on c.id = s.contract_id
            where c.tenant_id = $1 and c.account_id = $2
            order by s.ship_date desc, s.created_at desc
            limit 100`,
          [context.tenantId, id],
        )
      : { rows: [] as ShipmentHistoryQueryRow[] };
    const sampleHistory = permissions.grants.has("trade:sample_read") && tab === "samples"
      ? await client.query<SampleHistoryQueryRow>(
          `select s.id, s.code, s.ship_date::text as ship_date, s.target_type, s.status,
                  s.courier_company, s.tracking_no, s.receiver_name, s.currency,
                  s.sample_fee::text as sample_fee, s.courier_fee::text as courier_fee,
                  (select count(*)::int from sample_shipment_items i
                    where i.shipment_id = s.id and i.tenant_id = s.tenant_id) as item_count
             from sample_shipments s
            where s.tenant_id = $1 and s.account_id = $2
            order by coalesce(s.ship_date, s.created_at::date) desc, s.code desc
            limit 50`,
          [context.tenantId, id],
        )
      : { rows: [] as SampleHistoryQueryRow[] };
    // 投诉 / 银行 / 中信保：可见性完全由 RLS 跟随 crm_accounts，不在这里再加权限分支
    const complaints = tab === "complaints"
      ? await client.query<ComplaintQueryRow>(
          `select c.id, c.title, c.complaint_type, c.description, c.invoice_no,
                  ct.code as contract_code, c.recorded_at::text as recorded_at,
                  ru.name as recorder_name, hu.name as handler_name,
                  c.claim_amount::text as claim_amount, c.currency, c.status, c.result,
                  c.closed_at::text as closed_at
             from crm_complaints c
             left join contracts ct on ct.id = c.contract_id
             left join users ru on ru.id = c.recorded_by
             left join users hu on hu.id = c.handler_user_id
            where c.tenant_id = $1 and c.account_id = $2
            order by c.recorded_at desc, c.created_at desc
            limit 100`,
          [context.tenantId, id],
        )
      : { rows: [] as ComplaintQueryRow[] };
    const bankAccounts = tab === "banks"
      ? await client.query<BankAccountQueryRow>(
          `select id, beneficiary, bank_name, bank_address, swift_code, account_no_last4,
                  currency, is_primary, remark
             from crm_bank_accounts
            where tenant_id = $1 and account_id = $2
            order by is_primary desc, created_at`,
          [context.tenantId, id],
        )
      : { rows: [] as BankAccountQueryRow[] };
    const creditInsurances = tab === "insurance"
      ? await client.query<CreditInsuranceQueryRow>(
          `select id, buyer_code, buyer_name, buyer_country, buyer_address,
                  limit_amount::text as limit_amount, limit_unused::text as limit_unused,
                  used_percent::text as used_percent, currency,
                  effective_on::text as effective_on, special_terms, remark
             from crm_credit_insurances
            where tenant_id = $1 and account_id = $2
            order by effective_on desc nulls last, created_at desc`,
          [context.tenantId, id],
        )
      : { rows: [] as CreditInsuranceQueryRow[] };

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
      canClaim && tab === "profile" && account.pool_status === "public"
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

    const shares = canShare && tab === "profile"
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
            order by s.created_at desc
            limit 100`,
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
    const shareMembers = canShare && tab === "profile"
      ? await client.query<{ id: string; name: string; department_name: string }>(
          `select distinct u.id, u.name, d.name as department_name
             from users u
             join memberships m
               on m.user_id = u.id
              and m.status = 'active'
              and m.tenant_id = $1
             join departments d on d.id = m.department_id
            where u.status = 'active'
            order by u.name
            limit 500`,
          [context.tenantId],
        )
      : { rows: [] as { id: string; name: string; department_name: string }[] };

    // 客户档案内直接写邮件：取可见的邮箱与客户下拉（同一事务内严格顺序 await）
    const mailAccounts = needsMail
      ? await client.query<MailAccountQueryRow>(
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
            order by a.created_at
            limit 100`,
          [context.tenantId],
        )
      : { rows: [] as MailAccountQueryRow[] };
    const mailCrmOptions = needsMail
      ? await client.query<{ id: string; name: string; code: string }>(
          `select id, name, code
             from crm_accounts
            where tenant_id = $1 and archived_at is null
            order by name
            limit 300`,
          [context.tenantId],
        )
      : { rows: [] as { id: string; name: string; code: string }[] };
    const mailLibrary = needsMail
      ? await loadMailComposeLibrary(client, context)
      : { templates: [], quickReplies: [], signatures: [] };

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
      quoteHistory: quoteHistory.rows,
      dealHistory: dealHistory.rows,
      shipmentHistory: shipmentHistory.rows,
      sampleHistory: sampleHistory.rows,
      complaints: complaints.rows,
      bankAccounts: bankAccounts.rows,
      creditInsurances: creditInsurances.rows,
      canComplaint: permissions.grants.has("crm:complaint_manage"),
      canCreditPolicy: permissions.grants.has("trade:credit_policy"),
      canCreditRead: permissions.grants.has("trade:credit_read"),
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
      tab={tab}
      account={account}
      contacts={contacts}
      history={history}
      interactions={interactions}
      documents={documents}
      quoteHistory={data.quoteHistory.map((row) => ({
        id: row.id,
        code: row.code,
        quoteDate: row.quote_date ?? "",
        validUntil: row.valid_until ?? "",
        status: row.status,
        currency: row.currency,
        totalAmount: row.total_amount,
        revisionNo: row.revision_no,
        contractCode: row.contract_code ?? "",
      }))}
      dealHistory={data.dealHistory.map((row) => ({
        id: row.id,
        code: row.code,
        contractDate: row.contract_date,
        latestShipDate: row.latest_ship_date ?? "",
        status: row.status,
        executionStatus: row.execution_status,
        currency: row.currency,
        totalAmount: row.total_amount,
      }))}
      shipmentHistory={data.shipmentHistory.map((row) => ({
        id: row.id,
        contractCode: row.contract_code,
        invoiceNo: row.invoice_no ?? "",
        shipDate: row.ship_date,
        transportMode: row.transport_mode ?? "",
        portLoading: row.port_loading ?? "",
        portDestination: row.port_destination ?? "",
        currency: row.currency,
        amount: row.amount,
      }))}
      sampleHistory={data.sampleHistory.map((row) => ({
        id: row.id,
        code: row.code,
        shipDate: row.ship_date ?? "",
        targetType: row.target_type,
        status: row.status,
        courierCompany: row.courier_company ?? "",
        trackingNo: row.tracking_no ?? "",
        receiverName: row.receiver_name ?? "",
        currency: row.currency,
        sampleFee: row.sample_fee,
        courierFee: row.courier_fee,
        itemCount: row.item_count,
      }))}
      complaints={data.complaints.map((row) => ({
        id: row.id,
        title: row.title,
        complaintType: row.complaint_type ?? "",
        description: row.description ?? "",
        contractCode: row.contract_code ?? "",
        invoiceNo: row.invoice_no ?? "",
        recordedAt: row.recorded_at,
        recorderName: row.recorder_name ?? "",
        handlerName: row.handler_name ?? "",
        claimAmount: row.claim_amount ?? "",
        currency: row.currency,
        status: row.status === "closed" ? "closed" : "open",
        result: row.result ?? "",
        closedAt: row.closed_at ?? "",
      }))}
      bankAccounts={data.bankAccounts.map((row) => ({
        id: row.id,
        beneficiary: row.beneficiary,
        bankName: row.bank_name ?? "",
        bankAddress: row.bank_address ?? "",
        swiftCode: row.swift_code ?? "",
        accountNoLast4: row.account_no_last4,
        currency: row.currency,
        isPrimary: row.is_primary,
        remark: row.remark ?? "",
      }))}
      creditInsurances={data.creditInsurances.map((row) => ({
        id: row.id,
        buyerCode: row.buyer_code ?? "",
        buyerName: row.buyer_name ?? "",
        buyerCountry: row.buyer_country ?? "",
        buyerAddress: row.buyer_address ?? "",
        limitAmount: row.limit_amount ?? "",
        limitUnused: row.limit_unused ?? "",
        usedPercent: row.used_percent ?? "",
        currency: row.currency,
        effectiveOn: row.effective_on ?? "",
        specialTerms: row.special_terms ?? "",
        remark: row.remark ?? "",
      }))}
      canComplaintManage={data.canComplaint}
      canCreditPolicy={data.canCreditPolicy}
      canCreditRead={data.canCreditRead}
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
