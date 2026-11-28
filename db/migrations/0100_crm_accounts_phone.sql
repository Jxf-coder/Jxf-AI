-- ============================================================================
-- 客户档案：补充「电话」列
--
-- 建档时电话此前只写到默认联系人；客户档案「基本资料」「编辑档案」需要独立展示与修改电话，
-- 因此在 crm_accounts 增加可空 phone 列。座机、区号、分机、空格 / 短横线等常见格式原样保存，
-- 数据库不做格式约束。
-- 不改变 RLS：权限仍按行（tenant_id + department_id + owner_user_id）判定；
-- 表级授权（arwd）自动覆盖新增列，无需追加列级 grant。
-- ============================================================================

ALTER TABLE "crm_accounts" ADD COLUMN IF NOT EXISTS "phone" text;--> statement-breakpoint

COMMENT ON COLUMN "crm_accounts"."phone" IS '客户电话：座机 / 区号 / 分机等，原样保存，不做格式约束';
