-- 产品类别补充简码：用于列表紧凑展示与快速识别（可为空，不参与唯一约束）
alter table product_categories add column if not exists short_code varchar(40);
