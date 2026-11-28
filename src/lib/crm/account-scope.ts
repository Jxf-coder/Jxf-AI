/**
 * 客户「私域」范围 SQL 片段：写邮件联系人侧边栏、客户名字回填等场景共用。
 *
 * 只允许两类客户：
 *   1. 本人负责的私海客户（pool_status = 'private' 且 owner_user_id = 当前用户）；
 *   2. resource_shares 里明确共享给当前用户、且在有效期内的客户。
 *
 * 公海未领用（public）、重点公海（key/key_pending）、其他同事未共享的私海一律排除。
 * 注意：不能直接用 app.has_resource_capability('crm_account', ...)，
 * 该函数对 L1 无条件放行，会绕过上面「必须本人负责或明确共享」的限制。
 *
 * @param alias 客户表别名（通常为 a）
 * @param tenantParam 当前租户占位符（如 "$1"）
 */
export function privateAccountScopeSql(alias: string, tenantParam: string): string {
  return `${alias}.tenant_id = ${tenantParam}
        and ${alias}.archived_at is null
        and ${alias}.merged_into_id is null
        and (
          (${alias}.pool_status = 'private' and ${alias}.owner_user_id = app.current_user_id())
          or exists (
            select 1
              from resource_shares s
             where s.tenant_id = ${alias}.tenant_id
               and s.resource_type = 'crm_account'
               and s.resource_id = ${alias}.id
               and s.grantee_user_id = app.current_user_id()
               and s.valid_from <= now()
               and (s.valid_until is null or s.valid_until > now())
               and s.capability in ('read', 'write', 'send', 'assign', 'manage')
          )
        )`;
}
