"use server";

import { headers } from "next/headers";

import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext, type UserContext } from "@/lib/db/user-context";
import { requireContextPermission } from "@/lib/permissions/server";

import type {
  SampleListItem,
  SampleOptionAccount,
  SampleOptionItem,
  SampleOptionMember,
  SampleOutboundDetail,
  SampleShipmentDetail,
  SampleShipmentItemRow,
  SampleSource,
} from "./types";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function requireSampleRead(client: Parameters<typeof requireContextPermission>[0], context: UserContext) {
  await requireContextPermission(client, context, "trade:sample_read", {
    kind: "department",
    id: context.activeDepartmentId ?? undefined,
    departmentId: context.activeDepartmentId,
    ownerUserId: context.userId,
  });
}

/** 寄样/出库表单需要的下拉候选：客户、在职成员与样品台账 */
export async function loadSampleOptions(): Promise<{
  accounts: SampleOptionAccount[];
  members: SampleOptionMember[];
  samples: SampleOptionItem[];
}> {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  return withUserContext(context, async (client) => {
    await requireSampleRead(client, context);
    const accounts = await client.query<{ id: string; name: string }>(
      `select id, name from crm_accounts
        where tenant_id = $1 and archived_at is null
        order by name
        limit 500`,
      [context.tenantId],
    );
    const members = await client.query<{ id: string; name: string }>(
      `select distinct u.id, u.name
         from users u
         join memberships m on m.user_id = u.id and m.status = 'active' and m.tenant_id = $1
        where u.status = 'active'
        order by u.name`,
      [context.tenantId],
    );
    const samples = await client.query<{
      id: string;
      code: string;
      cn_name: string;
      unit: string;
      warehouse: string | null;
      qty_on_hand: string;
      source: string;
    }>(
      `select id, code, cn_name, unit, warehouse, qty_on_hand::text as qty_on_hand, source
         from samples
        where tenant_id = $1
        order by code
        limit 500`,
      [context.tenantId],
    );
    return {
      accounts: accounts.rows,
      members: members.rows,
      samples: samples.rows.map((row) => ({
        id: row.id,
        code: row.code,
        cnName: row.cn_name,
        unit: row.unit,
        warehouse: row.warehouse ?? "",
        qtyOnHand: row.qty_on_hand,
        source: row.source as SampleSource,
      })),
    };
  });
}

/** 样品台账详情（编辑抽屉回填） */
export async function loadSampleDetail(sampleId: string): Promise<SampleListItem | null> {
  const id = UUID_PATTERN.test(sampleId) ? sampleId : "";
  if (!id) {
    return null;
  }
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  return withUserContext(context, async (client) => {
    await requireSampleRead(client, context);
    const { rows } = await client.query<{
      id: string;
      code: string;
      cn_name: string;
      en_name: string | null;
      spec: string | null;
      unit: string;
      warehouse: string | null;
      qty_on_hand: string;
      source: string;
      account_id: string | null;
      account_name: string | null;
      supplier_name: string | null;
      barcode: string | null;
      unit_price: string | null;
      currency: string;
      received_at: string | null;
      expires_at: string | null;
      remark: string | null;
      product_id: string | null;
    }>(
      `select s.id, s.code, s.cn_name, s.en_name, s.spec, s.unit, s.warehouse,
              s.qty_on_hand::text as qty_on_hand, s.source, s.account_id,
              a.name as account_name, s.supplier_name, s.barcode,
              s.unit_price::text as unit_price, s.currency,
              s.received_at::text as received_at, s.expires_at::text as expires_at,
              s.remark, s.product_id
         from samples s
         left join crm_accounts a on a.id = s.account_id
        where s.id = $1 and s.tenant_id = $2`,
      [id, context.tenantId],
    );
    const row = rows[0];
    if (!row) {
      return null;
    }
    return {
      id: row.id,
      code: row.code,
      cnName: row.cn_name,
      enName: row.en_name ?? "",
      spec: row.spec ?? "",
      unit: row.unit,
      warehouse: row.warehouse ?? "",
      qtyOnHand: row.qty_on_hand,
      source: row.source as SampleSource,
      accountId: row.account_id ?? "",
      accountName: row.account_name ?? "",
      supplierName: row.supplier_name ?? "",
      barcode: row.barcode ?? "",
      unitPrice: row.unit_price ?? "",
      currency: row.currency,
      receivedAt: row.received_at ?? "",
      expiresAt: row.expires_at ?? "",
      remark: row.remark ?? "",
      productId: row.product_id ?? "",
    };
  });
}

