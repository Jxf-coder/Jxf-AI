-- 模块四：员工资产与汇报
--
-- 边界：
-- - 不新建经验管线：experience_jobs / knowledge_cards 仍是部门级知识，这里只存员工归属与指针；
-- - 资产首版不注入系统提示、不进检索，只读展示 + 人工转正；
-- - 汇报按员工 + 时间窗聚合 work_items，生成草稿后人工提交；
-- - 两张表都按部门 can_read / can_write 做 RLS，转正额外收紧到 L1 或 knowledge:confirm。

create table if not exists "employee_assets" (
  "id" uuid primary key default gen_random_uuid() not null,
  "tenant_id" uuid not null,
  "department_id" uuid not null,
  "employee_id" uuid not null,
  "kind" text not null,
  "title" text not null,
  "body" text not null default '',
  "evidence" jsonb not null default '[]'::jsonb,
  "status" text not null default 'draft',
  "source_type" text not null default 'manual',
  "source_id" uuid,
  "created_by" uuid,
  "created_at" timestamp with time zone not null default now(),
  "decided_by" uuid,
  "decided_at" timestamp with time zone,
  constraint "employee_assets_kind_valid"
    check ("kind" in ('profile', 'reflection', 'experience')),
  constraint "employee_assets_status_valid"
    check ("status" in ('draft', 'pending', 'active', 'archived')),
  constraint "employee_assets_source_type_valid"
    check ("source_type" in ('manual', 'work_item', 'pipeline_run', 'skill_run', 'knowledge_card')),
  constraint "employee_assets_title_len"
    check (char_length("title") between 1 and 120),
  constraint "employee_assets_body_len"
    check (char_length("body") <= 8000),
  constraint "employee_assets_evidence_shape"
    check (jsonb_typeof("evidence") = 'array')
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'employee_assets_department_id_fk'
  ) THEN
    ALTER TABLE "employee_assets"
      ADD CONSTRAINT "employee_assets_department_id_fk"
      FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE cascade;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'employee_assets_employee_id_fk'
  ) THEN
    ALTER TABLE "employee_assets"
      ADD CONSTRAINT "employee_assets_employee_id_fk"
      FOREIGN KEY ("employee_id") REFERENCES "public"."ai_employees"("id") ON DELETE cascade;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'employee_assets_created_by_fk'
  ) THEN
    ALTER TABLE "employee_assets"
      ADD CONSTRAINT "employee_assets_created_by_fk"
      FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'employee_assets_decided_by_fk'
  ) THEN
    ALTER TABLE "employee_assets"
      ADD CONSTRAINT "employee_assets_decided_by_fk"
      FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null;
  END IF;
END $$;
--> statement-breakpoint
create index if not exists "employee_assets_employee_status_idx"
  on "employee_assets" ("tenant_id", "employee_id", "status", "created_at" desc);
--> statement-breakpoint
create index if not exists "employee_assets_department_idx"
  on "employee_assets" ("tenant_id", "department_id", "created_at" desc);
--> statement-breakpoint
create index if not exists "employee_assets_source_idx"
  on "employee_assets" ("tenant_id", "source_type", "source_id")
  where "source_id" is not null;
--> statement-breakpoint
create table if not exists "employee_reports" (
  "id" uuid primary key default gen_random_uuid() not null,
  "tenant_id" uuid not null,
  "department_id" uuid not null,
  "employee_id" uuid not null,
  "period_start" date not null,
  "period_end" date not null,
  "summary" text not null default '',
  "stats" jsonb not null default '{}'::jsonb,
  "status" text not null default 'draft',
  "created_by" uuid,
  "created_at" timestamp with time zone not null default now(),
  "submitted_at" timestamp with time zone,
  constraint "employee_reports_status_valid"
    check ("status" in ('draft', 'submitted')),
  constraint "employee_reports_period_shape"
    check ("period_end" >= "period_start" and "period_end" - "period_start" <= 366),
  constraint "employee_reports_summary_len"
    check (char_length("summary") <= 8000),
  constraint "employee_reports_stats_shape"
    check (jsonb_typeof("stats") = 'object')
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'employee_reports_department_id_fk'
  ) THEN
    ALTER TABLE "employee_reports"
      ADD CONSTRAINT "employee_reports_department_id_fk"
      FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE cascade;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'employee_reports_employee_id_fk'
  ) THEN
    ALTER TABLE "employee_reports"
      ADD CONSTRAINT "employee_reports_employee_id_fk"
      FOREIGN KEY ("employee_id") REFERENCES "public"."ai_employees"("id") ON DELETE cascade;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'employee_reports_created_by_fk'
  ) THEN
    ALTER TABLE "employee_reports"
      ADD CONSTRAINT "employee_reports_created_by_fk"
      FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null;
  END IF;
END $$;
--> statement-breakpoint
create unique index if not exists "employee_reports_employee_period_unique"
  on "employee_reports" ("employee_id", "period_start");
--> statement-breakpoint
create index if not exists "employee_reports_department_idx"
  on "employee_reports" ("tenant_id", "department_id", "created_at" desc);
