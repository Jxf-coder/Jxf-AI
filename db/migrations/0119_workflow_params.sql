-- 模块三切片 1：流程参数、发布态、卡点与定时任务的数据层
--
-- 边界：
-- - 只加列 / 加表 / 加索引，不改现有 steps 与产线推进语义；
-- - 存量产线迁移后视为已发布，避免升级后定时与手动入口被发布态门槛挡住；
-- - params 复用技能契约的 JSON Schema 子集，应用层负责归一与校验。

alter table "pipelines" add column if not exists "params" jsonb not null default '{"type":"object","properties":{},"required":[]}'::jsonb;
--> statement-breakpoint
alter table "pipelines" add column if not exists "published_at" timestamp with time zone;
--> statement-breakpoint
alter table "pipelines" add column if not exists "archived_at" timestamp with time zone;
--> statement-breakpoint
alter table "pipelines" add column if not exists "definition_version" integer not null default 1;
--> statement-breakpoint
alter table "pipelines" add column if not exists "config" jsonb not null default '{}'::jsonb;
--> statement-breakpoint
-- 存量定义保持可运行：升级前创建的产线一律补成已发布
update "pipelines"
   set "published_at" = coalesce("created_at", now())
 where "published_at" is null;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'pipelines_params_shape'
  ) THEN
    ALTER TABLE "pipelines"
      ADD CONSTRAINT "pipelines_params_shape"
      CHECK (jsonb_typeof("params") = 'object');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'pipelines_config_shape'
  ) THEN
    ALTER TABLE "pipelines"
      ADD CONSTRAINT "pipelines_config_shape"
      CHECK (jsonb_typeof("config") = 'object');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'pipelines_definition_version_min'
  ) THEN
    ALTER TABLE "pipelines"
      ADD CONSTRAINT "pipelines_definition_version_min"
      CHECK ("definition_version" >= 1);
  END IF;
END $$;
--> statement-breakpoint
alter table "pipeline_runs" add column if not exists "params" jsonb not null default '{}'::jsonb;
--> statement-breakpoint
alter table "pipeline_runs" add column if not exists "next_retry_at" timestamp with time zone;
--> statement-breakpoint
alter table "pipeline_runs" add column if not exists "step_attempts" jsonb not null default '{}'::jsonb;
--> statement-breakpoint
alter table "pipeline_runs" add column if not exists "is_preview" boolean not null default false;
--> statement-breakpoint
alter table "pipeline_runs" add column if not exists "blocked_step_index" integer;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'pipeline_runs_step_attempts_shape'
  ) THEN
    ALTER TABLE "pipeline_runs"
      ADD CONSTRAINT "pipeline_runs_step_attempts_shape"
      CHECK (jsonb_typeof("step_attempts") = 'object');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'pipeline_runs_blocked_step_index_nonnegative'
  ) THEN
    ALTER TABLE "pipeline_runs"
      ADD CONSTRAINT "pipeline_runs_blocked_step_index_nonnegative"
      CHECK ("blocked_step_index" is null or "blocked_step_index" >= 0);
  END IF;
END $$;
--> statement-breakpoint
create table if not exists "pipeline_run_gates" (
  "id" uuid primary key default gen_random_uuid() not null,
  "tenant_id" uuid not null,
  "department_id" uuid not null,
  "pipeline_run_id" uuid not null,
  "step_index" integer not null,
  "step_title" text not null,
  "status" text not null default 'pending',
  "note" text,
  "requested_at" timestamp with time zone not null default now(),
  "decided_at" timestamp with time zone,
  "decided_by" uuid,
  constraint "pipeline_run_gates_status_valid"
    check ("status" in ('pending', 'approved', 'rejected', 'expired')),
  constraint "pipeline_run_gates_step_index_nonnegative"
    check ("step_index" >= 0),
  constraint "pipeline_run_gates_step_title_len"
    check (char_length("step_title") between 1 and 80),
  constraint "pipeline_run_gates_note_len"
    check ("note" is null or char_length("note") <= 500)
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'pipeline_run_gates_pipeline_run_id_fk'
  ) THEN
    ALTER TABLE "pipeline_run_gates"
      ADD CONSTRAINT "pipeline_run_gates_pipeline_run_id_fk"
      FOREIGN KEY ("pipeline_run_id") REFERENCES "public"."pipeline_runs"("id") ON DELETE cascade;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'pipeline_run_gates_department_id_fk'
  ) THEN
    ALTER TABLE "pipeline_run_gates"
      ADD CONSTRAINT "pipeline_run_gates_department_id_fk"
      FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE cascade;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'pipeline_run_gates_decided_by_fk'
  ) THEN
    ALTER TABLE "pipeline_run_gates"
      ADD CONSTRAINT "pipeline_run_gates_decided_by_fk"
      FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null;
  END IF;
END $$;
--> statement-breakpoint
create unique index if not exists "pipeline_run_gates_pending_unique"
  on "pipeline_run_gates" ("pipeline_run_id", "step_index")
  where "status" = 'pending';
--> statement-breakpoint
create index if not exists "pipeline_run_gates_department_idx"
  on "pipeline_run_gates" ("tenant_id", "department_id", "requested_at" desc);
--> statement-breakpoint
create table if not exists "automation_tasks" (
  "id" uuid primary key default gen_random_uuid() not null,
  "tenant_id" uuid not null,
  "department_id" uuid not null,
  "name" text not null,
  "employee_id" uuid not null,
  "prompt" text not null default '',
  "schedule_interval_minutes" integer not null,
  "enabled" boolean not null default true,
  "last_run_at" timestamp with time zone,
  "created_by" uuid,
  "created_at" timestamp with time zone not null default now(),
  "updated_at" timestamp with time zone not null default now(),
  constraint "automation_tasks_name_len"
    check (char_length("name") between 1 and 60),
  constraint "automation_tasks_prompt_len"
    check (char_length("prompt") <= 8000),
  constraint "automation_tasks_interval_range"
    check ("schedule_interval_minutes" between 5 and 10080)
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'automation_tasks_department_id_fk'
  ) THEN
    ALTER TABLE "automation_tasks"
      ADD CONSTRAINT "automation_tasks_department_id_fk"
      FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE cascade;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'automation_tasks_employee_id_fk'
  ) THEN
    ALTER TABLE "automation_tasks"
      ADD CONSTRAINT "automation_tasks_employee_id_fk"
      FOREIGN KEY ("employee_id") REFERENCES "public"."ai_employees"("id") ON DELETE cascade;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'automation_tasks_created_by_fk'
  ) THEN
    ALTER TABLE "automation_tasks"
      ADD CONSTRAINT "automation_tasks_created_by_fk"
      FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null;
  END IF;
END $$;
--> statement-breakpoint
create index if not exists "automation_tasks_due_idx"
  on "automation_tasks" ("tenant_id", "last_run_at")
  where "enabled";
--> statement-breakpoint
create index if not exists "automation_tasks_department_idx"
  on "automation_tasks" ("tenant_id", "department_id", "created_at" desc);
