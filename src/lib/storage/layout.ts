/**
 * 业务目录规范（唯一出口）。
 *
 * 所有落盘目录都集中在这里定义，避免各调用方各写一套前缀：
 *
 * | 业务                 | 目录                                                              | 生命周期                       |
 * | -------------------- | ----------------------------------------------------------------- | ------------------------------ |
 * | 产品图片（暂存）      | `uploads/<租户ID>/<用户ID>/product-image-staging/`                  | 绑定前临时存放，24h 未绑定清理   |
 * | 产品图片（正式）      | `uploads/<部门ID>/<产品ID>/image/`                                  | 绑定产品后长期保留               |
 * | 企业抬头 LOGO        | `uploads/<租户ID>/company-logos/`                                  | 租户级资产，替换成功后再删旧文件 |
 * | 报价单附件/证据/导出  | `uploads/<租户ID>/quotes/<报价单ID>/{documents,evidence,exports}/`  | 跟随报价单，删除记录时清理        |
 * | 邮件附件             | `uploads/mail/<账号ID>/<邮件ID>/`                                   | 跟随邮件                         |
 *
 * 目录段一律走 `safeSegment`，文件名一律走 `uniqueFilename`（清洗 + 时间戳/随机串防重名）。
 */

import { safeSegment, isUnderStoragePrefix, uniqueFilename, sanitizeFilename } from "@/lib/storage/keys";

export const PRODUCT_IMAGE_STAGING_FOLDER = "product-image-staging";

/** 统一拼 key：目录段已清洗，末段为文件名 */
function buildKey(directory: string[], filename: string): string {
  return [...directory, filename].join("/");
}

function tenantSegment(tenantId: string): string {
  return safeSegment(tenantId, "tenant");
}

/* ------------------------------- 产品图片 -------------------------------- */

/** 个人产品图片暂存目录前缀（部门段用租户 ID，二级段用用户 ID） */
export function productImageStagingPrefix(tenantId: string, userId: string): string {
  const directory = [
    "uploads",
    tenantSegment(tenantId),
    safeSegment(userId, "user"),
    PRODUCT_IMAGE_STAGING_FOLDER,
  ].join("/");
  return `${directory}/`;
}

/** 生成一次新的暂存 key（文件名自动清洗 + 时间戳/随机串防重名） */
export function productImageStagingKey(
  tenantId: string,
  userId: string,
  filename: string,
): string {
  return buildKey(
    [
      "uploads",
      tenantSegment(tenantId),
      safeSegment(userId, "user"),
      PRODUCT_IMAGE_STAGING_FOLDER,
    ],
    uniqueFilename(filename),
  );
}

/** 校验暂存 key 是否属于当前租户与当前用户，防止绑定他人文件 */
export function isProductImageStagingKey(key: string, tenantId: string, userId: string): boolean {
  return isUnderStoragePrefix(key, productImageStagingPrefix(tenantId, userId));
}

/** 产品图片正式目录：绑定成功后从暂存目录搬到这里 */
export function productImageKey(input: {
  departmentId: string;
  productId: string;
  filename: string;
}): string {
  return buildKey(
    ["uploads", safeSegment(input.departmentId, "dept"), safeSegment(input.productId, "product"), "image"],
    uniqueFilename(input.filename),
  );
}

/* ----------------------------- 企业抬头 LOGO ----------------------------- */

export function companyLogoPrefix(tenantId: string): string {
  return ["uploads", tenantSegment(tenantId), "company-logos"].join("/") + "/";
}

/** 租户级企业抬头 LOGO；替换时先落新文件、确认生效后再删旧文件 */
export function companyLogoKey(tenantId: string, filename: string): string {
  return buildKey(["uploads", tenantSegment(tenantId), "company-logos"], uniqueFilename(filename));
}

export function isCompanyLogoKey(key: string, tenantId: string): boolean {
  return isUnderStoragePrefix(key, companyLogoPrefix(tenantId));
}

