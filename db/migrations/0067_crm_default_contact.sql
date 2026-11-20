-- 历史数据：建档只写了客户邮箱、却没有联系人时，补一条默认主联系人。
-- 新建客户已在 createAccount 内同步写入；本迁移只处理存量客户，可重复执行。
insert into crm_contacts (
  tenant_id, department_id, account_id, name, email, is_primary, created_by
)
select a.tenant_id, a.department_id, a.id, a.name, btrim(a.email), true, a.created_by
  from crm_accounts a
 where a.archived_at is null
   and a.email is not null
   and btrim(a.email) <> ''
   and not exists (
     select 1 from crm_contacts c where c.account_id = a.id
   );
