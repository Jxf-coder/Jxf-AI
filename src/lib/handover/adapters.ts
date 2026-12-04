import type { PoolClient } from "pg";

/**
 * 资产交接适配器。
 *
 * 按「表/列存在才生效」实现：知识资产（M2 `assets`）与智能体（M2 `ai_employees`）
 * 的表与 `created_by` 列已在 `db/migrations/0008_knowledge_base.sql` 建立，RLS 已在
 * `db/policies/017_knowledge_rls.sql` 启用，因此正常情况下直接按 `created_by` 列出与转移；
 * 仅当表/列缺失（旧库或隔离环境）时返回空列表，移出流程不受影响，且无需改审批状态机。
 */
export interface HandoverAsset {
  assetType: string;
  assetId: string;
  label: string;
}

export interface AssetAdapter {
  assetType: string;
  label: string;
  /** 返回该成员名下需要交接的资产；表未建时返回空数组 */
  listBlocking(client: PoolClient, userId: string): Promise<HandoverAsset[]>;
  /** 审批通过时把单条资产转移给接收人 */
  transfer(
    client: PoolClient,
    assetId: string,
    fromUserId: string,
    toUserId: string,
  ): Promise<void>;
}

async function hasTable(client: PoolClient, table: string): Promise<boolean> {
  const { rows } = await client.query<{ present: boolean }>(
    "select to_regclass($1) is not null as present",
    [`public.${table}`],
  );
  return Boolean(rows[0]?.present);
}

async function hasColumn(client: PoolClient, table: string, column: string): Promise<boolean> {
  const { rows } = await client.query<{ present: boolean }>(
    `select exists (
       select 1 from information_schema.columns
        where table_schema = 'public' and table_name = $1 and column_name = $2
     ) as present`,
    [table, column],
  );
  return Boolean(rows[0]?.present);
}

/** 知识资产（M2 assets 表） */
export const knowledgeAdapter: AssetAdapter = {
  assetType: "knowledge",
  label: "知识资产",
  async listBlocking(client, userId) {
    if (!(await hasTable(client, "assets")) || !(await hasColumn(client, "assets", "created_by"))) {
      return [];
    }
    const { rows } = await client.query<{ id: string; title: string | null }>(
      "select id::text as id, title from assets where created_by = $1 order by id",
      [userId],
    );
    return rows.map((row) => ({
      assetType: knowledgeAdapter.assetType,
      assetId: row.id,
      label: row.title?.trim() || `知识资产 ${row.id.slice(0, 8)}`,
    }));
  },
  async transfer(client, assetId, fromUserId, toUserId) {
    if (!(await hasTable(client, "assets"))) {
      return;
    }
    await client.query(
      "update assets set created_by = $2 where id = $1::uuid and created_by = $3",
      [assetId, toUserId, fromUserId],
    );
  },
};

/** 智能体资产（M2 ai_employees 表） */
export const agentAdapter: AssetAdapter = {
  assetType: "agent",
  label: "智能体",
  async listBlocking(client, userId) {
    if (!(await hasTable(client, "ai_employees")) || !(await hasColumn(client, "ai_employees", "created_by"))) {
      return [];
    }
    const { rows } = await client.query<{ id: string; name: string | null }>(
      "select id::text as id, name from ai_employees where created_by = $1 order by id",
      [userId],
    );
    return rows.map((row) => ({
      assetType: agentAdapter.assetType,
      assetId: row.id,
      label: row.name?.trim() || `智能体 ${row.id.slice(0, 8)}`,
    }));
  },
  async transfer(client, assetId, fromUserId, toUserId) {
    if (!(await hasTable(client, "ai_employees"))) {
      return;
    }
    await client.query(
      "update ai_employees set created_by = $2 where id = $1::uuid and created_by = $3",
      [assetId, toUserId, fromUserId],
    );
  },
};

/**
 * 客户档案（私海）。
 * 公海与重点池没有负责人，不属于个人资产；交接只改 owner_user_id，
 * 保持 pool_status = 'private'，不改变客户所处的池状态。
 */
export const crmAccountAdapter: AssetAdapter = {
  assetType: "crm_account",
  label: "客户档案",
  async listBlocking(client, userId) {
    if (
      !(await hasTable(client, "crm_accounts")) ||
      !(await hasColumn(client, "crm_accounts", "owner_user_id"))
    ) {
      return [];
    }
    const { rows } = await client.query<{ id: string; code: string | null; name: string | null }>(
      `select id::text as id, code, name
         from crm_accounts
        where owner_user_id = $1
          and pool_status = 'private'
          and archived_at is null
          and merged_into_id is null
        order by code`,
      [userId],
    );
    return rows.map((row) => ({
      assetType: crmAccountAdapter.assetType,
      assetId: row.id,
      label: row.code?.trim() ? `${row.code} · ${row.name ?? ""}`.trim() : row.name?.trim() || row.id,
    }));
  },
  async transfer(client, assetId, fromUserId, toUserId) {
    if (!(await hasTable(client, "crm_accounts"))) {
      return;
    }
    await client.query(
      `update crm_accounts
          set owner_user_id = $2,
              updated_at = now()
        where id = $1::uuid
          and owner_user_id = $3
          and pool_status = 'private'`,
      [assetId, toUserId, fromUserId],
    );
  },
};

