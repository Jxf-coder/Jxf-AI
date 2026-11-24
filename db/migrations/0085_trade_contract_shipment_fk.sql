-- 出货明细对合同明细改为级联删除：
-- 删除合同时会同时级联 contract_items 与 contract_shipments，
-- 若 contract_item_id 保持 restrict，删除顺序不确定会导致外键报错。
alter table contract_shipment_items
  drop constraint if exists contract_shipment_items_contract_item_id_fkey;

alter table contract_shipment_items
  add constraint contract_shipment_items_contract_item_id_fkey
  foreign key (contract_item_id) references contract_items(id) on delete cascade;
