-- ============================================================================
-- 报价单附加项（Additional Charges）
--
-- 报价单金额口径：小计 = 明细金额合计；合计 = 小计 + 附加金额。
-- 附加项用于运费、包装费、打样费等非商品行费用，保持「报价单」定位，
-- 不引入合同类的分期、税则与结算条款。
-- ============================================================================

alter table quotes add column if not exists additional_label varchar(120);
--> statement-breakpoint
alter table quotes add column if not exists additional_amount numeric(18,2) not null default 0;
