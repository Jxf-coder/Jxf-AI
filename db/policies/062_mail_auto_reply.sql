-- 062 自动回复 RLS 与去重函数
--
-- 配置读取：租户内有效任用（后台任务需要）。
-- 配置写入：L1，或本部门 L2；与黑名单/模板一致。
-- 回复日志：只读；写入统一走 app.claim_mail_auto_reply()，保证「同一来信只回一次」。

alter table mail_auto_replies enable row level security;

drop policy if exists mail_auto_replies_read on mail_auto_replies;
create policy mail_auto_replies_read on mail_auto_replies
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.current_access_level() is not null
  );

drop policy if exists mail_auto_replies_write on mail_auto_replies;
create policy mail_auto_replies_write on mail_auto_replies
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or (app.current_access_level() = 'L2' and app.can_write(department_id))
      -- 邮箱管理者/负责人要能维护自己邮箱的自动回复
      or app.can_manage_mail_account(account_id)
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or (app.current_access_level() = 'L2' and app.can_write(department_id))
      or app.can_manage_mail_account(account_id)
    )
  );

grant select, insert, update, delete on mail_auto_replies to jxf_app;

alter table mail_auto_reply_log enable row level security;

drop policy if exists mail_auto_reply_log_read on mail_auto_reply_log;
create policy mail_auto_reply_log_read on mail_auto_reply_log
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.current_access_level() is not null
  );

grant select on mail_auto_reply_log to jxf_app;

/**
 * 抢占一次自动回复机会：
 * - 同一封来信（inbound_message_id）只允许回复一次；
 * - 同一收件人在冷却窗口内只回复一次。
 * 返回 true 表示本次可以发送，并在同一事务内写入日志，避免并发重复回复。
 */
create or replace function app.claim_mail_auto_reply(
  p_account_id uuid,
  p_inbound_message_id text,
  p_recipient text,
  p_cooldown_hours integer
) returns boolean
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_tenant uuid := app.current_tenant_id();
  v_recipient text := lower(btrim(coalesce(p_recipient, '')));
  v_cooldown integer := greatest(1, least(720, coalesce(p_cooldown_hours, 24)));
begin
  if v_tenant is null or p_account_id is null or length(v_recipient) < 3 then
    return false;
  end if;

  if exists (
    select 1 from mail_auto_reply_log
     where tenant_id = v_tenant
       and account_id = p_account_id
       and inbound_message_id = p_inbound_message_id
  ) then
    return false;
  end if;

  if exists (
    select 1 from mail_auto_reply_log
     where tenant_id = v_tenant
       and account_id = p_account_id
       and recipient_email = v_recipient
       and replied_at > now() - make_interval(hours => v_cooldown)
  ) then
    return false;
  end if;

  insert into mail_auto_reply_log (tenant_id, account_id, recipient_email, inbound_message_id)
  values (v_tenant, p_account_id, v_recipient, p_inbound_message_id);

  return true;
end;
$$;

revoke all on function app.claim_mail_auto_reply(uuid, text, text, integer) from public;
grant execute on function app.claim_mail_auto_reply(uuid, text, text, integer) to jxf_app;

/**
 * 撤销一次抢占：SMTP 发送失败时调用，避免这条来信因为抢占成功而永久不再回复。
 * 只删除指定来信的去重记录，不影响其它收件人的冷却窗口。
 */
create or replace function app.release_mail_auto_reply(
  p_account_id uuid,
  p_inbound_message_id text
) returns void
language sql
security definer
set search_path = public, app
as $$
  delete from mail_auto_reply_log
   where tenant_id = app.current_tenant_id()
     and account_id = p_account_id
     and inbound_message_id = p_inbound_message_id;
$$;

revoke all on function app.release_mail_auto_reply(uuid, text) from public;
grant execute on function app.release_mail_auto_reply(uuid, text) to jxf_app;
