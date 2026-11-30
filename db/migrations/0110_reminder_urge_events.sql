-- W5-5：强提醒催办事件 + 重点池超时回落时收口提醒。
--
-- 1. reminder_events 增加 urged（24 小时催办与手动督办共用）；
-- 2. app.crm_pool_expire_key_pending() 在回落 public 的同时，把对应强提醒置 done，
--    避免客户已回公共池、首页红字仍挂着。
alter table reminder_events drop constraint if exists reminder_events_event_check;

alter table reminder_events add constraint reminder_events_event_check
  check (event in (
    'created', 'sent', 'acked', 'snoozed',
    'escalated', 'escalation_stopped', 'done', 'urged'
  ));
--> statement-breakpoint

create or replace function app.crm_pool_expire_key_pending()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  r record;
  v_count integer := 0;
begin
  for r in
    select a.id,
           a.tenant_id,
           a.department_id,
           coalesce(a.key_pending_at, a.updated_at) as since,
           coalesce(
             (
               select p.key_pending_ttl_days
                 from crm_pool_policies p
                where p.tenant_id = a.tenant_id
                  and p.department_id = a.department_id
             ),
             7
           ) as ttl_days
      from crm_accounts a
     where a.pool_status = 'key_pending'
       and a.archived_at is null
     for update of a
  loop
    if r.since + make_interval(days => r.ttl_days) >= now() then
      continue;
    end if;

    update crm_accounts
       set pool_status = 'public',
           key_pending_at = null,
           owner_user_id = null,
           protection_until = null,
           updated_at = now()
     where id = r.id;

    insert into crm_assignments
      (tenant_id, account_id, action, from_user_id, to_user_id,
       from_pool_status, to_pool_status, reason)
    values
      (r.tenant_id, r.id, 'key_expired', null, null,
       'key_pending', 'public', '候选超时未确认');

    insert into audit_events (tenant_id, department_id, action, target_type, target_id, payload)
    values
      (r.tenant_id, r.department_id, 'crm.pool.key_expired', 'crm_account', r.id,
       jsonb_build_object('ttl_days', r.ttl_days, 'reminder_closed', true));

    with closed as (
      update reminders
         set status = 'done', updated_at = now()
       where tenant_id = r.tenant_id
         and rule_key = 'crm.key_pending_timeout'
         and target_type = 'customer'
         and target_id = r.id
         and status in ('open', 'snoozed', 'acked')
       returning id
    )
    insert into reminder_events (tenant_id, reminder_id, event, note)
    select r.tenant_id, id, 'done', '重点池候选超时回落，系统自动完成' from closed;

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$fn$;

revoke all on function app.crm_pool_expire_key_pending() from public;
grant execute on function app.crm_pool_expire_key_pending() to jxf_app;
