-- ============================================================================
-- 报价单与合同自定义选项默认值
--
-- 为每个租户写入报价/合同共用的 11 组字典：价格条款、付款方式、起运港、
-- 目的港、运输方式、质量条款、包装条款、保险条款、检验条款、不可抗力、
-- 仲裁与争议。编码规则沿用「短别名_业务码」。
--
-- 重放安全：on conflict do nothing；租户自定义删除后重放会重新补齐默认项，
-- 与 0057/0058/0127 的默认字典行为一致。
-- ============================================================================

insert into trade_dictionaries (tenant_id, dict_type, code, label, sort, enabled)
select t.tenant_id, v.dict_type, v.code, v.label, v.sort, true
  from (select distinct tenant_id from departments) t
  cross join (values
    -- 价格条款
    ('price_term', 'pt_fob', 'FOB', 10),
    ('price_term', 'pt_cif', 'CIF', 20),
    ('price_term', 'pt_cfr', 'CFR', 30),
    ('price_term', 'pt_exw', 'EXW', 40),
    ('price_term', 'pt_fca', 'FCA', 50),
    ('price_term', 'pt_ddp', 'DDP', 60),
    ('price_term', 'pt_dap', 'DAP', 70),
    -- 付款方式
    ('payment_term', 'pay_tt', 'T/T Telegraphic Transfer', 10),
    ('payment_term', 'pay_lc', 'L/C Letter of Credit', 20),
    ('payment_term', 'pay_dp', 'D/P Documents against Payment', 30),
    ('payment_term', 'pay_da', 'D/A Documents against Acceptance', 40),
    ('payment_term', 'pay_western_union', 'Western Union', 50),
    ('payment_term', 'pay_moneygram', 'MoneyGram', 60),
    ('payment_term', 'pay_paypal', 'PayPal', 70),
    ('payment_term', 'pay_escrow', 'Escrow', 80),
    ('payment_term', 'pay_oa', 'OA Open Account', 90),
    ('payment_term', 'pay_cash_advance', 'Cash in advance', 100),
    ('payment_term', 'pay_cash_delivery', 'Cash on delivery', 110),
    ('payment_term', 'pay_bank_draft', 'Bank Draft', 120),
    ('payment_term', 'pay_cheque', 'Cheque', 130),
    -- 起运港
    ('port_of_loading', 'pol_shanghai', 'Shanghai', 10),
    ('port_of_loading', 'pol_ningbo', 'Ningbo', 20),
    ('port_of_loading', 'pol_shenzhen', 'Shenzhen', 30),
    ('port_of_loading', 'pol_guangzhou', 'Guangzhou', 40),
    ('port_of_loading', 'pol_qingdao', 'Qingdao', 50),
    ('port_of_loading', 'pol_tianjin', 'Tianjin', 60),
    ('port_of_loading', 'pol_xiamen', 'Xiamen', 70),
    ('port_of_loading', 'pol_dalian', 'Dalian', 80),
    ('port_of_loading', 'pol_fuzhou', 'Fuzhou', 90),
    ('port_of_loading', 'pol_zhuhai', 'Zhuhai', 100),
    ('port_of_loading', 'pol_nanjing', 'Nanjing', 110),
    ('port_of_loading', 'pol_wuhan', 'Wuhan', 120),
    ('port_of_loading', 'pol_chongqing', 'Chongqing', 130),
    ('port_of_loading', 'pol_lianyungang', 'Lianyungang', 140),
    ('port_of_loading', 'pol_yantai', 'Yantai', 150),
    -- 目的港
    ('port_of_discharge', 'pod_singapore', 'Singapore', 10),
    ('port_of_discharge', 'pod_rotterdam', 'Rotterdam', 20),
    ('port_of_discharge', 'pod_los_angeles', 'Los Angeles', 30),
    ('port_of_discharge', 'pod_hamburg', 'Hamburg', 40),
    ('port_of_discharge', 'pod_busan', 'Busan', 50),
    ('port_of_discharge', 'pod_kaohsiung', 'Kaohsiung', 60),
    ('port_of_discharge', 'pod_antwerp', 'Antwerp', 70),
    ('port_of_discharge', 'pod_yokohama', 'Yokohama', 80),
    ('port_of_discharge', 'pod_felixstowe', 'Felixstowe', 90),
    ('port_of_discharge', 'pod_laem_chabang', 'Laem Chabang', 100),
    -- 运输方式
    ('shipping_method', 'sm_sea', '海运', 10),
    ('shipping_method', 'sm_air', '空运', 20),
    ('shipping_method', 'sm_land', '陆运', 30),
    ('shipping_method', 'sm_express', '快递', 40),
    ('shipping_method', 'sm_multimodal', '多式联运', 50),
    -- 条款类
    ('quality_clause', 'qc_default', 'The goods shall conform to the quality standard as agreed by both parties. The buyer shall raise quality objection within the agreed time after receiving the goods.', 10),
    ('packaging_clause', 'pc_default', 'Goods shall be packed in export standard packing suitable for long-distance sea transportation, to prevent damage, moisture and corrosion.', 10),
    ('insurance_clause', 'ic_default', 'Insurance shall be covered by [Buyer / Seller] for 110% of the invoice value against all risks as per the relevant clauses.', 10),
    ('inspection_clause', 'insp_default', 'The seller may arrange inspection before shipment. The buyer has the right to re-inspect the goods upon arrival at destination.', 10),
    ('force_majeure', 'fm_default', 'Either party shall not be liable for failure to perform the contract due to force majeure events beyond reasonable control, such as natural disasters, war, epidemic, etc.', 10),
    ('arbitration_clause', 'ac_default', 'Any dispute arising from this contract shall be settled through friendly negotiation. If negotiation fails, disputes shall be submitted to arbitration in [city] in accordance with the arbitration rules.', 10)
  ) as v(dict_type, code, label, sort)
on conflict (tenant_id, dict_type, code) do nothing;
