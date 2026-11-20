-- ============================================================================
-- 邮件中心：文件夹、已读状态与 CRM 关联
--
-- 0060 已建立邮件基础表；本迁移补齐邮件管理页需要的组织维度：
--   folder       收件箱 / 已发送 / 草稿 / 发件箱 / 垃圾箱
--   crm_*        认领后关联的客户与联系人
--   claimed_*    认领时间与认领人
-- 待认领不单独存状态，统一按 folder='inbox' 且 crm_account_id is null 计算。
-- ============================================================================

alter table mail_messages
  add column if not exists folder text not null default 'inbox';
--> statement-breakpoint

alter table mail_messages drop constraint if exists mail_messages_folder_check;
--> statement-breakpoint

alter table mail_messages
  add constraint mail_messages_folder_check
  check (folder in ('inbox', 'sent', 'draft', 'outbox', 'trash'));
--> statement-breakpoint

alter table mail_messages
  add column if not exists crm_account_id uuid references crm_accounts(id) on delete set null;
--> statement-breakpoint

alter table mail_messages
  add column if not exists crm_contact_id uuid references crm_contacts(id) on delete set null;
--> statement-breakpoint

alter table mail_messages
  add column if not exists claimed_at timestamptz;
--> statement-breakpoint

alter table mail_messages
  add column if not exists claimed_by uuid references users(id) on delete set null;
--> statement-breakpoint

create index if not exists mail_messages_folder_idx
  on mail_messages (tenant_id, account_id, folder, sent_at desc);
--> statement-breakpoint

create index if not exists mail_messages_unclaimed_idx
  on mail_messages (tenant_id, account_id, created_at desc)
  where folder = 'inbox' and crm_account_id is null;
