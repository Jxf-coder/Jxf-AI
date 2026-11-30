-- 047 客户合并：合并函数与 crm_merges 的只读策略
--
-- 合并规则：
--   - 执行入口只对 L1/L2 开放（应用层校验 crm:merge）：L1 直接执行，L2 由合并申请审批触发
--     （L3 只能提交申请，见 080_crm_merge_requests.sql）；源客户必须可写、目标客户必须可读
--   - 源客户不物理删除：打 archived_at 并指向 target，旧编码在 crm_merges 留档
--   - 字段级合并：p_field_choices 传 { 列名: 'target' | 'source' | 'concat' }；
--       target（默认）= 保留主档案原值；source = 采用被合并档案的值；
--       concat = 主档案 + 空行 + 被合并档案（仅长文本字段）。
--       只接受白名单列，未知键忽略；region 采用 source 时 country 同步，保持国家口径一致。
--   - 联系方式（电话 + 邮箱）是成组的：choices 只认 contact 键（target | source | keep_both），
--       不接受 phone / email 单列选择；旧单据的单列值按「任一为 source 即整组采用」折叠。
--   - 社媒链接：两份 jsonb 数组合并后按 url 去重（保留先出现的）。
--   - 联系人迁到目标并跟随目标部门：
--       邮箱相同 = 同一个人，电话/手机补进目标同一联系人，源侧联系人留在归档档案（不删数据）；
--       电话/WhatsApp 相同但邮箱不同 = 不是同一个人，两条都迁到主档案；
--       keep_both = 主档案保留原组，被合并档案档案级那组另建次要联系人
--       （邮箱命中目标主联系人时只补电话，不新建）；
--       目标已有主联系人时，迁入的主联系人降级为普通联系人。
--   - 联系记录、客户商品信息跟随客户部门迁移；联系记录与归档邮件的联系人引用若仍指向
--     留在源档案的同邮箱联系人，按邮箱重绑到主档案的同一联系人，保证目标档案能看到联系人姓名；
--     归档邮件、文档、报价、合同、寄样、投诉、银行、中信保
--     只挂接 account_id，保留创建时的部门归属（财务与库存口径不因合并平移）。
--   - 记录合并前后编码、字段选择与迁移统计，供审计与反查
--   - 已合并的客户不能再次作为源或目标
--
-- 全函数只做串行语句，不并发查询、不等待外部服务；由调用方的事务包裹，失败整体回滚。

-- 旧版本先清掉避免遗留旧逻辑（重放安全）。
-- 当前版本在四参数基础上追加「发起人兜底归属」，五参数的最后一项带默认值，
-- 四参数调用（L1 直接合并与审批函数）仍可命中本函数。
drop function if exists app.crm_merge_accounts(uuid, uuid, text);
drop function if exists app.crm_merge_accounts(uuid, uuid, text, jsonb);
drop function if exists app.crm_merge_accounts(uuid, uuid, text, jsonb, uuid);

