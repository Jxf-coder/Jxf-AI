-- 出口合同页完善：预计比率、双方签章、显示信息/条款/其它扩展区与审批状态扩展

alter table contracts
  add column if not exists expected_ratio numeric(8,4),
  add column if not exists exporter_signature varchar(120),
  add column if not exists importer_signature varchar(120),
  add column if not exists display_info jsonb not null default '{}'::jsonb,
  add column if not exists terms jsonb not null default '{}'::jsonb,
  add column if not exists other_info jsonb not null default '{}'::jsonb,
  add column if not exists approval_required boolean not null default true;

alter table contracts drop constraint if exists contracts_status_check;
alter table contracts
  add constraint contracts_status_check
  check (status in (
    'draft', 'revising', 'pending_approval', 'approved', 'rejected',
    'shipping', 'completed', 'cancelled', 'archived'
  ));

create index if not exists contracts_approval_idx on contracts (tenant_id, status, submitted_at desc);
