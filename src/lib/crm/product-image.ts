/**
 * 产品图片上传的共享约定（仅服务端使用）：
 * - 大小与 MIME 白名单由接口、保存动作共用，避免两处口径漂移；
 * - 目录规范与 key 归属校验统一由 `storage/layout.ts` 提供。
 */

export {
  isProductImageStagingKey,
  productImageStagingKey,
  productImageStagingPrefix,
} from "@/lib/storage/layout";

export const PRODUCT_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

export const PRODUCT_IMAGE_MIME_EXTENSION: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};
