-- 模块四补充：按员工开启「成功轨迹自动沉淀」。
--
-- 边界：
-- - 只加一列，默认 false，整体租户级 auto_capture_success 的默认值不变；
-- - 员工开关只影响「该员工参与的产线成功运行」是否入队经验，不改变失败/驳回的采集；
-- - 门禁仍是租户经验策略：租户开关为开时全员沉淀，为关时再看员工开关。

alter table "ai_employees"
  add column if not exists "auto_capture_success" boolean not null default false;
