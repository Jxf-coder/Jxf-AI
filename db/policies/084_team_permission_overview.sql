-- 084 部门权限总览（P1-5 / D1：L2 只读视图）
--
-- 背景：user_permission_grants 的 RLS 只允许 L1 或本人读取，L2 无法直接查下属成员的
-- 个人授权。D1 已定 L2 可查看「本部门及子部门」成员授权的只读视图，字段含
-- 权限键 / 作用域 / 允许拒绝 / 来源 / 过期 / 授予人；数据范围例外与资源共享只给计数。
--
-- 本函数以 SECURITY DEFINER 运行，边界在函数内自校验：
--   1) 调用者必须是 L1 / L2（其他等级返回 0 行）；
--   2) 只返回 app.can_read(department_id) 为真的成员（即本部门及子部门）；
--   3) 例外与共享只返回计数，不返回被授权人 / 资源明细。
--
-- 幂等：create or replace + revoke/grant。

create or replace function app.team_permission_overview()
returns table (
  user_id uuid,
  member_name text,
  member_phone text,
  access_level text,
  department_id uuid,
  department_name text,
  template_id text,
  template_name text,
  template_node_count integer,
  personal_grants jsonb,
  exception_count integer,
  share_count integer
)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  with me as (
    select coalesce(m.access_level::text, '') as level
      from memberships m
     where m.tenant_id = app.current_tenant_id()
       and m.user_id = app.current_user_id()
       and m.status = 'active'
     order by case m.access_level when 'L1' then 1 when 'L2' then 2 else 3 end
     limit 1
  ),
  visible as (
    select m.user_id, m.department_id, m.access_level::text as access_level, m.role_template_key
      from memberships m
     where m.tenant_id = app.current_tenant_id()
       and m.status = 'active'
       and (select level from me) in ('L1', 'L2')
       and app.can_read(m.department_id)
  )
  select v.user_id,
         coalesce(u.name, u.phone, '未命名成员') as member_name,
         u.phone as member_phone,
         v.access_level,
         v.department_id,
         d.name as department_name,
         coalesce(v.role_template_key, lower(v.access_level)) as template_id,
         t.name as template_name,
         (
           select count(*)::int
             from role_template_grants g
            where g.template_id = coalesce(v.role_template_key, lower(v.access_level))
              and g.effect = 'allow'
         ) as template_node_count,
         coalesce(
           (
             select jsonb_agg(
                      jsonb_build_object(
                        'key', g.permission_key,
                        'scope', g.scope_type,
                        'effect', g.effect,
                        'expiresAt', g.expires_at,
                        'grantedByName', gu.name
                      )
                      order by g.permission_key
                    )
               from user_permission_grants g
               left join users gu on gu.id = g.granted_by
              where g.tenant_id = app.current_tenant_id()
                and g.user_id = v.user_id
                and (g.expires_at is null or g.expires_at > now())
           ),
           '[]'::jsonb
         ) as personal_grants,
         (
           select count(*)::int
             from data_scope_grants s
            where s.tenant_id = app.current_tenant_id()
              and s.grantee_user_id = v.user_id
              and (s.valid_until is null or s.valid_until > now())
         ) as exception_count,
         (
           select count(*)::int
             from resource_shares r
            where r.tenant_id = app.current_tenant_id()
              and r.grantee_user_id = v.user_id
              and (r.valid_until is null or r.valid_until > now())
         ) as share_count
    from visible v
    join users u on u.id = v.user_id
    join departments d on d.id = v.department_id
    left join role_templates t
      on t.id = coalesce(v.role_template_key, lower(v.access_level))
   order by d.name, v.access_level, u.name nulls last, u.phone
   limit 500;
$fn$;

revoke all on function app.team_permission_overview() from public;
grant execute on function app.team_permission_overview() to jxf_app;