/* ----------------------------- 企业抬头公章 ----------------------------- */

export function companySealPrefix(tenantId: string): string {
  return ["uploads", tenantSegment(tenantId), "company-seals"].join("/") + "/";
}

/** 租户级公司公章；替换时先落新文件、保存成功后再删旧文件 */
export function companySealKey(tenantId: string, filename: string): string {
  return buildKey(["uploads", tenantSegment(tenantId), "company-seals"], uniqueFilename(filename));
}

export function isCompanySealKey(key: string, tenantId: string): boolean {
  return isUnderStoragePrefix(key, companySealPrefix(tenantId));
}

/* ------------------------------- 报价单文件 ------------------------------ */

export type QuoteFileKind = "documents" | "evidence" | "exports";

export const QUOTE_FILE_LABEL: Record<QuoteFileKind, string> = {
  documents: "报价单附件",
  evidence: "报价单客户确认证据",
  exports: "报价单导出文件",
};

export function quoteFilePrefix(tenantId: string, quoteId: string, kind: QuoteFileKind): string {
  return (
    ["uploads", tenantSegment(tenantId), "quotes", safeSegment(quoteId, "quote"), kind].join("/") + "/"
  );
}

export function quoteFileKey(input: {
  tenantId: string;
  quoteId: string;
  kind: QuoteFileKind;
  filename: string;
}): string {
  return buildKey(
    ["uploads", tenantSegment(input.tenantId), "quotes", safeSegment(input.quoteId, "quote"), input.kind],
    uniqueFilename(input.filename),
  );
}

/** 固定名导出 key：同一报价重复导出/挂载附件时覆盖同名文件，避免导出目录堆积垃圾 */
export function quoteExportFixedKey(input: {
  tenantId: string;
  quoteId: string;
  filename: string;
}): string {
  return buildKey(
    ["uploads", tenantSegment(input.tenantId), "quotes", safeSegment(input.quoteId, "quote"), "exports"],
    sanitizeFilename(input.filename, "export"),
  );
}

/** 读取/删除前的归属校验：必须落在该租户、该报价单、该分类目录下 */
export function assertQuoteFileKey(
  key: string,
  tenantId: string,
  quoteId: string,
  kind: QuoteFileKind,
): string {
  if (!isUnderStoragePrefix(key, quoteFilePrefix(tenantId, quoteId, kind))) {
    throw new Error(`${QUOTE_FILE_LABEL[kind]}不在允许的存储目录内`);
  }
  return key;
}

/* ------------------------------- 合同文件 ------------------------------- */

export function contractFilePrefix(tenantId: string, contractId: string): string {
  return (
    ["uploads", tenantSegment(tenantId), "contracts", safeSegment(contractId, "contract"), "exports"].join(
      "/",
    ) + "/"
  );
}

/** 固定名导出 key：同一合同重复导出或挂载邮件附件时覆盖同名文件 */
export function contractExportFixedKey(input: {
  tenantId: string;
  contractId: string;
  filename: string;
}): string {
  return buildKey(
    [
      "uploads",
      tenantSegment(input.tenantId),
      "contracts",
      safeSegment(input.contractId, "contract"),
      "exports",
    ],
    sanitizeFilename(input.filename, "export"),
  );
}

/** 读取前的归属校验：必须落在该租户、该合同的 exports 目录下 */
export function assertContractFileKey(key: string, tenantId: string, contractId: string): string {
  if (!isUnderStoragePrefix(key, contractFilePrefix(tenantId, contractId))) {
    throw new Error("合同导出文件不在允许的存储目录内");
  }
  return key;
}

/* ------------------------------- 邮件附件 -------------------------------- */

const MAIL_STORAGE_PREFIX = "uploads/mail/";

export function isMailStorageKey(key: string): boolean {
  return isUnderStoragePrefix(key, MAIL_STORAGE_PREFIX);
}
