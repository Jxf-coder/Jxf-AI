"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { PoolClient } from "pg";

import { auditInTx } from "@/lib/audit";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext, type UserContext } from "@/lib/db/user-context";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";

import type {
  SampleOutboundStatus,
  SampleShipmentItemRow,
  SampleShipmentStatus,
  SampleSource,
} from "./types";

export type SampleActionResult =
  | { ok: true; message: string; id?: string }
  | { ok: false; message: string };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;
const SAMPLE_SOURCES: SampleSource[] = ["customer", "supplier", "self"];
const SAMPLE_TARGETS = ["customer", "supplier", "general"] as const;
const MAX_ITEMS = 50;

/** 寄样单状态动作：只开放截图里出现的四类推进 */
export type SampleShipmentAction = "ship" | "receive" | "return" | "cancel";

const SHIPMENT_TRANSITION: Record<
  SampleShipmentAction,
  { from: SampleShipmentStatus[]; to: SampleShipmentStatus; label: string }
> = {
  // 寄出前必须审批通过：旧单据需先提交审批，再进入寄出
  ship: { from: ["approved", "preparing"], to: "shipped", label: "已标记寄出" },
  receive: { from: ["shipped"], to: "received", label: "已登记签收" },
  return: { from: ["shipped", "received"], to: "returned", label: "已登记退回" },
  cancel: {
    from: ["requested", "pending_approval", "approved", "rejected", "preparing"],
    to: "cancelled",
    label: "已作废",
  },
};

function text(value: unknown, max = 200): string {
  return (typeof value === "string" ? value.trim() : "").slice(0, max);
}

function uuid(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  return UUID_PATTERN.test(raw) ? raw : "";
}

function optionalNumber(value: unknown, label: string, max: number): number | null {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) {
    return null;
  }
  const parsed = Number(raw.replace(/,/g, ""));
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > max) {
    throw new Error(`${label}必须是 0 到 ${max} 之间的数字`);
  }
  return parsed;
}

function requiredNumber(value: unknown, label: string, max: number): number {
  const parsed = optionalNumber(value, label, max);
  if (parsed === null) {
    throw new Error(`${label}必填`);
  }
  return parsed;
}

function optionalDate(value: unknown, label: string): string | null {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) {
    return null;
  }
  if (!DATE_PATTERN.test(raw) || Number.isNaN(new Date(`${raw}T00:00:00Z`).getTime())) {
    throw new Error(`${label}格式必须是 YYYY-MM-DD`);
  }
  return raw;
}

function requiredDate(value: unknown, label: string): string {
  const parsed = optionalDate(value, label);
  if (!parsed) {
    throw new Error(`${label}必填`);
  }
  return parsed;
}

function currency(value: unknown, fallback = "CNY"): string {
  const raw = text(value, 3).toUpperCase();
  if (!raw) {
    return fallback;
  }
  if (!CURRENCY_PATTERN.test(raw)) {
    throw new Error("币种必须是三位字母代码");
  }
  return raw;
}

async function requireSampleWrite(
  client: PoolClient,
  context: UserContext,
  departmentId: string | null,
  ownerUserId?: string | null,
): Promise<void> {
  await requireContextPermission(client, context, "trade:sample_write", {
    kind: "department",
    id: context.activeDepartmentId ?? undefined,
    departmentId,
    ownerUserId: ownerUserId ?? context.userId,
  });
}

