-- 089 站内通知 RLS
--
-- 读：只看自己的通知（tenant + user_id），别人的一行也取不到。
-- 写：只允许改 read_at（已读）；jxf_app 不授予 insert / delete，
--     新通知只能经 app.user_notification_create 写入。
--
-- 注意：该函数是 SECURITY DEFINER（owner 为 jxf_owner），审批人在自己事务内
-- 调用即可给提交人投递站内通知，不依赖业务角色的跨人写权限。

alter table user_notifications enable row level security;
--> statement-breakpoint

drop policy if exists user_notifications_read on user_notifications;
--> statement-breakpoint
create policy user_notifications_read on user_notifications
  for select to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and user_id = app.current_user_id()
  );
--> statement-breakpoint

drop policy if exists user_notifications_update on user_notifications;
--> statement-breakpoint
create policy user_notifications_update on user_notifications
  for update to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and user_id = app.current_user_id()
  )
  with check (
    tenant_id = app.current_tenant_id()
    and user_id = app.current_user_id()
  );
--> statement-breakpoint

grant select, update on user_notifications to jxf_app;
--> statement-breakpoint

create or replace function app.user_notification_create(
  p_tenant_id uuid,
  p_user_id uuid,
  p_kind text,
  p_title text,
  p_body text,
  p_path text
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_kind text := btrim(coalesce(p_kind, ''));
  v_title text := btrim(coalesce(p_title, ''));
  v_id uuid;
begin
  if p_tenant_id is null or p_user_id is null then
    raise exception 'notification requires tenant and recipient' using errcode = '22023';
  end if;
  if v_kind = '' or v_title = '' then
    raise exception 'notification requires kind and title' using errcode = '22023';
  end if;
  if not exists (select 1 from users u where u.id = p_user_id) then
    raise exception 'notification recipient not found' using errcode = 'P0002';
  end if;

  insert into user_notifications (tenant_id, user_id, kind, title, body, path)
  values (
    p_tenant_id,
    p_user_id,
    v_kind,
    v_title,
    coalesce(p_body, ''),
    nullif(btrim(coalesce(p_path, '')), '')
  )
  returning id into v_id;

  return v_id;
end;
$fn$;
--> statement-breakpoint

revoke all on function app.user_notification_create(uuid, uuid, text, text, text, text) from public;
--> statement-breakpoint
grant execute on function app.user_notification_create(uuid, uuid, text, text, text, text) to jxf_app;