/** 寄样单详情（编辑抽屉回填，含明细） */
export async function loadSampleShipmentDetail(
  shipmentId: string,
): Promise<SampleShipmentDetail | null> {
  const id = UUID_PATTERN.test(shipmentId) ? shipmentId : "";
  if (!id) {
    return null;
  }
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  return withUserContext(context, async (client) => {
    await requireSampleRead(client, context);
    const header = await client.query<{
      id: string;
      code: string;
      target_type: string;
      status: string;
      ship_date: string | null;
      account_id: string | null;
      account_name: string | null;
      contact_id: string | null;
      supplier_name: string | null;
      sales_user_id: string | null;
      sales_name: string | null;
      courier_company: string | null;
      courier_type: string | null;
      payer: string | null;
      courier_fee: string;
      tracking_no: string | null;
      sender_name: string | null;
      sender_phone: string | null;
      sender_address: string | null;
      receiver_name: string | null;
      receiver_phone: string | null;
      receiver_address: string | null;
      destination: string | null;
      postcode: string | null;
      currency: string;
      fx_rate: string;
      sample_fee: string;
      gross_weight: string | null;
      remark: string | null;
      item_count: number;
    }>(
      `select s.id, s.code, s.target_type, s.status, s.ship_date::text as ship_date,
              s.account_id, a.name as account_name, s.contact_id, s.supplier_name,
              s.sales_user_id, u.name as sales_name, s.courier_company, s.courier_type,
              s.payer, s.courier_fee::text as courier_fee, s.tracking_no, s.sender_name,
              s.sender_phone, s.sender_address, s.receiver_name, s.receiver_phone,
              s.receiver_address, s.destination, s.postcode, s.currency,
              s.fx_rate::text as fx_rate, s.sample_fee::text as sample_fee,
              s.gross_weight::text as gross_weight, s.remark,
              (select count(*)::int from sample_shipment_items i where i.shipment_id = s.id) as item_count
         from sample_shipments s
         left join crm_accounts a on a.id = s.account_id
         left join users u on u.id = s.sales_user_id
        where s.id = $1 and s.tenant_id = $2`,
      [id, context.tenantId],
    );
    const row = header.rows[0];
    if (!row) {
      return null;
    }
    const items = await client.query<{
      id: string;
      sample_id: string | null;
      name: string;
      spec: string | null;
      qty: string;
      unit: string | null;
      unit_price: string | null;
      remark: string | null;
    }>(
      `select id, sample_id, name, spec, qty::text as qty, unit,
              unit_price::text as unit_price, remark
         from sample_shipment_items
        where shipment_id = $1 and tenant_id = $2
        order by line_no, id`,
      [id, context.tenantId],
    );
    const itemRows: SampleShipmentItemRow[] = items.rows.map((item) => ({
      id: item.id,
      sampleId: item.sample_id ?? "",
      name: item.name,
      spec: item.spec ?? "",
      qty: item.qty,
      unit: item.unit ?? "",
      unitPrice: item.unit_price ?? "",
      remark: item.remark ?? "",
    }));
    return {
      id: row.id,
      code: row.code,
      targetType: row.target_type as SampleShipmentDetail["targetType"],
      status: row.status as SampleShipmentDetail["status"],
      shipDate: row.ship_date ?? "",
      accountId: row.account_id ?? "",
      accountName: row.account_name ?? "",
      contactId: row.contact_id ?? "",
      supplierName: row.supplier_name ?? "",
      salesUserId: row.sales_user_id ?? "",
      salesName: row.sales_name ?? "",
      courierCompany: row.courier_company ?? "",
      courierType: row.courier_type ?? "",
      payer: row.payer ?? "",
      courierFee: row.courier_fee,
      trackingNo: row.tracking_no ?? "",
      senderName: row.sender_name ?? "",
      senderPhone: row.sender_phone ?? "",
      senderAddress: row.sender_address ?? "",
      receiverName: row.receiver_name ?? "",
      receiverPhone: row.receiver_phone ?? "",
      receiverAddress: row.receiver_address ?? "",
      destination: row.destination ?? "",
      postcode: row.postcode ?? "",
      currency: row.currency,
      fxRate: row.fx_rate,
      sampleFee: row.sample_fee,
      grossWeight: row.gross_weight ?? "",
      remark: row.remark ?? "",
      itemCount: row.item_count,
      items: itemRows,
    };
  });
}

/** 样品出库单详情（草稿编辑回填） */
export async function loadSampleOutboundDetail(
  outboundId: string,
): Promise<SampleOutboundDetail | null> {
  const id = UUID_PATTERN.test(outboundId) ? outboundId : "";
  if (!id) {
    return null;
  }
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  return withUserContext(context, async (client) => {
    await requireSampleRead(client, context);
    const header = await client.query<{
      id: string;
      code: string;
      borrow_date: string;
      borrower_user_id: string | null;
      borrower_name: string | null;
      warehouse: string | null;
      status: string;
      remark: string | null;
    }>(
      `select o.id, o.code, o.borrow_date::text as borrow_date, o.borrower_user_id,
              u.name as borrower_name, o.warehouse, o.status, o.remark
         from sample_outbounds o
         left join users u on u.id = o.borrower_user_id
        where o.id = $1 and o.tenant_id = $2`,
      [id, context.tenantId],
    );
    const row = header.rows[0];
    if (!row) {
      return null;
    }
    const items = await client.query<{
      sample_id: string;
      code: string;
      cn_name: string;
      unit: string;
      qty: string;
    }>(
      `select i.sample_id, s.code, s.cn_name, s.unit, i.qty::text as qty
         from sample_outbound_items i
         join samples s on s.id = i.sample_id
        where i.outbound_id = $1 and i.tenant_id = $2
        order by i.line_no, i.id`,
      [id, context.tenantId],
    );
    let totalQty = 0;
    for (const item of items.rows) {
      totalQty += Number(item.qty);
    }
    return {
      id: row.id,
      code: row.code,
      borrowDate: row.borrow_date,
      borrowerUserId: row.borrower_user_id ?? "",
      borrowerName: row.borrower_name ?? "",
      warehouse: row.warehouse ?? "",
      status: row.status as SampleOutboundDetail["status"],
      totalQty: String(totalQty),
      itemCount: items.rows.length,
      remark: row.remark ?? "",
      items: items.rows.map((item) => ({
        sampleId: item.sample_id,
        code: item.code,
        name: item.cn_name,
        unit: item.unit,
        qty: item.qty,
      })),
    };
  });
}
