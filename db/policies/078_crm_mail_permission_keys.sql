-- 078 客户 / 邮件域权限键收口
--
-- 背景：045（客户与会话）、048（联系记录）、052（客户附件）、056（邮箱）的 RLS 只按等级
-- 与数据范围判定，没有校验权限键，导致权限中心的显式 deny 与 SELF 范围配置在这些表上失效。
-- 这里在原策略之上叠加 app.has_permission_key(...)，其余范围逻辑保持完全不变；
-- 联系人 / 联系记录 / 附件 / 邮件继续通过 crm_accounts、mail_accounts 的 RLS 继承判定。
-- 依赖 066 定义的 app.has_permission_key，因此本文件必须排在 066 之后。

-- ---------------------------------------------------------------------------
-- 客户主档：读需 crm:read
-- ---------------------------------------------------------------------------
drop policy if exists crm_accounts_read on crm_accounts;
create policy crm_accounts_read on crm_accounts
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('crm:read')
    -- 重点池候选与已确认的重点池只对 L1/L2 可见，避免"AI 打高分就被抢"
    and (
      app.current_access_level() in ('L1', 'L2')
      or pool_status not in ('key_pending', 'key')
    )
    and (
      app.current_access_level() = 'L1'
      or owner_user_id = app.current_user_id()
      or owner_user_id = any (app.manager_subtree_user_ids(app.current_user_id()))
      or (app.current_access_level() = 'L2' and app.can_read(department_id))
      or (app.current_access_level() = 'L3' and app.can_write(department_id))
      or owner_user_id = any (app.scope_grant_refs('crm', 'read'))
      or owner_user_id = any (app.scope_grant_refs('crm', 'write'))
      or owner_user_id = any (app.scope_grant_refs('crm', 'manage'))
      or app.has_resource_capability('crm_account', id, 'read')
    )
  );

-- ---------------------------------------------------------------------------
-- 客户主档：写需 crm:write
-- ---------------------------------------------------------------------------
drop policy if exists crm_accounts_write on crm_accounts;
create policy crm_accounts_write on crm_accounts
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('crm:write')
    and (
      app.current_access_level() = 'L1'
      or (
        app.can_write(department_id)
        and (
          app.current_access_level() = 'L2'
          or owner_user_id = app.current_user_id()
        )
      )
      or owner_user_id = any (app.scope_grant_refs('crm', 'write'))
      or owner_user_id = any (app.scope_grant_refs('crm', 'manage'))
      or app.has_resource_capability('crm_account', id, 'write')
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('crm:write')
    and (
      app.current_access_level() = 'L1'
      or (
        app.can_write(department_id)
        and (
          app.current_access_level() = 'L2'
          or owner_user_id = app.current_user_id()
        )
      )
      or owner_user_id = any (app.scope_grant_refs('crm', 'write'))
      or owner_user_id = any (app.scope_grant_refs('crm', 'manage'))
      or app.has_resource_capability('crm_account', id, 'write')
    )
  );

-- ---------------------------------------------------------------------------
-- 联系人：可见继承客户读策略；写需 crm:write
-- ---------------------------------------------------------------------------
drop policy if exists crm_contacts_write on crm_contacts;
create policy crm_contacts_write on crm_contacts
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('crm:write')
    and exists (
      select 1
        from crm_accounts a
       where a.id = account_id
         and (
           app.current_access_level() = 'L1'
           or (
             app.can_write(a.department_id)
             and (
               app.current_access_level() = 'L2'
               or a.owner_user_id = app.current_user_id()
             )
           )
           or a.owner_user_id = any (app.scope_grant_refs('crm', 'write'))
           or a.owner_user_id = any (app.scope_grant_refs('crm', 'manage'))
           or app.has_resource_capability('crm_account', a.id, 'write')
         )
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('crm:write')
    and exists (
      select 1
        from crm_accounts a
       where a.id = account_id
         and (
           app.current_access_level() = 'L1'
           or (
             app.can_write(a.department_id)
             and (
               app.current_access_level() = 'L2'
               or a.owner_user_id = app.current_user_id()
             )
           )
           or a.owner_user_id = any (app.scope_grant_refs('crm', 'write'))
           or a.owner_user_id = any (app.scope_grant_refs('crm', 'manage'))
           or app.has_resource_capability('crm_account', a.id, 'write')
         )
    )
  );

