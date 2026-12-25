-- 098 合同签署列授权（对应迁移 0130）
--
-- 069 在每次 migrate 重放策略时都会 revoke select on contracts 再按列授权，
-- 因此签署字段的授权必须放在其后的策略文件里重放，否则会被清掉。

grant select (signed_at, signed_by) on contracts to jxf_app;