/** 样品台账：新增/编辑（来样登记与样品查询共用） */
export async function saveSample(input: {
  id?: string;
  code: string;
  cnName: string;
  enName: string;
  spec: string;
  unit: string;
  warehouse: string;
  qtyOnHand: string;
  source: string;
  accountId: string;
  supplierName: string;
  barcode: string;
  unitPrice: string;
  currency: string;
  receivedAt: string;
  expiresAt: string;
  remark: string;
}): Promise<SampleActionResult> {
  try {
    const cnName = text(input.cnName, 120);
    if (!cnName) {
      throw new Error("中文品名必填");
    }
    const source = (SAMPLE_SOURCES as string[]).includes(input.source)
      ? (input.source as SampleSource)
      : "customer";
    const qtyOnHand = optionalNumber(input.qtyOnHand, "库存数量", 1_000_000) ?? 0;
    const unitPrice = optionalNumber(input.unitPrice, "单价", 100_000_000);
    const accountId = uuid(input.accountId);
    const currencyCode = currency(input.currency, "CNY");
    const receivedAt = optionalDate(input.receivedAt, "来样时间");
    const expiresAt = optionalDate(input.expiresAt, "到期时间");
    const sampleId = uuid(input.id ?? "");

    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    let savedId = sampleId;
    await withUserContext(context, async (client) => {
      if (sampleId) {
        const current = await client.query<{
          department_id: string;
          created_by: string | null;
          code: string;
        }>(
          "select department_id, created_by, code from samples where id = $1 and tenant_id = $2",
          [sampleId, context.tenantId],
        );
        if (!current.rows[0]) {
          throw new Error("样品不存在或你无权修改");
        }
        await requireSampleWrite(client, context, current.rows[0].department_id);
        await client.query(
          `update samples
              set code = $1, cn_name = $2, en_name = $3, spec = $4, unit = $5,
                  warehouse = $6, qty_on_hand = $7, source = $8, account_id = $9,
                  supplier_name = $10, barcode = $11, unit_price = $12, currency = $13,
                  received_at = $14, expires_at = $15, remark = $16, updated_at = now()
            where id = $17 and tenant_id = $18`,
          [
            text(input.code, 48) || current.rows[0].code,
            cnName,
            text(input.enName, 120) || null,
            text(input.spec, 200) || null,
            text(input.unit, 20) || "个",
            text(input.warehouse, 60) || null,
            qtyOnHand,
            source,
            accountId || null,
            text(input.supplierName, 120) || null,
            text(input.barcode, 60) || null,
            unitPrice,
            currencyCode,
            receivedAt,
            expiresAt,
            text(input.remark, 500) || null,
            sampleId,
            context.tenantId,
          ],
        );
      } else {
        await requireSampleWrite(client, context, context.activeDepartmentId);
        const generated = await client.query<{ code: string }>(
          "select app.next_trade_code($1, 'sample') as code",
          [context.tenantId],
        );
        const inserted = await client.query<{ id: string }>(
          `insert into samples (
             tenant_id, department_id, code, cn_name, en_name, spec, unit, warehouse,
             qty_on_hand, source, account_id, supplier_name, barcode, unit_price,
             currency, received_at, expires_at, remark, created_by
           ) values (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
             $16, $17, $18, $19
           )
           returning id`,
          [
            context.tenantId,
            context.activeDepartmentId,
            text(input.code, 48) || generated.rows[0]?.code || "",
            cnName,
            text(input.enName, 120) || null,
            text(input.spec, 200) || null,
            text(input.unit, 20) || "个",
            text(input.warehouse, 60) || null,
            qtyOnHand,
            source,
            accountId || null,
            text(input.supplierName, 120) || null,
            text(input.barcode, 60) || null,
            unitPrice,
            currencyCode,
            receivedAt,
            expiresAt,
            text(input.remark, 500) || null,
            context.userId,
          ],
        );
        savedId = inserted.rows[0]?.id ?? "";
        if (!savedId) {
          throw new Error("样品登记失败");
        }
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: context.activeDepartmentId,
        action: sampleId ? "sample.updated" : "sample.created",
        targetType: "sample",
        targetId: savedId,
      });
    });

    revalidatePath("/crm/samples/inbound");
    revalidatePath("/crm/samples");
    return { ok: true, message: sampleId ? "样品已更新" : "样品已登记", id: savedId };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 删除样品：已确认出库的样品不允许删除，避免库存账实不符 */
export async function deleteSample(sampleId: string): Promise<SampleActionResult> {
  try {
    const id = uuid(sampleId);
    if (!id) {
      throw new Error("缺少样品标识");
    }

    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    await withUserContext(context, async (client) => {
      const current = await client.query<{ department_id: string }>(
        "select department_id from samples where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      if (!current.rows[0]) {
        throw new Error("样品不存在或你无权删除");
      }
      await requireSampleWrite(client, context, current.rows[0].department_id);

      const used = await client.query<{ total: number }>(
        `select count(*)::int as total
           from sample_outbound_items i
           join sample_outbounds o on o.id = i.outbound_id
          where i.sample_id = $1 and i.tenant_id = $2 and o.status = 'confirmed'`,
        [id, context.tenantId],
      );
      if ((used.rows[0]?.total ?? 0) > 0) {
        throw new Error("该样品存在已确认出库记录，请先归还再删除");
      }

      await client.query("delete from samples where id = $1 and tenant_id = $2", [
        id,
        context.tenantId,
      ]);
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: current.rows[0].department_id,
        action: "sample.deleted",
        targetType: "sample",
        targetId: id,
      });
    });

    revalidatePath("/crm/samples/inbound");
    return { ok: true, message: "样品已删除" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

function parseShipmentItems(items: SampleShipmentItemRow[]): SampleShipmentItemRow[] {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("请至少添加一条寄样明细");
  }
  if (items.length > MAX_ITEMS) {
    throw new Error(`寄样明细最多 ${MAX_ITEMS} 条`);
  }
  return items.map((item, index) => {
    const name = text(item.name, 200);
    if (!name) {
      throw new Error(`第 ${index + 1} 行品名必填`);
    }
    const qty = requiredNumber(item.qty, `第 ${index + 1} 行数量`, 1_000_000);
    if (qty <= 0) {
      throw new Error(`第 ${index + 1} 行数量必须大于 0`);
    }
    return {
      sampleId: uuid(item.sampleId),
      name,
      spec: text(item.spec, 200),
      qty: String(qty),
      unit: text(item.unit, 20) || "个",
      unitPrice: String(optionalNumber(item.unitPrice, `第 ${index + 1} 行单价`, 100_000_000) ?? 0),
      remark: text(item.remark, 300),
    };
  });
}

/** 寄样单：新增/编辑表头与明细（仅在已登记/备样中可改） */
export async function saveSampleShipment(input: {
  id?: string;
  targetType: string;
  accountId: string;
  contactId: string;
  supplierName: string;
  salesUserId: string;
  shipDate: string;
  courierCompany: string;
  courierType: string;
  payer: string;
  courierFee: string;
  trackingNo: string;
  senderName: string;
  senderPhone: string;
  senderAddress: string;
  receiverName: string;
  receiverPhone: string;
  receiverAddress: string;
  destination: string;
  postcode: string;
  currency: string;
  fxRate: string;
  sampleFee: string;
  grossWeight: string;
  remark: string;
  items: SampleShipmentItemRow[];
}): Promise<SampleActionResult> {
  try {
    const targetType = (SAMPLE_TARGETS as readonly string[]).includes(input.targetType)
      ? (input.targetType as (typeof SAMPLE_TARGETS)[number])
      : "customer";
    const items = parseShipmentItems(input.items);
    const receiverName = text(input.receiverName, 120);
    const accountId = uuid(input.accountId);
    const contactId = uuid(input.contactId);
    const salesUserId = uuid(input.salesUserId);
    if (targetType === "customer" && !accountId && !receiverName) {
      throw new Error("给客户寄样需要选择客户或填写收件人");
    }
    if (targetType === "supplier" && !text(input.supplierName, 120) && !receiverName) {
      throw new Error("给供应商寄样需要填写供应商名称或收件人");
    }
    const currencyCode = currency(input.currency, "USD");
    const fxRate = optionalNumber(input.fxRate, "汇率", 1_000_000) ?? 1;
    const courierFee = optionalNumber(input.courierFee, "快递费", 100_000_000) ?? 0;
    const sampleFee = optionalNumber(input.sampleFee, "样品费", 100_000_000) ?? 0;
    const grossWeight = optionalNumber(input.grossWeight, "重量", 1_000_000);
    const shipDate = optionalDate(input.shipDate, "寄出日期");
    const shipmentId = uuid(input.id ?? "");

    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    let savedId = shipmentId;
    await withUserContext(context, async (client) => {
      let departmentId = context.activeDepartmentId;
      if (shipmentId) {
        const current = await client.query<{
          department_id: string;
          status: SampleShipmentStatus;
          sales_user_id: string | null;
        }>(
          "select department_id, status, sales_user_id from sample_shipments where id = $1 and tenant_id = $2",
          [shipmentId, context.tenantId],
        );
        const row = current.rows[0];
        if (!row) {
          throw new Error("寄样单不存在或你无权修改");
        }
        if (!["requested", "preparing", "rejected"].includes(row.status)) {
          throw new Error("只有已登记、备样中或已驳回的寄样单可以修改");
        }
        departmentId = row.department_id;
        await requireSampleWrite(client, context, row.department_id, row.sales_user_id);
        await client.query(
          `update sample_shipments
              set target_type = $1, account_id = $2, contact_id = $3, supplier_name = $4,
                  sales_user_id = $5, ship_date = $6, courier_company = $7, courier_type = $8,
                  payer = $9, courier_fee = $10, tracking_no = $11, sender_name = $12,
                  sender_phone = $13, sender_address = $14, receiver_name = $15,
                  receiver_phone = $16, receiver_address = $17, destination = $18,
                  postcode = $19, currency = $20, fx_rate = $21, sample_fee = $22,
                  gross_weight = $23, remark = $24, updated_at = now()
            where id = $25 and tenant_id = $26`,
          [
            targetType,
            accountId || null,
            contactId || null,
            text(input.supplierName, 120) || null,
            salesUserId || context.userId,
            shipDate,
            text(input.courierCompany, 80) || null,
            text(input.courierType, 40) || null,
            text(input.payer, 40) || null,
            courierFee,
            text(input.trackingNo, 80) || null,
            text(input.senderName, 80) || null,
            text(input.senderPhone, 40) || null,
            text(input.senderAddress, 300) || null,
            receiverName || null,
            text(input.receiverPhone, 40) || null,
            text(input.receiverAddress, 300) || null,
            text(input.destination, 120) || null,
            text(input.postcode, 20) || null,
            currencyCode,
            fxRate,
            sampleFee,
            grossWeight,
            text(input.remark, 500) || null,
            shipmentId,
            context.tenantId,
          ],
        );
        await client.query(
          "delete from sample_shipment_items where shipment_id = $1 and tenant_id = $2",
          [shipmentId, context.tenantId],
        );
      } else {
        await requireSampleWrite(client, context, departmentId);
        const generated = await client.query<{ code: string }>(
          "select app.next_trade_code($1, 'sample') as code",
          [context.tenantId],
        );
        const inserted = await client.query<{ id: string }>(
          `insert into sample_shipments (
             tenant_id, department_id, code, target_type, status, account_id, contact_id,
             supplier_name, sales_user_id, ship_date, courier_company, courier_type, payer,
             courier_fee, tracking_no, sender_name, sender_phone, sender_address,
             receiver_name, receiver_phone, receiver_address, destination, postcode,
             currency, fx_rate, sample_fee, gross_weight, remark, created_by
           ) values (
             $1, $2, $3, $4, 'requested', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
             $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28
           )
           returning id`,
          [
            context.tenantId,
            departmentId,
            generated.rows[0]?.code ?? "",
            targetType,
            accountId || null,
            contactId || null,
            text(input.supplierName, 120) || null,
            salesUserId || context.userId,
            shipDate,
            text(input.courierCompany, 80) || null,
            text(input.courierType, 40) || null,
            text(input.payer, 40) || null,
            courierFee,
            text(input.trackingNo, 80) || null,
            text(input.senderName, 80) || null,
            text(input.senderPhone, 40) || null,
            text(input.senderAddress, 300) || null,
            receiverName || null,
            text(input.receiverPhone, 40) || null,
            text(input.receiverAddress, 300) || null,
            text(input.destination, 120) || null,
            text(input.postcode, 20) || null,
            currencyCode,
            fxRate,
            sampleFee,
            grossWeight,
            text(input.remark, 500) || null,
            context.userId,
          ],
        );
        savedId = inserted.rows[0]?.id ?? "";
        if (!savedId) {
          throw new Error("寄样单创建失败");
        }
      }

      for (const [index, item] of items.entries()) {
        const amount = Number(item.qty) * Number(item.unitPrice || 0);
        await client.query(
          `insert into sample_shipment_items (
             tenant_id, shipment_id, sample_id, line_no, name, spec, qty, unit,
             unit_price, amount, remark
           ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            context.tenantId,
            savedId,
            item.sampleId || null,
            index + 1,
            item.name,
            item.spec || null,
            Number(item.qty),
            item.unit,
            Number(item.unitPrice || 0),
            amount,
            item.remark || null,
          ],
        );
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: shipmentId ? "sample.shipment.updated" : "sample.shipment.created",
        targetType: "sample_shipment",
        targetId: savedId,
      });
    });

    revalidatePath("/crm/samples");
    revalidatePath("/crm/archives");
    return { ok: true, message: shipmentId ? "寄样单已更新" : "寄样单已登记", id: savedId };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 寄样单状态推进：寄出 / 签收 / 退回 / 作废 */
export async function updateSampleShipmentStatus(
  shipmentId: string,
  action: SampleShipmentAction,
): Promise<SampleActionResult> {
  try {
    const id = uuid(shipmentId);
    const transition = SHIPMENT_TRANSITION[action];
    if (!id || !transition) {
      throw new Error("缺少寄样单标识或动作");
    }

    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    await withUserContext(context, async (client) => {
      const current = await client.query<{
        department_id: string;
        status: SampleShipmentStatus;
        sales_user_id: string | null;
      }>(
        "select department_id, status, sales_user_id from sample_shipments where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      const row = current.rows[0];
      if (!row) {
        throw new Error("寄样单不存在或你无权操作");
      }
      await requireSampleWrite(client, context, row.department_id, row.sales_user_id);
      if (!transition.from.includes(row.status)) {
        throw new Error("当前状态不允许该操作，请刷新后重试");
      }

      // 寄出扣减样品库存，退回加回库存：与出库借用保持同一套账实一致规则
      if (transition.to === "shipped") {
        const items = await client.query<{
          sample_id: string;
          code: string;
          qty: string;
          qty_on_hand: string;
        }>(
          `select i.sample_id, s.code, i.qty::text as qty, s.qty_on_hand::text as qty_on_hand
             from sample_shipment_items i
             join samples s on s.id = i.sample_id
            where i.shipment_id = $1 and i.tenant_id = $2
            order by i.line_no
            for update of s`,
          [id, context.tenantId],
        );
        for (const item of items.rows) {
          if (Number(item.qty) > Number(item.qty_on_hand)) {
            throw new Error(`样品 ${item.code} 库存不足（现有 ${item.qty_on_hand}），请先补货或调整寄样数量`);
          }
        }
        for (const item of items.rows) {
          await client.query(
            "update samples set qty_on_hand = qty_on_hand - $1, updated_at = now() where id = $2 and tenant_id = $3",
            [Number(item.qty), item.sample_id, context.tenantId],
          );
        }
      } else if (transition.to === "returned") {
        const items = await client.query<{ sample_id: string; qty: string }>(
          `select sample_id, qty::text as qty
             from sample_shipment_items
            where shipment_id = $1 and tenant_id = $2 and sample_id is not null
            order by line_no`,
          [id, context.tenantId],
        );
        for (const item of items.rows) {
          await client.query(
            "update samples set qty_on_hand = qty_on_hand + $1, updated_at = now() where id = $2 and tenant_id = $3",
            [Number(item.qty), item.sample_id, context.tenantId],
          );
        }
      }

      await client.query(
        `update sample_shipments
            set status = $1,
                ship_date = case when $1 = 'shipped' then coalesce(ship_date, current_date) else ship_date end,
                updated_at = now()
          where id = $2 and tenant_id = $3`,
        [transition.to, id, context.tenantId],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: row.department_id,
        action: `sample.shipment.${action}`,
        targetType: "sample_shipment",
        targetId: id,
      });
    });

    revalidatePath("/crm/samples");
    revalidatePath("/crm/archives");
    return { ok: true, message: transition.label };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 删除寄样单：只有已登记或备样中的单据可删除 */
export async function deleteSampleShipment(shipmentId: string): Promise<SampleActionResult> {
  try {
    const id = uuid(shipmentId);
    if (!id) {
      throw new Error("缺少寄样单标识");
    }

    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    await withUserContext(context, async (client) => {
      const current = await client.query<{
        department_id: string;
        status: SampleShipmentStatus;
        sales_user_id: string | null;
      }>(
        "select department_id, status, sales_user_id from sample_shipments where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      const row = current.rows[0];
      if (!row) {
        throw new Error("寄样单不存在或你无权删除");
      }
      await requireSampleWrite(client, context, row.department_id, row.sales_user_id);
      if (!["requested", "preparing", "cancelled", "rejected"].includes(row.status)) {
        throw new Error("已寄出的寄样单不能删除，请先作废或退回");
      }
      await client.query("delete from sample_shipments where id = $1 and tenant_id = $2", [
        id,
        context.tenantId,
      ]);
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: row.department_id,
        action: "sample.shipment.deleted",
        targetType: "sample_shipment",
        targetId: id,
      });
    });

    revalidatePath("/crm/samples");
    revalidatePath("/crm/archives");
    return { ok: true, message: "寄样单已删除" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 样品出库单：新增/编辑（仅草稿可改），确认出库时扣减库存 */
export async function saveSampleOutbound(input: {
  id?: string;
  borrowDate: string;
  borrowerUserId: string;
  warehouse: string;
  remark: string;
  items: { sampleId: string; qty: string }[];
}): Promise<SampleActionResult> {
  try {
    const borrowDate = requiredDate(input.borrowDate, "借用日期");
    const items = (Array.isArray(input.items) ? input.items : []).map((item, index) => {
      const sampleId = uuid(item.sampleId);
      if (!sampleId) {
        throw new Error(`第 ${index + 1} 行请选择样品`);
      }
      const qty = requiredNumber(item.qty, `第 ${index + 1} 行数量`, 1_000_000);
      if (qty <= 0) {
        throw new Error(`第 ${index + 1} 行数量必须大于 0`);
      }
      return { sampleId, qty };
    });
    if (items.length === 0) {
      throw new Error("请至少添加一条出库明细");
    }
    if (items.length > MAX_ITEMS) {
      throw new Error(`出库明细最多 ${MAX_ITEMS} 条`);
    }
    const merged = new Map<string, number>();
    for (const item of items) {
      merged.set(item.sampleId, (merged.get(item.sampleId) ?? 0) + item.qty);
    }
    const outboundId = uuid(input.id ?? "");
    const borrowerUserId = uuid(input.borrowerUserId);

    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    let savedId = outboundId;
    await withUserContext(context, async (client) => {
      let departmentId = context.activeDepartmentId;
      if (outboundId) {
        const current = await client.query<{ department_id: string; status: SampleOutboundStatus }>(
          "select department_id, status from sample_outbounds where id = $1 and tenant_id = $2",
          [outboundId, context.tenantId],
        );
        const row = current.rows[0];
        if (!row) {
          throw new Error("出库单不存在或你无权修改");
        }
        if (row.status !== "draft") {
          throw new Error("只有草稿出库单可以修改");
        }
        departmentId = row.department_id;
        await requireSampleWrite(client, context, row.department_id);
        await client.query(
          `update sample_outbounds
              set borrow_date = $1, borrower_user_id = $2, warehouse = $3, remark = $4,
                  updated_at = now()
            where id = $5 and tenant_id = $6`,
          [
            borrowDate,
            borrowerUserId || null,
            text(input.warehouse, 60) || null,
            text(input.remark, 300) || null,
            outboundId,
            context.tenantId,
          ],
        );
        await client.query(
          "delete from sample_outbound_items where outbound_id = $1 and tenant_id = $2",
          [outboundId, context.tenantId],
        );
      } else {
        await requireSampleWrite(client, context, departmentId);
        const generated = await client.query<{ code: string }>(
          "select app.next_trade_code($1, 'sample') as code",
          [context.tenantId],
        );
        const inserted = await client.query<{ id: string }>(
          `insert into sample_outbounds (
             tenant_id, department_id, code, borrow_date, borrower_user_id, warehouse,
             remark, created_by
           ) values ($1, $2, $3, $4, $5, $6, $7, $8)
           returning id`,
          [
            context.tenantId,
            departmentId,
            generated.rows[0]?.code ?? "",
            borrowDate,
            borrowerUserId || null,
            text(input.warehouse, 60) || null,
            text(input.remark, 300) || null,
            context.userId,
          ],
        );
        savedId = inserted.rows[0]?.id ?? "";
        if (!savedId) {
          throw new Error("出库单创建失败");
        }
      }

      let lineNo = 0;
      for (const [sampleId, qty] of merged) {
        lineNo += 1;
        await client.query(
          `insert into sample_outbound_items (tenant_id, outbound_id, sample_id, line_no, qty)
           values ($1, $2, $3, $4, $5)`,
          [context.tenantId, savedId, sampleId, lineNo, qty],
        );
      }

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId,
        action: outboundId ? "sample.outbound.updated" : "sample.outbound.created",
        targetType: "sample_outbound",
        targetId: savedId,
      });
    });

    revalidatePath("/crm/samples/outbound");
    return { ok: true, message: outboundId ? "出库单已更新" : "出库单已创建", id: savedId };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 确认出库：逐条扣减库存，库存不足直接拒绝，整单回滚 */
export async function confirmSampleOutbound(outboundId: string): Promise<SampleActionResult> {
  try {
    const id = uuid(outboundId);
    if (!id) {
      throw new Error("缺少出库单标识");
    }

    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    await withUserContext(context, async (client) => {
      const current = await client.query<{ department_id: string; status: SampleOutboundStatus }>(
        "select department_id, status from sample_outbounds where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      const row = current.rows[0];
      if (!row) {
        throw new Error("出库单不存在或你无权操作");
      }
      await requireSampleWrite(client, context, row.department_id);
      if (row.status !== "draft") {
        throw new Error("只有草稿出库单可以确认出库");
      }

      const items = await client.query<{ sample_id: string; code: string; qty: string; qty_on_hand: string }>(
        `select i.sample_id, s.code, i.qty::text as qty, s.qty_on_hand::text as qty_on_hand
           from sample_outbound_items i
           join samples s on s.id = i.sample_id
          where i.outbound_id = $1 and i.tenant_id = $2
          order by i.line_no
          for update of s`,
        [id, context.tenantId],
      );
      if (items.rows.length === 0) {
        throw new Error("出库单没有明细，无法确认");
      }
      for (const item of items.rows) {
        if (Number(item.qty) > Number(item.qty_on_hand)) {
          throw new Error(`样品 ${item.code} 库存不足（现有 ${item.qty_on_hand}）`);
        }
      }
      for (const item of items.rows) {
        await client.query(
          "update samples set qty_on_hand = qty_on_hand - $1, updated_at = now() where id = $2 and tenant_id = $3",
          [Number(item.qty), item.sample_id, context.tenantId],
        );
      }
      await client.query(
        "update sample_outbounds set status = 'confirmed', updated_at = now() where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: row.department_id,
        action: "sample.outbound.confirmed",
        targetType: "sample_outbound",
        targetId: id,
      });
    });

    revalidatePath("/crm/samples/outbound");
    revalidatePath("/crm/samples/inbound");
    return { ok: true, message: "已确认出库并扣减库存" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 归还：把已确认出库的数量加回库存 */
export async function returnSampleOutbound(outboundId: string): Promise<SampleActionResult> {
  try {
    const id = uuid(outboundId);
    if (!id) {
      throw new Error("缺少出库单标识");
    }

    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    await withUserContext(context, async (client) => {
      const current = await client.query<{ department_id: string; status: SampleOutboundStatus }>(
        "select department_id, status from sample_outbounds where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      const row = current.rows[0];
      if (!row) {
        throw new Error("出库单不存在或你无权操作");
      }
      await requireSampleWrite(client, context, row.department_id);
      if (row.status !== "confirmed") {
        throw new Error("只有已出库的单据可以归还");
      }

      const items = await client.query<{ sample_id: string; qty: string }>(
        `select sample_id, qty::text as qty
           from sample_outbound_items
          where outbound_id = $1 and tenant_id = $2`,
        [id, context.tenantId],
      );
      for (const item of items.rows) {
        await client.query(
          "update samples set qty_on_hand = qty_on_hand + $1, updated_at = now() where id = $2 and tenant_id = $3",
          [Number(item.qty), item.sample_id, context.tenantId],
        );
      }
      await client.query(
        "update sample_outbounds set status = 'returned', updated_at = now() where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );

      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: row.department_id,
        action: "sample.outbound.returned",
        targetType: "sample_outbound",
        targetId: id,
      });
    });

    revalidatePath("/crm/samples/outbound");
    revalidatePath("/crm/samples/inbound");
    return { ok: true, message: "已归还并回补库存" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}

/** 删除出库单：只有草稿可删除 */
export async function deleteSampleOutbound(outboundId: string): Promise<SampleActionResult> {
  try {
    const id = uuid(outboundId);
    if (!id) {
      throw new Error("缺少出库单标识");
    }

    const session = await requireSession();
    const requestId = (await headers()).get("x-request-id") ?? undefined;
    const context = await resolveUserContext(session.userId, requestId);

    await withUserContext(context, async (client) => {
      const current = await client.query<{ department_id: string; status: SampleOutboundStatus }>(
        "select department_id, status from sample_outbounds where id = $1 and tenant_id = $2",
        [id, context.tenantId],
      );
      const row = current.rows[0];
      if (!row) {
        throw new Error("出库单不存在或你无权删除");
      }
      await requireSampleWrite(client, context, row.department_id);
      if (row.status !== "draft") {
        throw new Error("只能删除草稿出库单");
      }
      await client.query("delete from sample_outbounds where id = $1 and tenant_id = $2", [
        id,
        context.tenantId,
      ]);
      await auditInTx(client, context, {
        actorUserId: context.userId,
        departmentId: row.department_id,
        action: "sample.outbound.deleted",
        targetType: "sample_outbound",
        targetId: id,
      });
    });

    revalidatePath("/crm/samples/outbound");
    return { ok: true, message: "出库单已删除" };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}
