-- 075 投诉、银行信息与中信保 RLS
--
-- 投诉：读跟随客户可见性，写要求 crm:complaint_manage 且客户可写。
-- 银行信息：读跟随客户可见性但账号列只保存密文与后 4 位；完整账号只经
--   app.bank_account_secret 按 trade:credit_read 返回。写入要求 trade:credit_policy。
-- 中信保：限额与使用比例是业务判断依据，读跟随客户可见性；写入要求 trade:credit_policy。

alter table crm_complaints enable row level security;

drop policy if exists crm_complaints_read on crm_complaints;
create policy crm_complaints_read on crm_complaints
  for select to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from crm_accounts a where a.id = account_id)
  );

drop policy if exists crm_complaints_write on crm_complaints;
create policy crm_complaints_write on crm_complaints
  for all to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('crm:complaint_manage')
    and exists (
      select 1 from crm_accounts a
       where a.id = account_id
         and (a.owner_user_id = app.current_user_id() or app.can_write(a.department_id))
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('crm:complaint_manage')
    and exists (
      select 1 from crm_accounts a
       where a.id = account_id
         and (a.owner_user_id = app.current_user_id() or app.can_write(a.department_id))
    )
  );

alter table crm_bank_accounts enable row level security;

drop policy if exists crm_bank_accounts_read on crm_bank_accounts;
create policy crm_bank_accounts_read on crm_bank_accounts
  for select to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from crm_accounts a where a.id = account_id)
  );

drop policy if exists crm_bank_accounts_write on crm_bank_accounts;
create policy crm_bank_accounts_write on crm_bank_accounts
  for all to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:credit_policy')
    and exists (select 1 from crm_accounts a where a.id = account_id)
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:credit_policy')
    and exists (select 1 from crm_accounts a where a.id = account_id)
  );

-- 账号密文不进入普通 SELECT；应用只拿后 4 位用于列表展示
revoke select on crm_bank_accounts from jxf_app;
grant select (
  id, tenant_id, department_id, account_id, beneficiary, bank_name, bank_address,
  swift_code, account_no_last4, currency, is_primary, remark, created_by,
  created_at, updated_at
) on crm_bank_accounts to jxf_app;
grant insert, update, delete on crm_bank_accounts to jxf_app;

alter table crm_credit_insurances enable row level security;

drop policy if exists crm_credit_insurances_read on crm_credit_insurances;
create policy crm_credit_insurances_read on crm_credit_insurances
  for select to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from crm_accounts a where a.id = account_id)
  );

drop policy if exists crm_credit_insurances_write on crm_credit_insurances;
create policy crm_credit_insurances_write on crm_credit_insurances
  for all to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:credit_policy')
    and exists (select 1 from crm_accounts a where a.id = account_id)
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('trade:credit_policy')
    and exists (select 1 from crm_accounts a where a.id = account_id)
  );

create or replace function app.bank_account_secret(p_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row record;
begin
  select b.id, b.department_id, b.account_id, b.account_no_enc
    into v_row
    from crm_bank_accounts b
   where b.id = p_id
     and b.tenant_id = app.current_tenant_id();

  if not found then
    return null;
  end if;

  if not app.has_permission_key('trade:credit_read') then
    return null;
  end if;

  if not (
    app.current_access_level() = 'L1'
    or (app.current_access_level() = 'L2' and app.can_read(v_row.department_id))
    or exists (
      select 1 from crm_accounts a
       where a.id = v_row.account_id
         and a.owner_user_id = app.current_user_id()
    )
  ) then
    return null;
  end if;

  return v_row.account_no_enc;
end;
$$;

revoke all on function app.bank_account_secret(uuid) from public;
grant execute on function app.bank_account_secret(uuid) to jxf_app;

grant select, insert, update, delete on crm_complaints to jxf_app;
grant select, insert, update, delete on crm_credit_insurances to jxf_app;
