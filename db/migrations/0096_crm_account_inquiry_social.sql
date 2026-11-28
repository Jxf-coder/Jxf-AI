-- 客户档案：新增「询盘内容」与「社媒链接」
--
-- 询盘内容：客户询盘要点的自由文本，新增时必填；编辑页可从归档邮件一键提炼后人工修改。
-- 社媒链接：jsonb 数组，元素结构固定为 { platform, url, note }，由前端动态增删、服务端校验。
-- 只新增两个可空/带默认值的列，不改变 RLS 策略：权限仍按行（tenant_id + department_id + owner_user_id）判定。
-- crm_accounts 没有 Drizzle 表，列变更在这里以原生 SQL 完成。

ALTER TABLE "crm_accounts" ADD COLUMN IF NOT EXISTS "inquiry_content" text;--> statement-breakpoint
ALTER TABLE "crm_accounts" ADD COLUMN IF NOT EXISTS "social_links" jsonb NOT NULL DEFAULT '[]'::jsonb;--> statement-breakpoint

COMMENT ON COLUMN "crm_accounts"."inquiry_content" IS '询盘内容：客户询盘要点，可由归档邮件提炼后人工修改';
COMMENT ON COLUMN "crm_accounts"."social_links" IS '社媒链接：[{ platform, url, note }]，支持多条';