-- ---------------------------------------------------------------------------
-- 联系记录：可见继承客户读策略；写需 crm:write
-- ---------------------------------------------------------------------------
drop policy if exists crm_interactions_write on crm_interactions;
create policy crm_interactions_write on crm_interactions
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('crm:write')
    and exists (
      select 1
        from crm_accounts a
       where a.id = account_id
         and (
           app.current_access_level() = 'L1'
           or (
             app.can_write(a.department_id)
             and (
               app.current_access_level() = 'L2'
               or a.owner_user_id = app.current_user_id()
             )
           )
           or a.owner_user_id = any (app.scope_grant_refs('crm', 'write'))
           or a.owner_user_id = any (app.scope_grant_refs('crm', 'manage'))
           or app.has_resource_capability('crm_account', a.id, 'write')
         )
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('crm:write')
    and exists (
      select 1
        from crm_accounts a
       where a.id = account_id
         and (
           app.current_access_level() = 'L1'
           or (
             app.can_write(a.department_id)
             and (
               app.current_access_level() = 'L2'
               or a.owner_user_id = app.current_user_id()
             )
           )
           or a.owner_user_id = any (app.scope_grant_refs('crm', 'write'))
           or a.owner_user_id = any (app.scope_grant_refs('crm', 'manage'))
           or app.has_resource_capability('crm_account', a.id, 'write')
         )
    )
  );

-- ---------------------------------------------------------------------------
-- 客户附件：可见继承客户读策略；写需 crm:write
-- ---------------------------------------------------------------------------
drop policy if exists crm_documents_write on crm_documents;
create policy crm_documents_write on crm_documents
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('crm:write')
    and exists (
      select 1
        from crm_accounts a
       where a.id = account_id
         and (
           app.current_access_level() = 'L1'
           or (
             app.can_write(a.department_id)
             and (
               app.current_access_level() = 'L2'
               or a.owner_user_id = app.current_user_id()
             )
           )
           or a.owner_user_id = any (app.scope_grant_refs('crm', 'write'))
           or a.owner_user_id = any (app.scope_grant_refs('crm', 'manage'))
           or app.has_resource_capability('crm_account', a.id, 'write')
         )
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and app.has_permission_key('crm:write')
    and exists (
      select 1
        from crm_accounts a
       where a.id = account_id
         and (
           app.current_access_level() = 'L1'
           or (
             app.can_write(a.department_id)
             and (
               app.current_access_level() = 'L2'
               or a.owner_user_id = app.current_user_id()
             )
           )
           or a.owner_user_id = any (app.scope_grant_refs('crm', 'write'))
           or a.owner_user_id = any (app.scope_grant_refs('crm', 'manage'))
           or app.has_resource_capability('crm_account', a.id, 'write')
         )
    )
  );

-- ---------------------------------------------------------------------------
-- 邮箱账号：读需 mail:account_read 或 mail:send（发信场景需要读取账号配置）
-- 写策略保持 056 原样：L3 邮箱负责人仍可维护自己的邮箱
-- ---------------------------------------------------------------------------
drop policy if exists mail_accounts_read on mail_accounts;
create policy mail_accounts_read on mail_accounts
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      app.has_permission_key('mail:account_read')
      or app.has_permission_key('mail:send')
    )
    and (
      app.current_access_level() = 'L1'
      or owner_user_id = app.current_user_id()
      or (
        app.current_access_level() = 'L2'
        and visibility = 'department'
        and app.can_read(department_id)
      )
      or app.has_resource_capability('mail_account', id, 'read')
    )
  );
