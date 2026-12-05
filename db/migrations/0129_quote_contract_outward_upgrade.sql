-- ============================================================================
-- 0129 报价阶梯价 / 合同英文对外资料 / 收款账户 / 条款模板
--
-- 目标：
-- - 报价明细支持颜色、数值 MOQ、多档价格与可选包装信息；
-- - 合同明细支持颜色、包装方式与包装要求；
-- - 合同支持付款方式、固定收款账户快照、金额拆分、条款模板与买方快照；
-- - 客户/抬头补充英文法定名称与英文地址；
-- - 字典补充英文显示名，并新增 payment_method / packaging_type 两组默认项；
-- - 新增公司收款账户与合同条款模板两张租户级配置表。
-- ============================================================================

alter table quote_items
  add column if not exists color varchar(80),
  add column if not exists moq_qty numeric(18,3),
  add column if not exists price_tiers jsonb not null default '[]'::jsonb,
  add column if not exists packaging_type varchar(40),
  add column if not exists packaging_note varchar(500);

alter table contract_items
  add column if not exists color varchar(80),
  add column if not exists packaging_type varchar(40),
  add column if not exists packaging_note varchar(500);

alter table contracts
  add column if not exists payment_method varchar(80),
  add column if not exists payment_account_id uuid,
  add column if not exists payment_snapshot jsonb,
  add column if not exists subtotal_amount numeric(18,2) not null default 0,
  add column if not exists discount_amount numeric(18,2) not null default 0,
  add column if not exists freight_amount numeric(18,2) not null default 0,
  add column if not exists other_charges_amount numeric(18,2) not null default 0,
  add column if not exists terms_template_id uuid,
  add column if not exists buyer_snapshot jsonb;

alter table crm_accounts
  add column if not exists company_name_en text,
  add column if not exists address_en text;

alter table company_letterheads
  add column if not exists address_en text;

alter table trade_dictionaries
  add column if not exists label_en text;

-- 已有字典补英文显示名；运输方式原先是中文，需要映射为英文
update trade_dictionaries
   set label_en = label
 where label_en is null
   and dict_type <> 'shipping_method'
   and dict_type <> 'currency';

update trade_dictionaries
   set label_en = coalesce(substring(label from '^[A-Za-z]{3}'), label)
 where label_en is null
   and dict_type = 'currency';

update trade_dictionaries
   set label_en = case code
     when 'sm_sea' then 'Sea'
     when 'sm_air' then 'Air'
     when 'sm_land' then 'Land'
     when 'sm_express' then 'Express'
     when 'sm_multimodal' then 'Multimodal'
     else label
   end
 where label_en is null
   and dict_type = 'shipping_method';

-- 新增付款方式与包装方式默认项
insert into trade_dictionaries (tenant_id, dict_type, code, label, label_en, sort, enabled)
select t.tenant_id, v.dict_type, v.code, v.label, v.label_en, v.sort, true
  from (select distinct tenant_id from departments) t
  cross join (values
    ('payment_method', 'pm_tt', 'T/T Telegraphic Transfer', 'T/T Telegraphic Transfer', 10),
    ('payment_method', 'pm_paypal', 'PayPal', 'PayPal', 20),
    ('payment_method', 'pm_western_union', 'Western Union', 'Western Union', 30),
    ('payment_method', 'pm_lc', 'L/C Letter of Credit', 'L/C Letter of Credit', 40),
    ('payment_method', 'pm_other', 'Other', 'Other', 90),
    ('packaging_type', 'pkg_standard', 'Standard Packaging', 'Standard Packaging', 10),
    ('packaging_type', 'pkg_private_label', 'Private Label Packaging', 'Private Label Packaging', 20),
    ('packaging_type', 'pkg_custom', 'Other / Custom Packaging', 'Other / Custom Packaging', 30)
  ) as v(dict_type, code, label, label_en, sort)
on conflict (tenant_id, dict_type, code) do nothing;

-- 公司收款账户：按付款方式维护固定收款信息，合同只读引用并做快照
create table if not exists company_payment_accounts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  method varchar(80) not null,
  currency varchar(3),
  beneficiary varchar(200),
  bank_name varchar(200),
  bank_address varchar(400),
  account_number varchar(120),
  swift_code varchar(40),
  paypal_email varchar(200),
  wu_receiver_name varchar(200),
  wu_receiver_country varchar(120),
  wu_receiver_phone varchar(60),
  is_default boolean not null default false,
  enabled boolean not null default true,
  sort integer not null default 0,
  remark varchar(500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists company_payment_accounts_list_idx
  on company_payment_accounts (tenant_id, method, enabled, sort, created_at);

-- 合同条款模板：11 段英文条款，合同保存时快照到 contracts.terms
create table if not exists contract_term_templates (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  name varchar(120) not null,
  sections jsonb not null default '{}'::jsonb,
  is_default boolean not null default false,
  legal_approved boolean not null default false,
  status varchar(20) not null default 'active'
    check (status in ('active', 'inactive')),
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint contract_term_templates_name_unique unique (tenant_id, name)
);

create index if not exists contract_term_templates_list_idx
  on contract_term_templates (tenant_id, status, is_default desc, sort);

-- 每个租户补一份默认英文条款模板；已存在默认模板时不重复写入
insert into contract_term_templates (tenant_id, name, sections, is_default, legal_approved, status)
select t.tenant_id,
       'Standard Export Sales Contract',
       $json${
         "productSpecsQuality": "The goods shall conform to the specifications and quality standards agreed by both parties in this contract. The seller warrants that the goods are free from defects in material and workmanship.",
         "quantityTolerance": "The quantity delivered may vary within plus or minus five percent (5%) of the contracted quantity unless otherwise agreed in writing.",
         "pricePayment": "The prices stated in this contract are in the currency shown and are valid for the validity period of this contract. Payment shall be made in accordance with the payment terms specified above.",
         "deliveryShipment": "The seller shall arrange shipment by the latest shipment date stated in this contract. Partial shipment and transshipment are subject to the trade terms and the carrier's schedule.",
         "packagingMarking": "Goods shall be packed in export standard packing suitable for long-distance transportation. Shipping marks shall be agreed by both parties before shipment.",
         "inspectionAcceptance": "The seller may arrange inspection before shipment. The buyer shall inspect the goods upon arrival and notify the seller of any claim within the agreed claim period.",
         "claimsLiability": "Any claim shall be submitted in writing with supporting evidence. The seller's liability shall be limited to the value of the defective goods unless otherwise required by law.",
         "forceMajeure": "Neither party shall be liable for failure or delay in performance caused by force majeure events beyond its reasonable control, including natural disasters, war, epidemic, government actions and transportation disruptions.",
         "governingLaw": "This contract shall be governed by the laws of the People's Republic of China unless otherwise agreed in writing by both parties.",
         "disputeResolution": "Any dispute arising out of or in connection with this contract shall first be settled through friendly negotiation. If negotiation fails, the dispute shall be submitted to a mutually agreed arbitration institution.",
         "otherAgreements": "Any amendment or supplementary agreement to this contract shall be in writing and signed by both parties."
       }$json$::jsonb,
       true, true, 'active'
  from (select distinct tenant_id from departments) t
 where not exists (
   select 1 from contract_term_templates ct
    where ct.tenant_id = t.tenant_id and ct.is_default
 );