/** 合同：交接只改业务员归属，审批状态、金额与版本快照保持不变 */
export const contractAdapter: AssetAdapter = {
  assetType: "contract",
  label: "合同",
  async listBlocking(client, userId) {
    if (
      !(await hasTable(client, "contracts")) ||
      !(await hasColumn(client, "contracts", "sales_user_id"))
    ) {
      return [];
    }
    const { rows } = await client.query<{ id: string; code: string | null }>(
      `select id::text as id, code
         from contracts
        where sales_user_id = $1
          and status <> 'archived'
        order by code`,
      [userId],
    );
    return rows.map((row) => ({
      assetType: contractAdapter.assetType,
      assetId: row.id,
      label: row.code?.trim() || `合同 ${row.id.slice(0, 8)}`,
    }));
  },
  async transfer(client, assetId, fromUserId, toUserId) {
    if (!(await hasTable(client, "contracts"))) {
      return;
    }
    await client.query(
      `update contracts
          set sales_user_id = $2,
              updated_at = now()
        where id = $1::uuid
          and sales_user_id = $3
          and status <> 'archived'`,
      [assetId, toUserId, fromUserId],
    );
  },
};

/** 寄样单：业务员与创建人两列都参与可见性，交接时把指向原成员的那一列改派 */
export const sampleShipmentAdapter: AssetAdapter = {
  assetType: "sample_shipment",
  label: "寄样单",
  async listBlocking(client, userId) {
    if (
      !(await hasTable(client, "sample_shipments")) ||
      !(await hasColumn(client, "sample_shipments", "sales_user_id"))
    ) {
      return [];
    }
    const { rows } = await client.query<{ id: string; code: string | null }>(
      `select id::text as id, code
         from sample_shipments
        where sales_user_id = $1 or created_by = $1
        order by code`,
      [userId],
    );
    return rows.map((row) => ({
      assetType: sampleShipmentAdapter.assetType,
      assetId: row.id,
      label: row.code?.trim() || `寄样单 ${row.id.slice(0, 8)}`,
    }));
  },
  async transfer(client, assetId, fromUserId, toUserId) {
    if (!(await hasTable(client, "sample_shipments"))) {
      return;
    }
    await client.query(
      `update sample_shipments
          set sales_user_id = case when sales_user_id = $3 then $2::uuid else sales_user_id end,
              created_by = case when created_by = $3 then $2::uuid else created_by end,
              updated_at = now()
        where id = $1::uuid
          and (sales_user_id = $3 or created_by = $3)`,
      [assetId, toUserId, fromUserId],
    );
  },
};

/** 提醒：只交接未处理的提醒，已办历史保留原负责人 */
export const reminderAdapter: AssetAdapter = {
  assetType: "reminder",
  label: "提醒",
  async listBlocking(client, userId) {
    if (
      !(await hasTable(client, "reminders")) ||
      !(await hasColumn(client, "reminders", "assignee_user_id"))
    ) {
      return [];
    }
    const { rows } = await client.query<{ id: string; summary: string | null }>(
      `select id::text as id, summary
         from reminders
        where assignee_user_id = $1
          and status in ('open', 'snoozed')
          and department_id is not null
        order by due_at nulls last, id`,
      [userId],
    );
    return rows.map((row) => ({
      assetType: reminderAdapter.assetType,
      assetId: row.id,
      label: row.summary?.trim() || `提醒 ${row.id.slice(0, 8)}`,
    }));
  },
  async transfer(client, assetId, fromUserId, toUserId) {
    if (!(await hasTable(client, "reminders"))) {
      return;
    }
    await client.query(
      `update reminders
          set assignee_user_id = $2,
              updated_at = now()
        where id = $1::uuid
          and assignee_user_id = $3
          and status in ('open', 'snoozed')
          and department_id is not null`,
      [assetId, toUserId, fromUserId],
    );
  },
};
/** 报价单：交接只改业务员归属，金额、审批与版本快照保持不变 */
export const quoteAdapter: AssetAdapter = {
  assetType: "quote",
  label: "报价单",
  async listBlocking(client, userId) {
    if (
      !(await hasTable(client, "quotes")) ||
      !(await hasColumn(client, "quotes", "sales_user_id"))
    ) {
      return [];
    }
    const { rows } = await client.query<{ id: string; code: string | null }>(
      `select id::text as id, code
         from quotes
        where sales_user_id = $1
          and status <> 'archived'
        order by code`,
      [userId],
    );
    return rows.map((row) => ({
      assetType: quoteAdapter.assetType,
      assetId: row.id,
      label: row.code?.trim() || `报价单 ${row.id.slice(0, 8)}`,
    }));
  },
  async transfer(client, assetId, fromUserId, toUserId) {
    if (!(await hasTable(client, "quotes"))) {
      return;
    }
    await client.query(
      `update quotes
          set sales_user_id = $2,
              updated_at = now()
        where id = $1::uuid
          and sales_user_id = $3
          and status <> 'archived'`,
      [assetId, toUserId, fromUserId],
    );
  },
};
