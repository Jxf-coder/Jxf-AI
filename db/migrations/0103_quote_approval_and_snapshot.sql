-- ============================================================================
-- 报价单：企业抬头快照、本单据客户信息、分级审批流转
--
-- - letterhead_snapshot：保存时固化的抬头快照，历史单据不随全局抬头修改/删除漂移；
-- - customer_info：本单据客户信息（公司/地址/国家/联系人/邮箱/电话），只作用于单据；
-- - approval_status：draft / pending / approved / rejected，流转只经 083 的
--   SECURITY DEFINER 函数（提交 / 撤回 / 通过 / 驳回 / 改价重置）。
-- ============================================================================

alter table quotes add column if not exists letterhead_snapshot jsonb;
--> statement-breakpoint
alter table quotes add column if not exists customer_info jsonb;
--> statement-breakpoint

alter table quotes add column if not exists approval_status text not null default 'draft';
--> statement-breakpoint
alter table quotes drop constraint if exists quotes_approval_status_check;
--> statement-breakpoint
alter table quotes add constraint quotes_approval_status_check
  check (approval_status in ('draft', 'pending', 'approved', 'rejected'));
--> statement-breakpoint

alter table quotes add column if not exists submitted_at timestamptz;
--> statement-breakpoint
alter table quotes add column if not exists submitted_by uuid references users(id) on delete set null;
--> statement-breakpoint
alter table quotes add column if not exists submitted_level text;
--> statement-breakpoint
alter table quotes add column if not exists approved_by uuid references users(id) on delete set null;
--> statement-breakpoint
alter table quotes add column if not exists approved_at timestamptz;
--> statement-breakpoint
alter table quotes add column if not exists rejected_by uuid references users(id) on delete set null;
--> statement-breakpoint
alter table quotes add column if not exists rejected_at timestamptz;
--> statement-breakpoint
alter table quotes add column if not exists reject_reason text;
--> statement-breakpoint

create index if not exists quotes_approval_idx
  on quotes (tenant_id, approval_status, updated_at desc);
--> statement-breakpoint

-- 历史已发出 / 已确认 / 已转合同的报价视为已通过，避免被发送门禁误伤
update quotes
   set approval_status = 'approved'
 where approval_status = 'draft'
   and status in ('sent', 'accepted', 'converted');
--> statement-breakpoint

-- 审批流转轨迹（只读；写入只经 SECURITY DEFINER 函数）
create table if not exists quote_approval_logs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  quote_id uuid not null references quotes(id) on delete cascade,
  action text not null check (action in ('submit', 'withdraw', 'approve', 'reject', 'reset')),
  from_status text,
  to_status text,
  actor_user_id uuid references users(id) on delete set null,
  actor_level text,
  note text,
  created_at timestamptz not null default now()
);
--> statement-breakpoint

create index if not exists quote_approval_logs_quote_idx
  on quote_approval_logs (tenant_id, quote_id, created_at desc);
