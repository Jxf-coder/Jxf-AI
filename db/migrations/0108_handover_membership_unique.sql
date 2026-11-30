-- ============================================================================
-- 0108 交接期间（pending_removal）占用同一（用户, 部门）唯一性
--
-- 原 memberships_active_unique 只约束 status='active'：成员进入交接期后，
-- 同一用户可以在同一部门再建一条 active 任用，导致交接单与新任用并存，
-- 且账号状态（pending_handover）不会随新任用恢复。
-- 谓词放宽到「未 removed」后，交接中的任用同样占用唯一性。
-- 驳回 / 撤回会把 pending_removal 还原为 active，不会与新行冲突。
--
-- 幂等：drop index if exists + create unique index。
-- ============================================================================

drop index if exists memberships_active_unique;
--> statement-breakpoint

create unique index memberships_active_unique
  on memberships (user_id, department_id)
  where status <> 'removed';
--> statement-breakpoint
