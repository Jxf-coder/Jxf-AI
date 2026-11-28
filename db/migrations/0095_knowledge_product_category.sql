-- 知识库目录第二层：岗位 → 产品类别
--
-- 目录树不再按 memberships.position 分组，改为按 CRM「产品类别设置」（product_categories）分组。
-- 只新增两个可空列，不改变任何 RLS 策略：权限与检索仍只看 tenant_id + department_id。
-- product_categories 只有迁移定义、没有 Drizzle 表，因此外键在这里以原生 SQL 建立。

ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "product_category_id" uuid;--> statement-breakpoint
ALTER TABLE "knowledge_cards" ADD COLUMN IF NOT EXISTS "product_category_id" uuid;--> statement-breakpoint
ALTER TABLE "documents"
  DROP CONSTRAINT IF EXISTS "documents_product_category_id_fk";--> statement-breakpoint
ALTER TABLE "documents"
  ADD CONSTRAINT "documents_product_category_id_fk"
  FOREIGN KEY ("product_category_id") REFERENCES "product_categories"("id") ON DELETE set null;--> statement-breakpoint
ALTER TABLE "knowledge_cards"
  DROP CONSTRAINT IF EXISTS "knowledge_cards_product_category_id_fk";--> statement-breakpoint
ALTER TABLE "knowledge_cards"
  ADD CONSTRAINT "knowledge_cards_product_category_id_fk"
  FOREIGN KEY ("product_category_id") REFERENCES "product_categories"("id") ON DELETE set null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "documents_product_category_idx"
  ON "documents" USING btree ("department_id","product_category_id","folder_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_cards_product_category_idx"
  ON "knowledge_cards" USING btree ("department_id","product_category_id","folder_key");
