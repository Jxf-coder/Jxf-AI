-- ============================================================================
-- 085 quotes 写权限按列收口：真正排除 internal_fx_rate
--
-- 背景：quotes 由迁移角色创建时，00-init.sh 的 ALTER DEFAULT PRIVILEGES 已给
--       jxf_app 表级 SELECT/INSERT/UPDATE/DELETE。067 用
--       `revoke insert/update (internal_fx_rate) on quotes from jxf_app` 做列级
--       收回，但 PostgreSQL 的 ACL 是「表级 ∪ 列级」加法模型，没有列级 deny；
--       当时不存在列级写授权，列级 REVOKE 只会产生一条 notice，不改变 ACL，
--       因此 internal_fx_rate 的实际 INSERT/UPDATE 一直为 true。
--
-- 做法：收回 quotes 表级 INSERT/UPDATE，再按应用真实写入列重建列级授权，
--       明确不授予 internal_fx_rate；写敏感列只允许走 SECURITY DEFINER 函数
--       app.save_quote_financials（函数内校验 trade:quote_write + 归属 +
--       trade:fx_lock_read）。
--
-- 范围与不变项：
--   · 只动 quotes 的表级 INSERT/UPDATE 与列级写授权；
--   · SELECT 列白名单（067/068/069/083/084）保持不变；
--   · 表级 DELETE 保持不变；
--   · quotes 的 RLS 策略（067 的 read/insert/update/delete）保持不变；
--   · SECURITY DEFINER 函数（067/083 等）以 owner 权限执行，不受影响。
--
-- 维护提示：以下是按当前代码路径核对出的直接写列清单
--   （src/app/(app)/crm/quotes/actions.ts、api/crm/quotes/[id]/confirm/route.ts、
--     scripts/test-trade-quote-rls.mjs 等）；
--   新增「由应用直接写入」的 quotes 列时，必须同步追加到本文件的列授权，
--   否则会在保存/状态流转时报 42501。审批类列只由 SECURITY DEFINER 函数写入，
--   故意不在下列清单中。本文件为幂等语句，可随 migrate 反复执行。
-- ============================================================================

-- 先收回表级写权限，列级 REVOKE 才有意义
revoke insert, update on quotes from jxf_app;

-- 直接 INSERT 使用到的列（新建报价、复制报价）
grant insert (
  tenant_id, department_id, code, quote_date, valid_until, sales_user_id,
  account_id, contact_id, customer_grade, inquiry_ref, exporter, brand,
  total_amount, currency, fx_rate, amount_cny, price_term, price_term_note,
  payment_term, port_loading, port_destination, bank_account, bank_name,
  remark, additional_label, additional_amount, letterhead_snapshot,
  customer_info, status, revision_no, created_by
) on quotes to jxf_app;

-- 直接 UPDATE 使用到的列（保存编辑、状态流转、发送回写、客户确认、转合同）
-- 注意：internal_fx_rate 不在此列，只能经 app.save_quote_financials 写入
grant update (
  quote_date, valid_until, sales_user_id, account_id, contact_id, customer_grade,
  inquiry_ref, exporter, brand, total_amount, currency, fx_rate, amount_cny,
  price_term, price_term_note, payment_term, port_loading, port_destination,
  bank_account, bank_name, remark, additional_label, additional_amount,
  letterhead_snapshot, customer_info, revision_no, status, sent_at, accepted_at,
  confirmed_on, sent_to, sent_mail_id, contract_id, contract_code, converted_at,
  converted_by, updated_at
) on quotes to jxf_app;
