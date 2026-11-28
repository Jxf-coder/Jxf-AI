-- 客户合并申请：L2 / L3 不能直接执行合并，先提交申请，由上级审批后生效。
--
-- 申请只登记「谁、把哪个档案并入哪个档案、原因、字段级选择」，不修改任何真实档案；
-- 审批通过时由 app.crm_merge_decide 调用 app.crm_merge_accounts 在同一个事务内执行。
-- 同一份被合并档案同时只允许一条待审批申请（唯一索引保证），避免重复堆叠。
-- 可见性：申请人本人、L1、以及该申请部门的 L2；审批中心再按「只能审批 L3 申请」过滤。

create table if not exists crm_merge_requests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  department_id uuid not null references departments(id) on delete restrict,
  source_account_id uuid not null references crm_accounts(id) on delete cascade,
  target_account_id uuid not null references crm_accounts(id) on delete cascade,
  source_code text not null,
  source_name text not null,
  target_code text not null,
  target_name text not null,
  reason text not null,
  field_choices jsonb not null default '{}'::jsonb,
  requester_user_id uuid not null references users(id) on delete cascade,
  requester_level text not null check (requester_level in ('L2', 'L3')),
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  decided_by uuid references users(id) on delete set null,
  decided_at timestamptz,
  decision_note text,
  merge_id uuid references crm_merges(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint crm_merge_requests_distinct check (source_account_id <> target_account_id)
);
--> statement-breakpoint

-- source = 被合并档案（合并后归档的那一侧）
create index if not exists crm_merge_requests_source_idx
  on crm_merge_requests (tenant_id, source_account_id, status, created_at desc);
--> statement-breakpoint

create index if not exists crm_merge_requests_target_idx
  on crm_merge_requests (tenant_id, target_account_id, status, created_at desc);
--> statement-breakpoint

-- 同一份被合并档案同时只能有一条待审批申请
create unique index if not exists crm_merge_requests_pending_unique
  on crm_merge_requests (tenant_id, source_account_id)
  where status = 'pending';
