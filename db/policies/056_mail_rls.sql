-- 056 邮件域 RLS
--
-- 四层可见/可写：本人 / L1 / 部门（L2 部门子树读写）/ resource_shares(mail_account)。
-- 凭据单独存放在 mail_account_secrets，业务角色没有任何直接权限；
-- 只有 SECURITY DEFINER 函数按同一套四层规则放行，且永久禁止把明文回传给前端。
--
-- 被共享人只能看到账号配置（主机/端口/末 4 位），不能读取凭据，
-- 因此 secret 函数不承认 read/send 共享，只承认 manage。

-- ---------------------------------------------------------------------------
-- 统一的管理能力判定：L1 / 负责人 / 本部门 L2 / manage 共享
-- 用于凭据、邮件、附件与共享名单，保证四处口径一致
-- ---------------------------------------------------------------------------
create or replace function app.can_manage_mail_account(p_account_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select exists (
    select 1
      from mail_accounts a
     where a.id = p_account_id
       and a.tenant_id = app.current_tenant_id()
       and (
         app.current_access_level() = 'L1'
         or a.owner_user_id = app.current_user_id()
         or (app.current_access_level() = 'L2' and app.can_write(a.department_id))
         or app.has_resource_capability('mail_account', a.id, 'manage')
       )
  );
$fn$;

revoke all on function app.can_manage_mail_account(uuid) from public;
grant execute on function app.can_manage_mail_account(uuid) to jxf_app;

-- ---------------------------------------------------------------------------
-- 凭据读取：按四层规则校验后返回 AES-256-GCM 密文，解密只发生在应用进程
-- ---------------------------------------------------------------------------
create or replace function app.mail_account_secret(p_account_id uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select s.secret_enc
    from mail_account_secrets s
   where s.account_id = p_account_id
     and s.tenant_id = app.current_tenant_id()
     and app.can_manage_mail_account(p_account_id)
$fn$;

revoke all on function app.mail_account_secret(uuid) from public;
grant execute on function app.mail_account_secret(uuid) to jxf_app;

-- ---------------------------------------------------------------------------
-- 凭据写入：只允许有管理权限的人保存密文；无权限时直接抛错，避免静默丢写
-- ---------------------------------------------------------------------------
create or replace function app.mail_account_secret_set(p_account_id uuid, p_secret_enc text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if not coalesce(app.can_manage_mail_account(p_account_id), false) then
    raise exception '无权写入该邮箱凭据' using errcode = '42501';
  end if;

  insert into mail_account_secrets (account_id, tenant_id, secret_enc, updated_at)
  values (p_account_id, app.current_tenant_id(), p_secret_enc, now())
  on conflict (account_id) do update
    set tenant_id = excluded.tenant_id,
        secret_enc = excluded.secret_enc,
        updated_at = now();
end;
$fn$;

revoke all on function app.mail_account_secret_set(uuid, text) from public;
grant execute on function app.mail_account_secret_set(uuid, text) to jxf_app;

-- ---------------------------------------------------------------------------
-- 邮箱账号
-- ---------------------------------------------------------------------------
alter table mail_accounts enable row level security;

drop policy if exists mail_accounts_read on mail_accounts;
create policy mail_accounts_read on mail_accounts
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or owner_user_id = app.current_user_id()
      or (app.current_access_level() = 'L2' and app.can_read(department_id))
      or app.has_resource_capability('mail_account', id, 'read')
    )
  );

drop policy if exists mail_accounts_write on mail_accounts;
create policy mail_accounts_write on mail_accounts
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or owner_user_id = app.current_user_id()
      or (app.current_access_level() = 'L2' and app.can_write(department_id))
      or app.has_resource_capability('mail_account', id, 'manage')
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and (
      app.current_access_level() = 'L1'
      or (
        app.can_write(department_id)
        and (
          app.current_access_level() = 'L2'
          or owner_user_id = app.current_user_id()
        )
      )
      or app.has_resource_capability('mail_account', id, 'manage')
    )
  );

-- ---------------------------------------------------------------------------
-- 邮件：可见/可写完全跟随所属邮箱，不单独维护范围
-- ---------------------------------------------------------------------------
alter table mail_messages enable row level security;

