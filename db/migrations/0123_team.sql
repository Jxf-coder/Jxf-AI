-- 0123 团队模块：AI 员工组织关系与工作交接链
--
-- 决策：
--   1. 第一版只允许同部门交接，跨部门后续再评估；
--   2. 交接审批复用 L1 / L2 / 原派发人，不新增权限键；
--   3. 团队树只读，严格复用 ai_employees 现有可见性（ai_employee_grants）。
--
-- 只加列与索引，不改既有 RLS、唯一键与部门写边界。

alter table "ai_employees"
  add column if not exists "department_id" uuid,
  add column if not exists "manager_employee_id" uuid,
  add column if not exists "duty_window" jsonb not null default '{}'::jsonb,
  add column if not exists "review_policy" jsonb not null default '{}'::jsonb;
--> statement-breakpoint

alter table "work_items"
  add column if not exists "parent_work_item_id" uuid,
  add column if not exists "origin" text not null default 'manual',
  add column if not exists "handoff_status" text not null default 'none',
  add column if not exists "handoff_note" text,
  add column if not exists "handoff_target_employee_id" uuid;
--> statement-breakpoint

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'ai_employees_department_fk'
  ) then
    alter table "ai_employees"
      add constraint "ai_employees_department_fk"
      foreign key ("department_id") references "public"."departments"("id") on delete set null;
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'ai_employees_manager_fk'
  ) then
    alter table "ai_employees"
      add constraint "ai_employees_manager_fk"
      foreign key ("manager_employee_id") references "public"."ai_employees"("id") on delete set null;
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'ai_employees_manager_not_self'
  ) then
    alter table "ai_employees"
      add constraint "ai_employees_manager_not_self"
      check ("manager_employee_id" is null or "manager_employee_id" <> "id");
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'ai_employees_duty_window_object'
  ) then
    alter table "ai_employees"
      add constraint "ai_employees_duty_window_object"
      check (jsonb_typeof("duty_window") = 'object');
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'ai_employees_review_policy_object'
  ) then
    alter table "ai_employees"
      add constraint "ai_employees_review_policy_object"
      check (jsonb_typeof("review_policy") = 'object');
  end if;
end $$;
--> statement-breakpoint

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'work_items_parent_fk'
  ) then
    alter table "work_items"
      add constraint "work_items_parent_fk"
      foreign key ("parent_work_item_id") references "public"."work_items"("id") on delete set null;
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'work_items_handoff_target_fk'
  ) then
    alter table "work_items"
      add constraint "work_items_handoff_target_fk"
      foreign key ("handoff_target_employee_id") references "public"."ai_employees"("id") on delete set null;
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'work_items_origin'
  ) then
    alter table "work_items"
      add constraint "work_items_origin"
      check ("origin" in ('manual', 'pipeline', 'automation', 'delegation', 'handoff'));
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'work_items_handoff_status'
  ) then
    alter table "work_items"
      add constraint "work_items_handoff_status"
      check ("handoff_status" in ('none', 'pending', 'approved', 'rejected'));
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'work_items_handoff_note_len'
  ) then
    alter table "work_items"
      add constraint "work_items_handoff_note_len"
      check ("handoff_note" is null or char_length("handoff_note") <= 500);
  end if;
end $$;
--> statement-breakpoint

create index if not exists "ai_employees_department_idx" on "ai_employees" ("tenant_id", "department_id");
--> statement-breakpoint
create index if not exists "ai_employees_manager_idx" on "ai_employees" ("tenant_id", "manager_employee_id");
--> statement-breakpoint
create index if not exists "work_items_parent_idx" on "work_items" ("parent_work_item_id");
--> statement-breakpoint
create index if not exists "work_items_origin_created_idx" on "work_items" ("origin", "created_at" desc);
