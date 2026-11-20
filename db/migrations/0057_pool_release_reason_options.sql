-- ============================================================================
-- W1-30 · 置公原因改为自定义选项
--
-- 置公原因不再让成员手填，而是从 trade_dictionaries.pool_release_reason 里选。
-- 这里给存量租户写入七个默认项；编码写进 crm_accounts.released_reason，
-- 之后在 CRM 设置里改名称只会改 label，不影响已有客户档案。
-- 应用侧还有同一份兜底常量（DEFAULT_RELEASE_REASONS），避免新装环境选项为空。
-- ============================================================================

insert into trade_dictionaries (tenant_id, dict_type, code, label, sort, enabled)
select distinct d.tenant_id, 'pool_release_reason', v.code, v.label, v.sort, true
  from departments d
  cross join (values
    ('pr_spam', '垃圾询盘', 10),
    ('pr_not_needed', '客户不需要', 20),
    ('pr_overdue', '超期未联系', 30),
    ('pr_no_reply', '无二次回复', 40),
    ('pr_price', '价格不合适', 50),
    ('pr_other_supplier', '已找到其他供应商', 60),
    ('pr_local_buy', '已在当地购买', 70)
  ) as v(code, label, sort)
on conflict (tenant_id, dict_type, code) do nothing;
