-- ============================================================================
-- 086 quote_items 写权限按列收口：真正排除 profit_rate
--
-- 背景：quote_items 由迁移角色创建时，00-init.sh 的 ALTER DEFAULT PRIVILEGES 已给
--       jxf_app 表级 SELECT/INSERT/UPDATE/DELETE。067 只用
--       `revoke insert/update (profit_rate) on quote_items from jxf_app` 做列级收回，
--       但 PostgreSQL 的 ACL 是「表级 ∪ 列级」加法模型，没有列级 deny；表级
--       INSERT/UPDATE 仍在时，列级 REVOKE 为空操作，profit_rate 的实际写入一直为 true。
--
-- 做法：收回 quote_items 表级 INSERT/UPDATE，再按应用真实写入列重建列级授权，
--       明确不授予 profit_rate；写敏感列只允许走 SECURITY DEFINER 函数
--       app.save_quote_financials（函数内校验 trade:price_read）。
--
-- 范围与不变项：
--   · 只动 quote_items 的表级 INSERT/UPDATE 与列级写授权；
--   · SELECT 列白名单（067）保持不变（profit_rate 依旧不可直接读）；
--   · 表级 DELETE 保持不变；
--   · quote_items 的 RLS 策略（067）保持不变；
--   · SECURITY DEFINER 函数（067 的 save_quote_financials 等）以 owner 权限执行，不受影响。
--
-- 维护提示：以下是按当前代码路径核对出的直接写列清单
--   （src/app/(app)/crm/quotes/actions.ts 的明细新增/编辑/复制报价）；
--   新增「由应用直接写入」的 quote_items 列时，必须同步追加到本文件的列授权，
--   否则会在保存明细时报 42501。profit_rate 只由 app.save_quote_financials 写入，
--   故意不在下列清单中。本文件为幂等语句，可随 migrate 反复执行。
--
-- 部署提示：修改 db/policies 后需同时重建 migrate 镜像（docker compose build migrate），
--   否则全新环境按旧镜像回放时将缺少本文件；已运行库直接应用本文件即可。
-- ============================================================================

-- 先收回表级写权限，列级 REVOKE 才有意义
revoke insert, update on quote_items from jxf_app;

-- 直接 INSERT 使用到的列（明细新增、复制报价）
grant insert (
  tenant_id, quote_id, product_id, line_no, product_code, customer_sku,
  hs_code, name_cn, name_en, spec_cn, model, material, brand, lead_time,
  moq, carton_spec, unit, unit_price, currency, qty, amount,
  pack_qty, pack_unit, carton_qty, carton_unit, gross_weight, net_weight,
  length, width, height, volume, image_key, remark
) on quote_items to jxf_app;

-- 直接 UPDATE 使用到的列（保存明细编辑）
-- 注意：profit_rate 不在此列，只能经 app.save_quote_financials 写入
grant update (
  line_no, product_id, product_code, customer_sku, hs_code, name_cn, name_en, spec_cn,
  model, material, brand, lead_time, moq, carton_spec, unit, unit_price, currency, qty, amount,
  pack_qty, pack_unit, carton_qty, carton_unit, gross_weight, net_weight,
  length, width, height, volume, image_key, remark
) on quote_items to jxf_app;
