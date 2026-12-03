-- 0122 出站工具授权
--
-- 目标：
--   1. AI 员工调用带 destructiveHint 的外部工具前，必须有 L1 的人工授权；
--   2. 授权按「员工 + 连接器 + 工具」维度授予，不保存调用参数，避免密钥/正文落库；
--   3. 同一员工同一工具同时最多一条待审批与一条已授权记录。
--
-- 只加表，不改既有 MCP 表与执行账本。

create table if not exists "mcp_outbound_approvals" (
  "id" uuid primary key default gen_random_uuid() not null,
  "tenant_id" uuid not null,
  "department_id" uuid not null,
  "employee_id" uuid not null,
  "server_id" uuid not null,
  "tool_name" text not null,
  "status" text not null default 'pending',
  "requested_by" uuid,
  "decided_by" uuid,
  "decided_at" timestamptz,
  "note" text,
  "created_at" timestamptz not null default now(),
  constraint "mcp_outbound_approvals_department_fk"
    foreign key ("department_id") references "public"."departments"("id") on delete cascade,
  constraint "mcp_outbound_approvals_employee_fk"
    foreign key ("employee_id") references "public"."ai_employees"("id") on delete cascade,
  constraint "mcp_outbound_approvals_server_fk"
    foreign key ("server_id") references "public"."mcp_servers"("id") on delete cascade,
  constraint "mcp_outbound_approvals_requested_fk"
    foreign key ("requested_by") references "public"."users"("id") on delete set null,
  constraint "mcp_outbound_approvals_decided_fk"
    foreign key ("decided_by") references "public"."users"("id") on delete set null,
  constraint "mcp_outbound_approvals_status"
    check ("status" in ('pending', 'approved', 'rejected'))
);
--> statement-breakpoint

-- 同一员工同一工具最多一条待审批、一条已授权；驳回后允许再次发起
create unique index if not exists "mcp_outbound_approvals_pending_unique"
  on "mcp_outbound_approvals" ("tenant_id", "employee_id", "server_id", "tool_name")
  where "status" = 'pending';
--> statement-breakpoint
create unique index if not exists "mcp_outbound_approvals_approved_unique"
  on "mcp_outbound_approvals" ("tenant_id", "employee_id", "server_id", "tool_name")
  where "status" = 'approved';
--> statement-breakpoint
create index if not exists "mcp_outbound_approvals_tenant_idx"
  on "mcp_outbound_approvals" ("tenant_id", "status", "created_at" desc);
