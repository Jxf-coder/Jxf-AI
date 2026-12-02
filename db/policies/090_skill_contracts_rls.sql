-- 0118 技能版本与导入审计的 RLS
--
-- 原则：
--   - skill_versions：读沿用技能可见性（内置版本 tenant_id 为 null，全租户可见）；
--     写仅租户内本人或 L1；发布/归档走 update；
--   - skill_packages：租户内可读，仅导入人本人或 L1 可写；审计行不更新、不删除；
--   - 两表都不授予 app_worker 写权限（worker 只消费受理快照）。

alter table "skill_versions" enable row level security;
alter table "skill_packages" enable row level security;

drop policy if exists skill_versions_read on "skill_versions";
create policy skill_versions_read on "skill_versions"
  for select using (
    tenant_id is null or tenant_id = app.current_tenant_id()
  );

drop policy if exists skill_versions_insert on "skill_versions";
create policy skill_versions_insert on "skill_versions"
  for insert with check (
    tenant_id = app.current_tenant_id()
    and (
      created_by = app.current_user_id()
      or app.current_access_level() = 'L1'
    )
  );

drop policy if exists skill_versions_update on "skill_versions";
create policy skill_versions_update on "skill_versions"
  for update using (
    tenant_id = app.current_tenant_id()
    and (
      created_by = app.current_user_id()
      or app.current_access_level() = 'L1'
    )
  ) with check (
    tenant_id = app.current_tenant_id()
  );

drop policy if exists skill_packages_read on "skill_packages";
create policy skill_packages_read on "skill_packages"
  for select using (
    tenant_id = app.current_tenant_id()
  );

drop policy if exists skill_packages_insert on "skill_packages";
create policy skill_packages_insert on "skill_packages"
  for insert with check (
    tenant_id = app.current_tenant_id()
    and (
      imported_by = app.current_user_id()
      or app.current_access_level() = 'L1'
    )
  );

grant select, insert, update on "skill_versions" to jxf_app;
grant select, insert on "skill_packages" to jxf_app;
