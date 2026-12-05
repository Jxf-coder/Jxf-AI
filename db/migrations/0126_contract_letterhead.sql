-- 合同抬头快照：保存合同时固化所选公司抬头，打印与 PDF/XLSX 导出使用同一份快照，
-- 后续修改抬头库不会影响历史合同。
alter table contracts
  add column if not exists letterhead_snapshot jsonb;

comment on column contracts.letterhead_snapshot is
  '公司抬头快照：保存合同时由服务端固化，打印与导出使用；为空时回退当前默认抬头';
