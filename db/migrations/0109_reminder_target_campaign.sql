-- W5-1：为群发退信率规则（campaign.bounce_rate）预留 reminders.target_type。
--
-- 只扩展枚举，不动列、索引、RLS 与授权；已有行全部落在原有枚举内。
alter table reminders drop constraint if exists reminders_target_type_check;

alter table reminders add constraint reminders_target_type_check
  check (target_type in (
    'customer', 'mail', 'quote', 'contract', 'sample',
    'receivable', 'interaction', 'campaign'
  ));
