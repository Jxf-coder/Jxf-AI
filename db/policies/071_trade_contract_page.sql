-- 071 合同页面扩展列授权
--
-- 069 已对 contracts 做列级 SELECT 收口，新增列必须显式授权。
-- 状态枚举扩展只影响 check 约束，不改变 RLS。

grant select (
  expected_ratio, exporter_signature, importer_signature,
  display_info, terms, other_info, approval_required
) on contracts to jxf_app;
