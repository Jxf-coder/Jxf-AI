-- ============================================================================
-- 0107 客户去重：模糊相似基础设施（阶段 3）
--
-- 1) 邮箱本地部分生成列：取 @ 前的部分并归一为小写，供「邮箱高度相似」提醒使用；
--    没有 @ 或 @ 在首位时为空串，不参与比较。
-- 2) 模糊索引：
--    - 名称用 pg_bigm（中文字段更稳，支持 =% 相似度算子）
--    - 邮箱本地部分用 pg_trgm（拉丁字母与数字，支持 % 相似度算子）
--    两者都只索引有值的行，空值不占空间。
-- ============================================================================

alter table crm_accounts
  add column if not exists email_local_norm text
    generated always as (
      case
        when position('@' in lower(btrim(coalesce(email, '')))) > 1
          then split_part(lower(btrim(coalesce(email, ''))), '@', 1)
        else ''
      end
    ) stored;
--> statement-breakpoint

create index if not exists crm_accounts_name_norm_bigm_idx
  on crm_accounts using gin (name_norm gin_bigm_ops)
  where name_norm <> '';
--> statement-breakpoint

create index if not exists crm_accounts_email_local_trgm_idx
  on crm_accounts using gin (email_local_norm gin_trgm_ops)
  where email_local_norm <> '';
