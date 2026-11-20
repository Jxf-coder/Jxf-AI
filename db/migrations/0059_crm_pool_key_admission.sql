-- ============================================================================
-- W1-31 · 重点池准入
--
-- 重点池不再是空枚举：
--   crm_accounts.key_pending_at  记录进入候选的时间，超时判定用它而不是 updated_at
--   crm_assignments.action       增加 key_promote（规则打分自动进候选的流水）
-- ============================================================================

alter table crm_accounts
  add column if not exists key_pending_at timestamptz;
--> statement-breakpoint

alter table crm_assignments
  drop constraint if exists crm_assignments_action_check;
--> statement-breakpoint

alter table crm_assignments
  add constraint crm_assignments_action_check check (
    action in (
      'assign', 'claim', 'release', 'recall',
      'key_promote', 'key_confirm', 'key_downgrade', 'key_expired'
    )
  );
--> statement-breakpoint

create index if not exists crm_accounts_key_pending_idx
  on crm_accounts (tenant_id, key_pending_at)
  where pool_status = 'key_pending';
