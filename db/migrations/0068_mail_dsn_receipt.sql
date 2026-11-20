-- 送达回执（DSN）：记录信件是否请求回执，以及最近一次回执解析出的投递状态。
-- 回执邮件本身不入库，只在同步时解析并回写到对应已发送邮件。
alter table mail_messages
  add column if not exists dsn_requested boolean not null default false,
  add column if not exists dsn_status text,
  add column if not exists dsn_at timestamptz,
  add column if not exists dsn_detail text;
--> statement-breakpoint

do $$
begin
  alter table mail_messages
    add constraint mail_messages_dsn_status_check
    check (dsn_status is null or dsn_status in ('delivered', 'failed', 'delayed'));
exception
  when duplicate_object then null;
end $$;
