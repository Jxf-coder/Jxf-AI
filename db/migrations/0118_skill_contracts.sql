-- 0118 技能契约与版本
--
-- 目标：
--   1. skill_versions 保存发布历史：skills.version 只表示最近已发布版本，
--      草稿固定占 version + 1（由应用状态机维护，DB 用部分唯一索引兜底）；
--   2. skill_packages 记录导入来源与校验值，不参与运行；
--   3. skill_runs 增列 attempts / timeout_ms / duration_ms / error_code；
--   4. 为现有技能回填一条 published 快照；回填只读 skills，不创建 draft，
--      不回写 skills 行（空 config 由应用 normalizeContract 补默认契约）。
--
-- 只加表与列，不改 skills_key_unique 与既有 RLS 语义。

create table if not exists "skill_versions" (
  "id" uuid primary key default gen_random_uuid() not null,
  "tenant_id" uuid,
  "skill_id" uuid not null,
  "version" integer not null,
  "status" text not null default 'draft',
  "snapshot" jsonb not null default '{}'::jsonb,
  "note" text,
  "created_by" uuid,
  "created_at" timestamptz not null default now(),
  constraint "skill_versions_skill_fk"
    foreign key ("skill_id") references "public"."skills"("id") on delete cascade,
  constraint "skill_versions_version_positive" check ("version" >= 1),
  constraint "skill_versions_status" check ("status" in ('draft', 'published', 'archived')),
  constraint "skill_versions_snapshot_object" check (jsonb_typeof("snapshot") = 'object')
);
--> statement-breakpoint

create unique index if not exists "skill_versions_skill_version_unique"
  on "skill_versions" ("skill_id", "version");
--> statement-breakpoint

-- 状态机兜底：每个技能同一时间最多一条草稿、最多一条已发布
create unique index if not exists "skill_versions_one_draft"
  on "skill_versions" ("skill_id") where "status" = 'draft';
--> statement-breakpoint
create unique index if not exists "skill_versions_one_published"
  on "skill_versions" ("skill_id") where "status" = 'published';
--> statement-breakpoint

create index if not exists "skill_versions_tenant_idx"
  on "skill_versions" ("tenant_id", "created_at" desc);
--> statement-breakpoint

create table if not exists "skill_packages" (
  "id" uuid primary key default gen_random_uuid() not null,
  "tenant_id" uuid not null,
  "skill_id" uuid,
  "package_key" text not null,
  "package_version" integer,
  "checksum" text not null,
  "manifest" jsonb not null default '{}'::jsonb,
  "imported_by" uuid,
  "imported_at" timestamptz not null default now(),
  constraint "skill_packages_skill_fk"
    foreign key ("skill_id") references "public"."skills"("id") on delete set null,
  constraint "skill_packages_imported_by_fk"
    foreign key ("imported_by") references "public"."users"("id") on delete set null,
  constraint "skill_packages_package_version_positive"
    check ("package_version" is null or "package_version" >= 1),
  constraint "skill_packages_key_len" check (char_length("package_key") between 1 and 64),
  constraint "skill_packages_checksum_shape" check ("checksum" ~ '^sha256:[0-9a-f]{64}$'),
  constraint "skill_packages_manifest_object" check (jsonb_typeof("manifest") = 'object'),
  constraint "skill_packages_manifest_size" check (char_length("manifest"::text) <= 32768)
);
--> statement-breakpoint

create index if not exists "skill_packages_tenant_idx"
  on "skill_packages" ("tenant_id", "imported_at" desc);
--> statement-breakpoint
create index if not exists "skill_packages_checksum_idx"
  on "skill_packages" ("tenant_id", "checksum");
--> statement-breakpoint

alter table "skill_runs" add column if not exists "attempts" integer not null default 1;
--> statement-breakpoint
alter table "skill_runs" add column if not exists "timeout_ms" integer;
--> statement-breakpoint
alter table "skill_runs" add column if not exists "duration_ms" integer;
--> statement-breakpoint
alter table "skill_runs" add column if not exists "error_code" text;
--> statement-breakpoint

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'skill_runs_attempts_positive') then
    alter table "skill_runs" add constraint "skill_runs_attempts_positive" check ("attempts" >= 1);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'skill_runs_timeout_positive') then
    alter table "skill_runs" add constraint "skill_runs_timeout_positive"
      check ("timeout_ms" is null or "timeout_ms" > 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'skill_runs_duration_non_negative') then
    alter table "skill_runs" add constraint "skill_runs_duration_non_negative"
      check ("duration_ms" is null or "duration_ms" >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'skill_runs_error_code') then
    alter table "skill_runs" add constraint "skill_runs_error_code"
      check ("error_code" is null or "error_code" in (
        'input_invalid', 'output_invalid', 'timeout', 'model_error', 'tool_denied'
      ));
  end if;
end $$;
--> statement-breakpoint

-- 首批回填：每个现有技能一条 published 快照
insert into "skill_versions" (
  "tenant_id", "skill_id", "version", "status", "snapshot", "note", "created_by", "created_at"
)
select
  s."tenant_id",
  s."id",
  s."version",
  'published',
  jsonb_build_object(
    'name', s."name",
    'icon', s."icon",
    'category', s."category",
    'summary', s."summary",
    'hint', s."hint",
    'prompt_body', s."prompt_body",
    'config', s."config"
  ),
  '0118 回填',
  s."created_by",
  s."updated_at"
from "skills" s
on conflict ("skill_id", "version") do nothing;
