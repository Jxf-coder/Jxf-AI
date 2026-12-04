-- 0125 等级权限上限表
--
-- 用途：让数据库侧的 app.has_permission_key 也能按「等级上限」判定，
-- 与 src/lib/permissions/catalog.ts 的 LEVEL_CEILING 保持一致。
-- 数据由 db/policies/096_permission_level_ceilings.sql 在每次迁移重放时写入，
-- 该文件由 npm run generate:permission-ceilings 自动生成，禁止手工编辑。
-- 一致性校验：npm run verify:permission-ceilings

create table if not exists permission_level_ceilings (
  level access_level not null,
  permission_key text not null,
  primary key (level, permission_key)
);

-- 显式归属 jxf_owner：SECURITY DEFINER 函数（066）以该角色读取本表；
-- 迁移正常由 jxf_owner 执行，此处保证即使以其他 owner 执行也不会出现 42501。
alter table permission_level_ceilings owner to jxf_owner;

comment on table permission_level_ceilings is
  '等级权限上限镜像：由 catalog.ts 自动生成并随策略重放写入，仅供 app.has_permission_key 读取';

alter table permission_level_ceilings enable row level security;

-- 仅函数（SECURITY DEFINER，owner）读取，业务角色不需要直接访问
revoke all on permission_level_ceilings from jxf_app;
