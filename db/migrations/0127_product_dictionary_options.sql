-- ============================================================================
-- 产品管理自定义选项默认值
--
-- 为每个租户写入产品相关的 8 组字典：产品、产品名称、规格、计价单位、
-- 包装方式、包装单位、币种、海关代码。产品与产品名称按 BD 编码一一对应，
-- 编码规则沿用「短别名_业务码」。
--
-- 重放安全：on conflict do nothing；租户自定义删除后重放会重新补齐默认项，
-- 与 0057/0058 的默认字典行为一致。
-- ============================================================================

insert into trade_dictionaries (tenant_id, dict_type, code, label, sort, enabled)
select t.tenant_id, v.dict_type, v.code, v.label, v.sort, true
  from (select distinct tenant_id from departments) t
  cross join (values
    -- 产品
    ('product', 'pd_bd118', 'BD118', 10),
    ('product', 'pd_bd119', 'BD119', 20),
    ('product', 'pd_bd4000', 'BD4000', 30),
    ('product', 'pd_bd128', 'BD128', 40),
    ('product', 'pd_bd168', 'BD168', 50),
    ('product', 'pd_bd218', 'BD218', 60),
    ('product', 'pd_bd219', 'BD219', 70),
    ('product', 'pd_bd131', 'BD131', 80),
    ('product', 'pd_bd132', 'BD132', 90),
    ('product', 'pd_bd138', 'BD138', 100),
    ('product', 'pd_bd228', 'BD228', 110),
    ('product', 'pd_bd229', 'BD229', 120),
    ('product', 'pd_bd339', 'BD339', 130),
    ('product', 'pd_bd338', 'BD338', 140),
    ('product', 'pd_bd328', 'BD328', 150),
    ('product', 'pd_bd329', 'BD329', 160),
    ('product', 'pd_bd318', 'BD318', 170),
    ('product', 'pd_bd238', 'BD238', 180),
    -- 产品名称
    ('product_name', 'pn_bd118', 'BD118 Water-based Two-Component Acrylic Polymer Waterproof Coating', 10),
    ('product_name', 'pn_bd119', 'BD119 Water-based Cementitious Crystalline Waterproof Coating', 20),
    ('product_name', 'pn_bd4000', 'BD4000 High-Elasticity Red Rubber Waterproof Roof Coating', 30),
    ('product_name', 'pn_bd128', 'BD128 Weather-Resistant Architectural Exterior Acrylic Emulsion Coating', 40),
    ('product_name', 'pn_bd168', 'BD168 Eco-Friendly Architectural Interior Acrylic Emulsion Coating', 50),
    ('product_name', 'pn_bd218', 'BD218 Energy-Saving Aerogel Thermal Insulation Architectural Coating', 60),
    ('product_name', 'pn_bd219', 'BD219 High-Efficiency Aerogel Thermal Insulation Mid-Coat', 70),
    ('product_name', 'pn_bd131', 'BD131 High-Adhesion Leveling Interior Wall Putty Powder', 80),
    ('product_name', 'pn_bd132', 'BD132 Weather-Resistant Anti-Cracking Exterior Wall Putty Powder', 90),
    ('product_name', 'pn_bd138', 'BD138 High-Bond Anti-Debonding Tile Back Adhesive', 100),
    ('product_name', 'pn_bd228', 'BD228 Water-Based Alkali-Resistant Sealing Exterior & Interior Primer', 110),
    ('product_name', 'pn_bd229', 'BD229 Water-Based High-Gloss Protective Finish Topcoat', 120),
    ('product_name', 'pn_bd339', 'BD339 High-Performance Non-Intumescent Fire Retardant Coating for Steel Structures', 130),
    ('product_name', 'pn_bd338', 'BD338 High-Performance Intumescent Fire Retardant Coating for Steel Structures', 140),
    ('product_name', 'pn_bd328', 'BD328 Eco-Friendly Protective Powder Coating for Electrostatic Spray', 150),
    ('product_name', 'pn_bd329', 'BD329 High-Adhesion Anti-Corrosion Steel Structure Industrial Coating', 160),
    ('product_name', 'pn_bd318', 'BD318 Water-Based Epoxy Colored Sand High-Wear Self-Leveling Flooring Coating', 170),
    ('product_name', 'pn_bd238', 'BD238 Ready-to-Use Seamless Waterproof Decorative Micro Cement', 180),
    -- 规格
    ('product_spec', 'sp_18l', '18L', 10),
    ('product_spec', 'sp_20l', '20L', 20),
    ('product_spec', 'sp_50l', '50L', 30),
    -- 计价单位
    ('price_unit', 'pu_piecs', 'piecs', 10),
    ('price_unit', 'pu_set', 'set', 20),
    ('price_unit', 'pu_carton', 'carton', 30),
    ('price_unit', 'pu_drum', 'drum', 40),
    ('price_unit', 'pu_bag', 'bag', 50),
    ('price_unit', 'pu_meter', 'meter', 60),
    ('price_unit', 'pu_kilogram', 'kilogram', 70),
    ('price_unit', 'pu_gallon', 'gallon', 80),
    -- 包装方式
    ('packaging', 'pk_pallet', 'Pallet', 10),
    ('packaging', 'pk_bulk', 'Bulk', 20),
    ('packaging', 'pk_box', 'Box', 30),
    -- 包装单位
    ('pack_unit', 'ku_pail', 'pail', 10),
    ('pack_unit', 'ku_bag', 'bag', 20),
    ('pack_unit', 'ku_drum', 'drum', 30),
    ('pack_unit', 'ku_set', 'set', 40),
    ('pack_unit', 'ku_pcs', 'pcs', 50),
    ('pack_unit', 'ku_bucket', 'bucket', 60),
    ('pack_unit', 'ku_tubes', 'tubes', 70),
    ('pack_unit', 'ku_cartridges', 'cartridges', 80),
    ('pack_unit', 'ku_sausages', 'sausages', 90),
    ('pack_unit', 'ku_barrel', 'barrel', 100),
    ('pack_unit', 'ku_kgs', 'kgs', 110),
    -- 币种
    ('currency', 'cu_usd', 'USD 美元', 10),
    ('currency', 'cu_eur', 'EUR 欧元', 20),
    ('currency', 'cu_gbp', 'GBP 英镑', 30),
    ('currency', 'cu_jpy', 'JPY 日元', 40),
    ('currency', 'cu_cny', 'CNY 人民币', 50),
    ('currency', 'cu_cad', 'CAD 加元', 60),
    ('currency', 'cu_hkd', 'HKD 港币', 70),
    ('currency', 'cu_aud', 'AUD 澳元', 80),
    ('currency', 'cu_sgd', 'SGD 新加坡元', 90),
    ('currency', 'cu_chf', 'CHF 瑞士法郎', 100),
    ('currency', 'cu_sek', 'SEK 瑞典克朗', 110),
    ('currency', 'cu_pln', 'PLN 波兰兹罗提', 120),
    ('currency', 'cu_nok', 'NOK 挪威克朗', 130),
    ('currency', 'cu_thb', 'THB 泰铢', 140),
    ('currency', 'cu_dkk', 'DKK 丹麦克朗', 150),
    ('currency', 'cu_nzd', 'NZD 新西兰元', 160),
    -- 海关代码
    ('hs_code', 'hs_3209100090', '水性墙漆: 3209 1000 90', 10)
  ) as v(dict_type, code, label, sort)
on conflict (tenant_id, dict_type, code) do nothing;
