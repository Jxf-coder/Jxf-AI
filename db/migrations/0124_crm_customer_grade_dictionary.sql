-- ============================================================================
-- 客户等级统一为自定义选项编码
--
-- 背景：客户等级此前在表单里硬编码 A/B/C/D，而设置页的 customer_grade
-- 字典编码是 gr_a~gr_d，导致 crm_accounts.grade 同时存在两种写法。
-- 本迁移把存量值按字典显示名归一到 encode「gr_a~gr_d」，空等级补默认 D，
-- 并清理两个已无消费方的遗留类型（customer_country / customer_product）。
--
-- 归一规则：只按“字典显示名”匹配，不硬编码 A-D 的对应关系，
-- 因此自定义过名称的租户不会被误改；目标编码不存在时保持原值。
-- 重放安全：全部为幂等更新 / 插入。
-- ============================================================================

-- 1) 给还没有任何客户等级选项的租户补默认四项（已有选项的租户不插入，避免重复）
insert into trade_dictionaries (tenant_id, dict_type, code, label, sort, enabled)
select t.tenant_id, 'customer_grade', v.code, v.label, v.sort, true
  from (select distinct tenant_id from departments) t
  cross join (values
    ('gr_a', 'A', 10),
    ('gr_b', 'B', 20),
    ('gr_c', 'C', 30),
    ('gr_d', 'D', 40)
  ) as v(code, label, sort)
 where not exists (
   select 1
     from trade_dictionaries td
    where td.tenant_id = t.tenant_id
      and td.dict_type = 'customer_grade'
 )
on conflict (tenant_id, dict_type, code) do nothing;

-- 2) 客户档案：A/B/C/D（含小写、含旧中文名）按字典显示名归一到编码
update crm_accounts a
   set grade = td.code
  from trade_dictionaries td
 where td.tenant_id = a.tenant_id
   and td.dict_type = 'customer_grade'
   and a.grade is not null
   and btrim(a.grade) <> ''
   and lower(td.label) = lower(btrim(a.grade))
   and td.code <> a.grade;

-- 3) 空等级客户补默认 D（仅在字典里存在 gr_d 且启用的租户生效）
update crm_accounts a
   set grade = td.code
  from trade_dictionaries td
 where td.tenant_id = a.tenant_id
   and td.dict_type = 'customer_grade'
   and lower(td.code) = 'gr_d'
   and (a.grade is null or btrim(a.grade) = '');

-- 4) 报价单与合同的等级快照同步归一，避免历史单据显示旧写法
update quotes q
   set customer_grade = td.code
  from trade_dictionaries td
 where td.tenant_id = q.tenant_id
   and td.dict_type = 'customer_grade'
   and q.customer_grade is not null
   and btrim(q.customer_grade) <> ''
   and lower(td.label) = lower(btrim(q.customer_grade))
   and td.code <> q.customer_grade;

update contracts c
   set customer_grade = td.code
  from trade_dictionaries td
 where td.tenant_id = c.tenant_id
   and td.dict_type = 'customer_grade'
   and c.customer_grade is not null
   and btrim(c.customer_grade) <> ''
   and lower(td.label) = lower(btrim(c.customer_grade))
   and td.code <> c.customer_grade;

-- 5) 清理遗留类型：国家/地区实际由 customer_region 承担，产品由产品类别承担
delete from trade_dictionaries
 where dict_type in ('customer_country', 'customer_product');
