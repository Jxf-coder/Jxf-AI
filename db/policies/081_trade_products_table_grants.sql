-- ============================================================================
-- 081 产品域表权限显式授予
--
-- 与 080 同口径：默认权限只对 jxf_owner 创建的表生效；
-- 若迁移由其他角色执行，或历史库补建过产品域表，jxf_app 可能缺少 SELECT，
-- 客户档案「商品信息」页签会直接报 permission denied。
--
-- products 的敏感列（成本价/采购价/底价/最低毛利）仍由 066 的列级授权收口，
-- 这里只对其他产品域表补表级授权，绝不放开 products 的整表 SELECT。
-- ============================================================================

revoke all on table product_categories from public;
grant select, insert, update, delete on product_categories to jxf_app;

revoke all on table product_prices from public;
grant select, insert, update, delete on product_prices to jxf_app;

revoke all on table crm_customer_products from public;
grant select, insert, update, delete on crm_customer_products to jxf_app;
