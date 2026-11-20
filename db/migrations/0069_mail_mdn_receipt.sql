-- 已读回执（MDN）：记录发信时是否请求回执，以及是否收到对方客户端的已读确认。
-- 回执邮件本身不入库，只在同步时解析并回写到对应已发送邮件。
alter table mail_messages
  add column if not exists mdn_requested boolean not null default false,
  add column if not exists mdn_status text,
  add column if not exists mdn_at timestamptz;
--> statement-breakpoint

do $$
begin
  alter table mail_messages
    add constraint mail_messages_mdn_status_check
    check (mdn_status is null or mdn_status in ('read'));
exception
  when duplicate_object then null;
end $$;
