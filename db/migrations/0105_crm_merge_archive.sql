-- 0105 · 已合并档案核对标记
--
-- 只新增「核对状态」字段，不改动合并与归档语义：
-- 归档（archived_at）仍只由合并产生，merged_into_id 仍指向目标档案。
-- 核对标记用于「CRM → 客户 → 已合并档案核对」页面，便于确认合并是否正确。
alter table crm_accounts
  add column if not exists merge_checked_at timestamptz,
  add column if not exists merge_checked_by uuid references users(id) on delete set null,
  add column if not exists merge_note text;

create index if not exists crm_accounts_merge_checked_idx
  on crm_accounts (tenant_id, merge_checked_at)
  where archived_at is not null and merged_into_id is not null;
