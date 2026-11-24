-- 出货明细补齐箱型统计字段：20'FT 单托/双托/不打托箱数与单箱净重、毛重

alter table contract_shipment_items
  add column if not exists carton_20ft_single integer not null default 0,
  add column if not exists carton_20ft_double integer not null default 0,
  add column if not exists carton_20ft_bulk integer not null default 0,
  add column if not exists carton_net_weight numeric(10,3),
  add column if not exists carton_gross_weight numeric(10,3);
