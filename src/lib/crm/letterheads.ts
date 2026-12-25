/**
 * 企业抬头库的读取接口（唯一出口）。
 *
 * 供「组织架构 - 企业设置」Tab 展示，也供后续「报价单」等单据模块直接复用：
 * - 读取必须在 `withUserContext` 事务内调用，使用传入的同一连接串行 await；
 * - 查询显式带 tenant_id，RLS 再做一层租户隔离；
 * - 保存单据时应通过 `toLetterheadSnapshot` 固化抬头快照，避免后续改抬头影响历史单据。
 */

import type { PoolClient } from "pg";

/** 企业抬头 LOGO：只用于单据信纸展示，2 MB 足够 */
export const LETTERHEAD_LOGO_MAX_BYTES = 2 * 1024 * 1024;
/** 公司公章：审批通过的合同预览与导出 PDF 自动加盖，2 MB 足够 */
export const LETTERHEAD_SEAL_MAX_BYTES = 2 * 1024 * 1024;

export const LETTERHEAD_LOGO_MIME_EXTENSION: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

export type CompanyLetterheadStatus = "active" | "inactive";

export interface CompanyLetterhead {
  id: string;
  /** 抬头名称 / 标识（列表与下拉框区分用） */
  name: string;
  /** 英文公司名称（单据信纸使用） */
  companyName: string;
  address: string;
  /** 英文注册地址：为空时回退 address */
  addressEn: string;
  /** 公司网址：已规范化为 https:// 开头的 URL，未填写为空串 */
  website: string;
  logoKey: string | null;
  logoMime: string | null;
  logoName: string | null;
  logoSize: number;
  /** 公司公章图片（透明 PNG 最佳），仅审批通过合同使用 */
  sealKey: string | null;
  sealMime: string | null;
  sealName: string | null;
  sealSize: number;
  isDefault: boolean;
  status: CompanyLetterheadStatus;
  sortOrder: number;
  updatedAt: string;
}

/**
 * 单据固化用的抬头快照（与抬头库解耦，历史单据不受后续修改影响）。
 * 对外邮箱 / 电话不随抬头固定，改由报价单选择成员「对外联系方式」后写入快照。
 */
export interface CompanyLetterheadSnapshot {
  letterheadId: string;
  name: string;
  companyName: string;
  address: string;
  addressEn: string;
  website: string;
  logoKey: string | null;
  logoMime: string | null;
  sealKey: string | null;
  sealMime: string | null;
  capturedAt: string;
}

interface LetterheadRow {
  id: string;
  name: string;
  company_name: string;
  address: string | null;
  address_en: string | null;
  website: string | null;
  logo_key: string | null;
  logo_mime: string | null;
  logo_name: string | null;
  logo_size_bytes: number | string | null;
  seal_key: string | null;
  seal_mime: string | null;
  seal_name: string | null;
  seal_size_bytes: number | string | null;
  is_default: boolean;
  status: string;
  sort_order: number | null;
  updated_at: Date | string;
}

const SELECT_COLUMNS = `id, name, company_name, address, address_en, website,
       logo_key, logo_mime, logo_name, logo_size_bytes,
       seal_key, seal_mime, seal_name, seal_size_bytes,
       is_default, status, sort_order, updated_at`;

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapRow(row: LetterheadRow): CompanyLetterhead {
  return {
    id: row.id,
    name: row.name,
    companyName: row.company_name,
    address: row.address ?? "",
    addressEn: row.address_en ?? "",
    website: row.website ?? "",
    logoKey: row.logo_key,
    logoMime: row.logo_mime,
    logoName: row.logo_name,
    logoSize: Number(row.logo_size_bytes ?? 0),
    sealKey: row.seal_key,
    sealMime: row.seal_mime,
    sealName: row.seal_name,
    sealSize: Number(row.seal_size_bytes ?? 0),
    isDefault: row.is_default,
    status: row.status === "inactive" ? "inactive" : "active",
    sortOrder: row.sort_order ?? 0,
    updatedAt: toIso(row.updated_at),
  };
}

/** 全部抬头：默认抬头置顶，其次按启用状态与排序号 */
export async function listCompanyLetterheads(
  client: PoolClient,
  tenantId: string,
): Promise<CompanyLetterhead[]> {
  const { rows } = await client.query<LetterheadRow>(
    `select ${SELECT_COLUMNS}
       from company_letterheads
      where tenant_id = $1
      order by is_default desc, (status = 'active') desc, sort_order, created_at`,
    [tenantId],
  );
  return rows.map(mapRow);
}

/** 默认抬头（仅启用状态；没有默认时返回 null） */
export async function getDefaultCompanyLetterhead(
  client: PoolClient,
  tenantId: string,
): Promise<CompanyLetterhead | null> {
  const { rows } = await client.query<LetterheadRow>(
    `select ${SELECT_COLUMNS}
       from company_letterheads
      where tenant_id = $1 and is_default and status = 'active'
      limit 1`,
    [tenantId],
  );
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function getCompanyLetterhead(
  client: PoolClient,
  tenantId: string,
  id: string,
): Promise<CompanyLetterhead | null> {
  const { rows } = await client.query<LetterheadRow>(
    `select ${SELECT_COLUMNS}
       from company_letterheads
      where tenant_id = $1 and id = $2`,
    [tenantId, id],
  );
  return rows[0] ? mapRow(rows[0]) : null;
}

/** 把抬头固化成快照：保存报价单等单据时调用，历史单据不再受抬头后续修改影响 */
export function toLetterheadSnapshot(record: CompanyLetterhead): CompanyLetterheadSnapshot {
  return {
    letterheadId: record.id,
    name: record.name,
    companyName: record.companyName,
    address: record.address,
    addressEn: record.addressEn,
    website: record.website,
    logoKey: record.logoKey,
    logoMime: record.logoMime,
    sealKey: record.sealKey,
    sealMime: record.sealMime,
    capturedAt: new Date().toISOString(),
  };
}