create or replace function app.crm_merge_accounts(
  p_source_id uuid,
  p_target_id uuid,
  p_reason text,
  p_field_choices jsonb,
  p_fallback_owner uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_user uuid := app.current_user_id();
  v_tenant uuid := app.current_tenant_id();
  v_level text := app.current_access_level();
  v_source jsonb;
  v_target jsonb;
  v_target_dept uuid;
  v_choices jsonb := coalesce(p_field_choices, '{}'::jsonb);
  v_merge_fields text[] := array[
    'company_name', 'region', 'address', 'website', 'fax', 'postal_code',
    'sales_region', 'enterprise_type', 'brand', 'sales_channel', 'source', 'grade',
    'customer_type', 'main_products', 'interested_products', 'competitors',
    'annual_revenue', 'employee_count', 'founded_year', 'market_contact',
    'purchase_frequency', 'required_quality', 'traffic_content', 'analysis', 'inquiry_content'
  ];
  v_concat_fields text[] := array['address', 'main_products', 'analysis', 'inquiry_content'];
  v_field text;
  v_choice text;
  v_contact_choice text;
  v_contact_from text;
  v_contact_to text;
  v_contact_id uuid;
  v_group_phone text;
  v_group_email text;
  v_source_primary_name text;
  v_created_contacts int := 0;
  v_merged_contacts int := 0;
  v_patch jsonb := '{}'::jsonb;
  v_choice_log jsonb := '{}'::jsonb;
  v_changes jsonb := '[]'::jsonb;
  v_sets text[] := '{}'::text[];
  v_links jsonb := '[]'::jsonb;
  v_contacts int := 0;
  v_dup_contacts int := 0;
  v_interactions int := 0;
  v_mails int := 0;
  v_products int := 0;
  v_documents int := 0;
  v_quotes int := 0;
  v_contracts int := 0;
  v_samples int := 0;
  v_shipments int := 0;
  v_complaints int := 0;
  v_banks int := 0;
  v_insurances int := 0;
  v_merge_id uuid;
  v_counts jsonb;
  v_assign_owner uuid;
  v_assign_name text;
begin
  if v_user is null or v_tenant is null then
    raise exception 'missing identity' using errcode = '42501';
  end if;
  if v_level not in ('L1', 'L2') then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if p_source_id is null or p_target_id is null or p_source_id = p_target_id then
    raise exception 'source and target must be different' using errcode = '22023';
  end if;

  select to_jsonb(a) into v_source
    from crm_accounts a
   where a.id = p_source_id
     and a.tenant_id = v_tenant
   for update;
  if v_source is null then
    raise exception 'source account not found' using errcode = 'P0002';
  end if;

  select to_jsonb(a) into v_target
    from crm_accounts a
   where a.id = p_target_id
     and a.tenant_id = v_tenant
   for update;
  if v_target is null then
    raise exception 'target account not found' using errcode = 'P0002';
  end if;

  if v_source->>'archived_at' is not null then
    raise exception 'source account already archived' using errcode = '23514';
  end if;
  if v_target->>'archived_at' is not null then
    raise exception 'target account already archived' using errcode = '23514';
  end if;
  if v_source->>'merged_into_id' is not null or v_target->>'merged_into_id' is not null then
    raise exception 'account already merged' using errcode = '23514';
  end if;
  if not app.can_write((v_source->>'department_id')::uuid) then
    raise exception 'permission denied on source' using errcode = '42501';
  end if;
  if not app.can_read((v_target->>'department_id')::uuid) then
    raise exception 'target out of your scope' using errcode = '42501';
  end if;

  v_target_dept := (v_target->>'department_id')::uuid;

  -- ---------------------------------------------------------------------
  -- 0. 联系方式组：电话 + 邮箱整体选择，禁止半侧覆盖
  --    target    = 保留主档案原组（默认）
  --    source    = 整组采用被合并档案
  --    keep_both = 主档案保留原组，源档案那组另建次要联系人
  -- ---------------------------------------------------------------------
  v_contact_choice := case
    when v_choices->>'contact' in ('source', 'keep_both') then v_choices->>'contact'
    -- 旧单据兼容：phone / email 单列任一采用被合并档案，整组采用，避免只写入半组
    when v_choices->>'phone' = 'source' or v_choices->>'email' = 'source' then 'source'
    else 'target'
  end;

  v_contact_from := concat_ws(
    ' / ',
    nullif(btrim(coalesce(v_target->>'phone', '')), ''),
    nullif(btrim(coalesce(v_target->>'email', '')), '')
  );
  v_contact_to := case
    when v_contact_choice = 'source' then concat_ws(
      ' / ',
      nullif(btrim(coalesce(v_source->>'phone', '')), ''),
      nullif(btrim(coalesce(v_source->>'email', '')), '')
    )
    when v_contact_choice = 'keep_both' then
      concat_ws(
        E'\n',
        nullif(v_contact_from, ''),
        '另建次要联系人：' || coalesce(
          concat_ws(
            ' / ',
            nullif(btrim(coalesce(v_source->>'phone', '')), ''),
            nullif(btrim(coalesce(v_source->>'email', '')), '')
          ),
          '（源档案无联系方式）'
        )
      )
    else v_contact_from
  end;

  -- ---------------------------------------------------------------------
  -- 1. 字段级合并：默认保留主档案，source 采用被合并档案，concat 拼接长文本
  -- ---------------------------------------------------------------------
  foreach v_field in array v_merge_fields loop
    v_choice := case
      when v_choices->>v_field = 'source' then 'source'
      when v_choices->>v_field = 'concat' and v_field = any (v_concat_fields) then 'concat'
      else 'target'
    end;

    if v_choice = 'source' then
      v_patch := v_patch || jsonb_build_object(v_field, v_source->v_field);
      -- 国家口径：region 采用被合并档案时，country 一并对齐，避免两列不一致
      if v_field = 'region' then
        v_patch := v_patch || jsonb_build_object('country', v_source->'country');
      end if;
    elsif v_choice = 'concat' then
      v_patch := v_patch || jsonb_build_object(
        v_field,
        nullif(
          concat_ws(
            E'\n\n',
            nullif(btrim(coalesce(v_target->>v_field, '')), ''),
            nullif(btrim(coalesce(v_source->>v_field, '')), '')
          ),
          ''
        )
      );
    end if;

    v_choice_log := v_choice_log || jsonb_build_object(v_field, v_choice);
  end loop;

  -- 联系方式组：source 时电话与邮箱一起取源档案；target / keep_both 保留主档案原组
  if v_contact_choice = 'source' then
    v_patch := v_patch || jsonb_build_object(
      'phone', v_source->'phone',
      'email', v_source->'email'
    );
  end if;
  v_choice_log := v_choice_log || jsonb_build_object('contact', v_contact_choice);

  -- 字段选择明细：修改历史里逐行展示「原值 → 合并后值」
  foreach v_field in array v_merge_fields loop
    if (v_choice_log->>v_field) is distinct from 'target' then
      v_changes := v_changes || jsonb_build_array(
        jsonb_build_object(
          'field', v_field,
          'from', coalesce(v_target->>v_field, ''),
          'to', coalesce(v_patch->>v_field, '')
        )
      );
    end if;
  end loop;

  if v_contact_choice is distinct from 'target' then
    v_changes := v_changes || jsonb_build_array(
      jsonb_build_object(
        'field', 'contact',
        'from', coalesce(v_contact_from, ''),
        'to', coalesce(v_contact_to, '')
      )
    );
  end if;

  -- 社媒链接始终合并：主档案在前、被合并档案在后，按 url 去重
  select coalesce(jsonb_agg(entry order by ord), '[]'::jsonb)
    into v_links
    from (
      select distinct on (lower(coalesce(entry->>'url', ''))) entry, ord
        from (
          select t.value as entry, t.ordinality as ord
            from jsonb_array_elements(coalesce(v_target->'social_links', '[]'::jsonb)) with ordinality as t
          union all
          select s.value as entry, s.ordinality + 1000 as ord
            from jsonb_array_elements(coalesce(v_source->'social_links', '[]'::jsonb)) with ordinality as s
        ) all_links
       where coalesce(btrim(entry->>'url'), '') <> ''
       order by lower(coalesce(entry->>'url', '')), ord
    ) deduped;
  v_patch := v_patch || jsonb_build_object('social_links', v_links);

  -- 按白名单拼 SET：全部是 text 列，social_links 单独用 jsonb 取值
  -- phone / email 不参与单列选择，但 contact = source 时会随组一起写入，因此纳入 SET 循环
  -- country 不参与选择，但 region 采用被合并档案时需要同步，因此一并纳入 SET 循环
  foreach v_field in array (v_merge_fields || array['phone', 'email', 'country', 'social_links']) loop
    if v_patch ? v_field then
      if v_field = 'social_links' then
        v_sets := v_sets || array['social_links = ($1->''social_links'')']::text[];
      else
        v_sets := v_sets || format('%I = ($1->>%L)', v_field, v_field);
      end if;
    end if;
  end loop;

  if array_length(v_sets, 1) > 0 then
    execute format(
      'update crm_accounts set %s, updated_at = now() where id = $2',
      array_to_string(v_sets, ', ')
    ) using v_patch, p_target_id;
  end if;

  -- ---------------------------------------------------------------------
  -- 2. 联系人：联系方式按「组」判重后迁移
  --    - 邮箱相同 = 同一个人：把源侧电话/手机补进目标同一联系人，源侧联系人留在归档档案
  --    - 电话/WhatsApp 相同但邮箱不同 = 不是同一个人，两条都迁到主档案
  --    - keep_both：源档案档案级那组联系方式另建次要联系人（同邮箱命中时只补电话）
  -- ---------------------------------------------------------------------

  -- 源档案主联系人姓名：keep_both 新建次要联系人时的命名兜底
  select nullif(btrim(name), '')
    into v_source_primary_name
    from crm_contacts
   where account_id = p_source_id
   order by is_primary desc, created_at asc, id asc
   limit 1;

  -- 同邮箱且确实能补全电话/手机的人数，供合并摘要展示
  select count(*)::int
    into v_merged_contacts
    from crm_contacts c
   where c.account_id = p_source_id
     and coalesce(btrim(c.email), '') <> ''
     and exists (
       select 1
         from crm_contacts t
        where t.account_id = p_target_id
          and lower(btrim(t.email)) = lower(btrim(c.email))
          and (
            (coalesce(btrim(t.mobile), '') = '' and coalesce(btrim(c.mobile), '') <> '')
            or (coalesce(btrim(t.phone), '') = '' and coalesce(btrim(c.phone), '') <> '')
          )
     );

  -- 同一个人（邮箱相同）：只补空，不覆盖主档案已有电话/手机
  update crm_contacts t
     set mobile = coalesce(nullif(btrim(t.mobile), ''), nullif(btrim(c.mobile), '')),
         phone = coalesce(nullif(btrim(t.phone), ''), nullif(btrim(c.phone), '')),
         updated_at = now()
    from crm_contacts c
   where c.account_id = p_source_id
     and coalesce(btrim(c.email), '') <> ''
     and t.id = (
       select t2.id
         from crm_contacts t2
        where t2.account_id = p_target_id
          and lower(btrim(t2.email)) = lower(btrim(c.email))
        order by t2.is_primary desc, t2.created_at asc, t2.id asc
        limit 1
     );

  -- 目标已有主联系人时，源档案的主联系人降级，避免迁入后出现两个主联系人
  update crm_contacts c
     set is_primary = false
   where c.account_id = p_source_id
     and c.is_primary
     and exists (select 1 from crm_contacts t where t.account_id = p_target_id and t.is_primary);

  -- 迁移：只有「邮箱相同」的联系人算同一个人并留在归档档案；
  -- 电话相同但邮箱不同属于不同的人，照常迁移（两条都保留在目标档案）
  with moved as (
    update crm_contacts c
       set account_id = p_target_id,
           department_id = v_target_dept,
           updated_at = now()
     where c.account_id = p_source_id
       and not exists (
         select 1
           from crm_contacts t
          where t.account_id = p_target_id
            and coalesce(btrim(c.email), '') <> ''
            and lower(btrim(t.email)) = lower(btrim(c.email))
       )
    returning 1
  )
  select count(*)::int into v_contacts from moved;

  -- 迁移后仍挂在源档案上的就是被判定为同一个人的同邮箱联系人
  select count(*)::int into v_dup_contacts from crm_contacts where account_id = p_source_id;

  -- 「两者都保留」：把源档案档案级那组联系方式补成次要联系人
  if v_contact_choice = 'keep_both' then
    v_group_phone := nullif(btrim(coalesce(v_source->>'phone', '')), '');
    v_group_email := nullif(btrim(coalesce(v_source->>'email', '')), '');

    if v_group_phone is not null or v_group_email is not null then
      select t.id
        into v_contact_id
        from crm_contacts t
       where t.account_id = p_target_id
         and v_group_email is not null
         and lower(btrim(coalesce(t.email, ''))) = lower(v_group_email)
       order by t.is_primary desc, t.created_at asc, t.id asc
       limit 1;

      if v_contact_id is not null then
        -- 邮箱命中目标已有联系人：电话补进该联系人，不新建
        if v_group_phone is not null then
          update crm_contacts
             set phone = coalesce(nullif(btrim(phone), ''), v_group_phone),
                 updated_at = now()
           where id = v_contact_id;
        end if;
      elsif v_group_email is null and exists (
        select 1
          from crm_contacts t
         where t.account_id = p_target_id
           and btrim(coalesce(t.phone, '')) = v_group_phone
      ) then
        -- 只有电话且目标已有同一号码：没有新增信息，不重复建
        null;
      else
        insert into crm_contacts
          (tenant_id, department_id, account_id, name, phone, email, is_primary, created_by)
        values
          (v_tenant, v_target_dept, p_target_id,
           coalesce(v_source_primary_name, v_source->>'name'),
           v_group_phone, v_group_email, false, v_user);
        v_created_contacts := 1;
      end if;
    end if;
  end if;

  -- ---------------------------------------------------------------------
  -- 3. 客户属性型数据：随客户迁到目标部门
  -- ---------------------------------------------------------------------
  with moved as (
    update crm_interactions
       set account_id = p_target_id,
           department_id = v_target_dept,
           updated_at = now()
     where account_id = p_source_id
    returning 1
  )
  select count(*)::int into v_interactions from moved;

  -- 联系记录已随客户迁到主档案；若其 contact_id 仍指向留在源档案的同邮箱联系人，
  -- 按邮箱重绑到主档案的同一联系人（主联系人优先，其次创建时间最早、ID 最小），
  -- 避免目标部门的人查看合并后的时间线时联系人为空。
  -- 电话相同但邮箱不同的联系人已整体迁入，不需要也无法按电话重绑。
  update crm_interactions i
     set contact_id = hit.id,
         updated_at = now()
    from crm_contacts c
    cross join lateral (
      select t.id
        from crm_contacts t
       where t.account_id = p_target_id
         and coalesce(btrim(c.email), '') <> ''
         and lower(btrim(t.email)) = lower(btrim(c.email))
       order by t.is_primary desc, t.created_at asc, t.id asc
       limit 1
    ) as hit
   where i.account_id = p_target_id
     and i.contact_id = c.id
     and c.account_id = p_source_id;

  with moved as (
    update crm_customer_products
       set account_id = p_target_id,
           department_id = v_target_dept,
           updated_at = now()
     where account_id = p_source_id
    returning 1
  )
  select count(*)::int into v_products from moved;

  -- ---------------------------------------------------------------------
  -- 4. 归档邮件 / 文档：只挂接客户，保留原邮箱与文档归属
  -- ---------------------------------------------------------------------
  with moved as (
    update mail_messages
       set crm_account_id = p_target_id
     where crm_account_id = p_source_id
    returning 1
  )
  select count(*)::int into v_mails from moved;

  -- 归档邮件的联系人引用同样重绑：邮件已随客户迁到主档案，
  -- 若 crm_contact_id 仍指向留在源档案的同邮箱联系人，按邮箱改挂主档案的同一联系人。
  update mail_messages m
     set crm_contact_id = hit.id
    from crm_contacts c
    cross join lateral (
      select t.id
        from crm_contacts t
       where t.account_id = p_target_id
         and coalesce(btrim(c.email), '') <> ''
         and lower(btrim(t.email)) = lower(btrim(c.email))
       order by t.is_primary desc, t.created_at asc, t.id asc
       limit 1
    ) as hit
   where m.crm_account_id = p_target_id
     and m.crm_contact_id = c.id
     and c.account_id = p_source_id;

  with moved as (
    update crm_documents
       set account_id = p_target_id
     where account_id = p_source_id
    returning 1
  )
  select count(*)::int into v_documents from moved;

  -- ---------------------------------------------------------------------
  -- 5. 报价 / 合同 / 寄样：只挂接客户，部门与销售归属保持原样（财务与库存口径不平移）
  -- ---------------------------------------------------------------------
  with moved as (
    update quotes set account_id = p_target_id where account_id = p_source_id returning 1
  )
  select count(*)::int into v_quotes from moved;

  with moved as (
    update contracts set account_id = p_target_id where account_id = p_source_id returning 1
  )
  select count(*)::int into v_contracts from moved;

  with moved as (
    update samples set account_id = p_target_id where account_id = p_source_id returning 1
  )
  select count(*)::int into v_samples from moved;

  with moved as (
    update sample_shipments set account_id = p_target_id where account_id = p_source_id returning 1
  )
  select count(*)::int into v_shipments from moved;

  -- ---------------------------------------------------------------------
  -- 6. 投诉 / 银行账户 / 中信保：可见性跟随客户，只挂接 account_id
  -- ---------------------------------------------------------------------
  with moved as (
    update crm_complaints set account_id = p_target_id where account_id = p_source_id returning 1
  )
  select count(*)::int into v_complaints from moved;

  with moved as (
    update crm_bank_accounts set account_id = p_target_id where account_id = p_source_id returning 1
  )
  select count(*)::int into v_banks from moved;

  with moved as (
    update crm_credit_insurances set account_id = p_target_id where account_id = p_source_id returning 1
  )
  select count(*)::int into v_insurances from moved;

  -- ---------------------------------------------------------------------
  -- 7. 收尾：取消源档案的待审批领用申请、关闭其未处理提醒
  -- ---------------------------------------------------------------------
  update crm_claim_requests
     set status = 'cancelled',
         decided_at = now(),
         decision_note = '客户合并，领用申请自动取消'
   where account_id = p_source_id
     and status = 'pending';

  -- 提醒是派生数据：源档案归档后不再续期，直接关闭避免继续打扰
  update reminders
     set status = 'done', updated_at = now()
   where tenant_id = v_tenant
     and target_type = 'customer'
     and target_id = p_source_id
     and status in ('open', 'snoozed');

  -- 资源级共享随档案迁移：同成员同能力已在主档案时保留目标行，避免共享悬挂在已归档档案上
  update resource_shares s
     set resource_id = p_target_id
   where s.tenant_id = v_tenant
     and s.resource_type = 'crm_account'
     and s.resource_id = p_source_id
     and not exists (
       select 1
         from resource_shares t
        where t.tenant_id = s.tenant_id
          and t.resource_type = 'crm_account'
          and t.resource_id = p_target_id
          and t.grantee_user_id = s.grantee_user_id
          and t.capability = s.capability
     );

  delete from resource_shares s
   where s.tenant_id = v_tenant
     and s.resource_type = 'crm_account'
     and s.resource_id = p_source_id;

  -- 主档案无负责人时自动归属：优先沿用被合并档案的跟进人，双方都无主才归发起人。
  -- 目的是合并通过后直接进入业务员的「我的客户」，不必再走领用或重点池确认。
  if (v_target->>'owner_user_id') is null then
    v_assign_owner := coalesce((v_source->>'owner_user_id')::uuid, p_fallback_owner);
    if v_assign_owner is not null then
      update crm_accounts
         set owner_user_id = v_assign_owner,
             pool_status = 'private',
             protection_until = now() + interval '90 days',
             released_reason = null,
             key_pending_at = null,
             updated_at = now()
       where id = p_target_id;

      insert into crm_assignments
        (tenant_id, account_id, action, from_user_id, to_user_id,
         from_pool_status, to_pool_status, reason, operated_by)
      values
        (v_tenant, p_target_id, 'assign', null, v_assign_owner,
         v_target->>'pool_status', 'private', '合并后自动归属', v_user);

      -- 客户已有负责人，不再留在公海申请队列里
      update crm_claim_requests
         set status = 'cancelled',
             decided_by = v_user,
             decided_at = now(),
             decision_note = '客户已完成合并并自动归属'
       where tenant_id = v_tenant
         and account_id = p_target_id
         and status = 'pending';

      select nullif(btrim(u.name), '') into v_assign_name
        from users u
       where u.id = v_assign_owner;
    end if;
  end if;

  update crm_accounts
     set merged_into_id = p_target_id,
         archived_at = now(),
         updated_at = now()
   where id = p_source_id;

  -- 涉及该档案的待审批合并申请自动取消，避免审批到已归档/已合并的档案
  -- （审批通过时本函数由 crm_merge_decide 调用，随后会把当前申请改为 approved）
  update crm_merge_requests
     set status = 'cancelled',
         decided_at = now(),
         decision_note = '客户已完成合并，申请自动取消'
   where tenant_id = v_tenant
     and status = 'pending'
     and (source_account_id = p_source_id or target_account_id = p_source_id);

  v_counts := jsonb_build_object(
    'contacts', v_contacts,
    'contacts_merged', v_merged_contacts,
    'contacts_created', v_created_contacts,
    'contact_duplicates', v_dup_contacts,
    'interactions', v_interactions,
    'mail_messages', v_mails,
    'customer_products', v_products,
    'documents', v_documents,
    'quotes', v_quotes,
    'contracts', v_contracts,
    'samples', v_samples,
    'sample_shipments', v_shipments,
    'complaints', v_complaints,
    'bank_accounts', v_banks,
    'credit_insurances', v_insurances,
    'social_links', jsonb_array_length(v_links),
    'owner_assigned_to', v_assign_owner,
    'owner_assigned_name', v_assign_name,
    'field_choices', v_choice_log,
    'field_changes', v_changes
  );

  insert into crm_merges
    (tenant_id, source_account_id, target_account_id, source_code, target_code,
     moved_contacts, moved_counts, reason, merged_by)
  values
    (v_tenant, p_source_id, p_target_id, v_source->>'code', v_target->>'code',
     v_contacts, v_counts, nullif(btrim(coalesce(p_reason, '')), ''), v_user)
  returning id into v_merge_id;

  return v_counts || jsonb_build_object(
    'merge_id', v_merge_id,
    'source_code', v_source->>'code',
    'target_code', v_target->>'code'
  );
end;
$fn$;

-- 兼容旧的三参数签名：等价于「全部字段保留主档案」
create or replace function app.crm_merge_accounts(
  p_source_id uuid,
  p_target_id uuid,
  p_reason text
)
returns jsonb
language sql
security definer
set search_path = public, pg_temp
as $fn$
  select app.crm_merge_accounts(p_source_id, p_target_id, p_reason, '{}'::jsonb)
$fn$;

revoke all on function app.crm_merge_accounts(uuid, uuid, text) from public;
revoke all on function app.crm_merge_accounts(uuid, uuid, text, jsonb, uuid) from public;
grant execute on function app.crm_merge_accounts(uuid, uuid, text) to jxf_app;
grant execute on function app.crm_merge_accounts(uuid, uuid, text, jsonb, uuid) to jxf_app;

-- ---------------------------------------------------------------------------
-- 合并记录：可见性跟随目标客户；只追加，写入只经函数
-- ---------------------------------------------------------------------------
alter table crm_merges enable row level security;

drop policy if exists crm_merges_read on crm_merges;
create policy crm_merges_read on crm_merges
  for select
  to jxf_app
  using (
    tenant_id = app.current_tenant_id()
    and (
      exists (select 1 from crm_accounts a where a.id = target_account_id)
      or exists (select 1 from crm_accounts a where a.id = source_account_id)
    )
  );

revoke insert, update, delete, truncate on crm_merges from jxf_app;
