-- 邮件分发：按发件邮箱配置分发规则，记录每封来信分派给了谁。
--
-- 规则模式：
--   auto    自动分发：命中客户时交给该客户的负责人，否则交给邮箱负责人
--   manual  手动分发：收信不指派，由邮件分发页人工分发
--   assign  按指定人员分发：该邮箱的所有来信都分给同一人
--   keyword 指定关键字分发：主题或正文命中关键字时按规则分给对应人员
create table if not exists mail_distribution_rules (
  account_id uuid primary key references mail_accounts(id) on delete cascade,
  tenant_id uuid not null,
  department_id uuid not null references departments(id),
  mode text not null default 'manual'
    check (mode in ('auto', 'manual', 'assign', 'keyword')),
  -- 仅 assign 模式使用；删除成员时置空，分发时按未配置处理
  assignee_user_id uuid references users(id) on delete set null,
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now()
);
--> statement-breakpoint

create table if not exists mail_distribution_keywords (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  account_id uuid not null references mail_accounts(id) on delete cascade,
  -- 主题或正文包含该字段即命中（不区分大小写）
  pattern text not null check (length(btrim(pattern)) between 1 and 120),
  assignee_user_id uuid not null references users(id) on delete cascade,
  enabled boolean not null default true,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
--> statement-breakpoint

create index if not exists mail_distribution_keywords_account_idx
  on mail_distribution_keywords (tenant_id, account_id, created_at);
--> statement-breakpoint

-- 分发结果直接挂在邮件上，便于列表展示与后续按人筛选
alter table mail_messages
  add column if not exists distributed_to uuid references users(id) on delete set null;
--> statement-breakpoint

alter table mail_messages
  add column if not exists distributed_at timestamptz;
--> statement-breakpoint

alter table mail_messages
  add column if not exists distributed_by uuid references users(id) on delete set null;
--> statement-breakpoint

create index if not exists mail_messages_distributed_idx
  on mail_messages (tenant_id, distributed_to, distributed_at desc)
  where distributed_to is not null;