drop policy if exists mail_messages_read on mail_messages;
create policy mail_messages_read on mail_messages
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (select 1 from mail_accounts a where a.id = account_id)
  );

drop policy if exists mail_messages_write on mail_messages;
create policy mail_messages_write on mail_messages
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      app.can_manage_mail_account(account_id)
      -- 被单独授予 send 的人要能写入自己的发件留档
      or (direction = 'out' and app.has_resource_capability('mail_account', account_id, 'send'))
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and (
      app.can_manage_mail_account(account_id)
      or (direction = 'out' and app.has_resource_capability('mail_account', account_id, 'send'))
    )
  );

-- 彻底删除：只允许邮箱管理者删除「垃圾箱」里的邮件。
-- 上面 mail_messages_write 是 FOR ALL，这里用 restrictive 与它取交集，
-- 避免被 send 共享的人顺手删掉已发送邮件。
drop policy if exists mail_messages_delete_guard on mail_messages;
create policy mail_messages_delete_guard on mail_messages
  as restrictive
  for delete
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and folder = 'trash'
    and app.can_manage_mail_account(account_id)
  );

-- ---------------------------------------------------------------------------
-- 附件：沿用邮件的可见/可写；文件本体在 public/uploads，库里只存 storage_key
-- ---------------------------------------------------------------------------
alter table mail_attachments enable row level security;

drop policy if exists mail_attachments_read on mail_attachments;
create policy mail_attachments_read on mail_attachments
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (
      select 1
        from mail_messages m
       where m.id = mail_attachments.message_id
    )
  );

drop policy if exists mail_attachments_write on mail_attachments;
create policy mail_attachments_write on mail_attachments
  for all
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and exists (
      select 1
        from mail_messages m
        join mail_accounts a on a.id = m.account_id
       where m.id = mail_attachments.message_id
          and (
            app.can_manage_mail_account(a.id)
            or (m.direction = 'out' and app.has_resource_capability('mail_account', a.id, 'send'))
          )
    )
  )
  with check (
    tenant_id = app.current_tenant_id()
    and exists (
      select 1
        from mail_messages m
        join mail_accounts a on a.id = m.account_id
       where m.id = mail_attachments.message_id
         and (
           app.can_manage_mail_account(a.id)
           or (m.direction = 'out' and app.has_resource_capability('mail_account', a.id, 'send'))
         )
    )
  );

-- ---------------------------------------------------------------------------
-- 凭据表：开启 RLS 且不建任何策略，同时撤销业务角色全部直接权限
-- （只有 SECURITY DEFINER 函数可按四层规则读写）
-- ---------------------------------------------------------------------------
alter table mail_account_secrets enable row level security;

revoke all on mail_account_secrets from public;
revoke all on mail_account_secrets from jxf_app;

-- ---------------------------------------------------------------------------
-- 表级授权
-- ---------------------------------------------------------------------------
grant select, insert, update, delete on mail_accounts to jxf_app;
grant select, insert, update on mail_messages to jxf_app;
grant delete on mail_messages to jxf_app;
grant select, insert, update, delete on mail_attachments to jxf_app;

-- ---------------------------------------------------------------------------
-- resource_shares：邮箱负责人可维护本邮箱的只读/发信共享
-- manage 仍由 L1 或该邮箱 manage 持有者按 043 的通用策略处理
-- ---------------------------------------------------------------------------
drop policy if exists resource_shares_mail_owner_read on resource_shares;
create policy resource_shares_mail_owner_read on resource_shares
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and resource_type = 'mail_account'
    and app.can_manage_mail_account(resource_id)
  );

drop policy if exists resource_shares_mail_owner_insert on resource_shares;
create policy resource_shares_mail_owner_insert on resource_shares
  for insert
  to jxf_app
  with check (
    tenant_id = app.current_tenant_id()
    and resource_type = 'mail_account'
    and capability in ('read', 'send')
    and granted_by = app.current_user_id()
    and app.can_manage_mail_account(resource_id)
  );

drop policy if exists resource_shares_mail_owner_delete on resource_shares;
create policy resource_shares_mail_owner_delete on resource_shares
  for delete
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and resource_type = 'mail_account'
    and capability in ('read', 'send')
    and app.can_manage_mail_account(resource_id)
  );
