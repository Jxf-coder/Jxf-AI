-- 061 邮件退信抑制 RLS 与系统写入函数
--
-- 读取：租户内所有有效任用（发信前校验需要）与邮件同步共用。
-- 写入：L1，或本部门 L2；与黑名单一致。
-- 自动写入（DSN 硬退信）走 SECURITY DEFINER 函数，避免普通业务员无写权限时失效。

alter table mail_suppressions enable row level security;

drop policy if exists mail_suppressions_read on mail_suppressions;
create policy mail_suppressions_read on mail_suppressions
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.current_access_level() is not null
  );

drop policy if exists mail_suppressions_write on mail_suppressions;
create policy mail_suppressions_write on mail_suppressions
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or (app.current_access_level() = 'L2' and app.can_write(department_id))
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or (app.current_access_level() = 'L2' and app.can_write(department_id))
    )
  );

grant select, insert, update, delete on mail_suppressions to jxf_app;

/**
 * 记录一条退信抑制（供收信同步在解析到硬退信时调用）。
 * 只使用当前租户，幂等：同一地址重复命中时保留 hard_bounce 原因。
 */
create or replace function app.record_mail_suppression(
  p_email text,
  p_reason text,
  p_note text,
  p_account_id uuid
) returns void
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_tenant uuid := app.current_tenant_id();
  v_email text := lower(btrim(coalesce(p_email, '')));
begin
  if v_tenant is null or length(v_email) < 3 then
    return;
  end if;

  insert into mail_suppressions (tenant_id, email, reason, note, source_account_id)
  values (
    v_tenant,
    v_email,
    case when p_reason = 'hard_bounce' then 'hard_bounce' else 'manual' end,
    nullif(btrim(coalesce(p_note, '')), ''),
    p_account_id
  )
  on conflict (tenant_id, email) do update
    set reason = case
          when mail_suppressions.reason = 'hard_bounce' then 'hard_bounce'
          else excluded.reason
        end,
        note = coalesce(excluded.note, mail_suppressions.note),
        source_account_id = coalesce(excluded.source_account_id, mail_suppressions.source_account_id),
        updated_at = now();
end;
$$;

revoke all on function app.record_mail_suppression(text, text, text, uuid) from public;
grant execute on function app.record_mail_suppression(text, text, text, uuid) to jxf_app;

/**
 * 把命中的 CRM 联系人邮箱标记为 bounced。
 * 退信是系统事实，不受业务员 CRM 写权限限制，但严格限制在当前租户内。
 * 客户主档没有邮箱有效性字段，只在联系人层标记。
 */
create or replace function app.mark_crm_email_bounced(p_emails text[])
returns integer
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_tenant uuid := app.current_tenant_id();
  v_emails text[];
  v_count integer := 0;
begin
  if v_tenant is null or p_emails is null or cardinality(p_emails) = 0 then
    return 0;
  end if;

  select array_agg(lower(btrim(email))) into v_emails
    from unnest(p_emails) as email
   where length(btrim(coalesce(email, ''))) >= 3;

  if v_emails is null then
    return 0;
  end if;

  update crm_contacts
     set email_status = 'bounced', updated_at = now()
   where tenant_id = v_tenant
     and email is not null
     and lower(email) = any (v_emails);
  get diagnostics v_count = row_count;

  return v_count;
end;
$$;

revoke all on function app.mark_crm_email_bounced(text[]) from public;
grant execute on function app.mark_crm_email_bounced(text[]) to jxf_app;
