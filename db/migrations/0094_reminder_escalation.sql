-- 提醒升级链：未处理的提醒按「负责人 → 直属主管 → 上级主管 → L1」升级。
--
-- escalation_level     0 未升级；1 直属主管；2 上级主管；3 L1
-- escalation_stopped    L1 终止单条提醒的后续升级
-- 升级节奏固定 48 小时，由 ops-runner 的提醒扫描推进；事件流补 escalated / escalation_stopped。
alter table reminders
  add column if not exists escalation_level integer not null default 0
    check (escalation_level >= 0 and escalation_level <= 3);
--> statement-breakpoint

alter table reminders
  add column if not exists escalation_stopped boolean not null default false;
--> statement-breakpoint

create index if not exists reminders_escalation_idx
  on reminders (tenant_id, status, escalation_level, created_at)
  where status = 'open';
--> statement-breakpoint

alter table reminder_events drop constraint if exists reminder_events_event_check;
--> statement-breakpoint

alter table reminder_events
  add constraint reminder_events_event_check
  check (event in ('created', 'sent', 'acked', 'snoozed', 'escalated', 'escalation_stopped', 'done'));
