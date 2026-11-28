-- ============================================================================
-- 084 报价单附加项：新列授权
--
-- quotes 为列级 SELECT 授权，新增列必须显式授予，否则整条查询会 42501。
-- 085 已收回 quotes 表级 INSERT/UPDATE，写权限改为按列白名单；本文件对
-- additional_label / additional_amount 的 INSERT/UPDATE 显式授权是必需项。
-- ============================================================================

grant select (additional_label, additional_amount) on quotes to jxf_app;
grant insert (additional_label, additional_amount) on quotes to jxf_app;
grant update (additional_label, additional_amount) on quotes to jxf_app;
