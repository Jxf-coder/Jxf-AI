-- 079 CRM / 邮件常用查询索引
--
-- 说明：本文件随 db/policies 一并幂等执行，只做 create index if not exists，不修改数据。
-- 用于补足邮件全文检索、合同列表排序与审计历史按对象检索的索引缺口。

-- ---------------------------------------------------------------------------
-- 邮件中心关键字检索：subject / from_addr 走 ilike '%kw%'，B-tree 无法命中，
-- 需要 pg_trgm。扩展不可用时仅跳过索引，不阻断迁移。
-- ---------------------------------------------------------------------------
do $$
begin
  create extension if not exists pg_trgm;

  execute 'create index if not exists mail_messages_subject_trgm_idx
             on mail_messages using gin (subject gin_trgm_ops)';
  execute 'create index if not exists mail_messages_from_addr_trgm_idx
             on mail_messages using gin (from_addr gin_trgm_ops)';
exception
  when others then
    raise notice '跳过 pg_trgm 索引：%', sqlerrm;
end $$;

-- ---------------------------------------------------------------------------
-- 合同列表：按更新时间 / 签约日期排序
-- ---------------------------------------------------------------------------
create index if not exists contracts_tenant_updated_idx
  on contracts (tenant_id, updated_at desc);

create index if not exists contracts_tenant_date_idx
  on contracts (tenant_id, contract_date desc, code desc);

-- ---------------------------------------------------------------------------
-- 审计历史：档案详情的「变更历史」按目标对象倒序读取
-- ---------------------------------------------------------------------------
create index if not exists audit_events_target_idx
  on audit_events (tenant_id, target_type, target_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 群发统计：按账号 + 发件人聚合
-- ---------------------------------------------------------------------------
create index if not exists mail_messages_account_from_idx
  on mail_messages (tenant_id, account_id, from_addr);
