-- ============================================================================
-- 写邮件定时发信：复用 mail_messages 的 outbox 目录
--
-- - scheduled_at      到点时间；runner 只领取 folder='outbox' 且已到点的邮件；
-- - created_by        发信人；runner 用它还原用户上下文，保证权限、抑制与归档口径一致；
-- - signature_id      需要 cid 内嵌的签名图在发送时再渲染；
-- - outbox_attachments 附件清单（jsonb），计划阶段就落盘，发送时复用 storage_key；
-- - outbox_attempts / outbox_error 失败重试与排查。
-- 不新增表，列级沿用 mail_messages 的 RLS 与表权限。
-- ============================================================================

alter table mail_messages
  add column if not exists scheduled_at timestamptz;
--> statement-breakpoint

alter table mail_messages
  add column if not exists created_by uuid references users(id) on delete set null;
--> statement-breakpoint

alter table mail_messages
  add column if not exists signature_id uuid references mail_signatures(id) on delete set null;
--> statement-breakpoint

alter table mail_messages
  add column if not exists outbox_attachments jsonb;
--> statement-breakpoint

alter table mail_messages
  add column if not exists outbox_attempts integer not null default 0;
--> statement-breakpoint

alter table mail_messages
  add column if not exists outbox_error text;
--> statement-breakpoint

-- runner 只扫到期的 outbox，部分索引避免全表扫描
create index if not exists mail_messages_outbox_due_idx
  on mail_messages (scheduled_at)
  where folder = 'outbox';
