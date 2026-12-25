-- 企业抬头增加「公司公章」配置：审批通过的合同预览与导出 PDF 自动加盖
-- 公章文件落在 uploads/<租户ID>/company-seals/，由企业设置（组织架构）维护。

alter table company_letterheads add column if not exists seal_key text;
alter table company_letterheads add column if not exists seal_mime varchar(80);
alter table company_letterheads add column if not exists seal_name text;
alter table company_letterheads add column if not exists seal_size_bytes bigint not null default 0;
