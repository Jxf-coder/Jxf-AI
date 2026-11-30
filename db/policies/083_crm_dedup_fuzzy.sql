-- 083 客户去重：模糊相似强提醒（阶段 3）
--
-- 口径：
--   - 名称高度相似（pg_bigm >= 0.75）且国家 / 地区相同 = 强提醒
--   - 邮箱本地部分高度相似（pg_trgm >= 0.80）且国家 / 地区相同 = 强提醒；
--     命中免尾缀清单的公共邮箱不参与比较
--   - 完全相同项交给精确规则（081），模糊层排除同名 / 同邮箱，避免重复提示
--   - 只提醒、不拦截；只扫在用档案（archived_at 为空且未被合并）
--
-- 隐私：只返回负责人掩码（首字 + *），不返回客户名、编码与联系方式。
-- 全函数只做串行语句，由调用方事务包裹；相似度阈值通过事务内 set_config 临时生效并在返回前还原。

create or replace function app.crm_dedup_fuzzy_warnings(
  p_name text default null,
  p_region text default null,
  p_email text default null,
  p_exclude_account uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_tenant uuid := app.current_tenant_id();
  v_name text := app.crm_dedup_normalize_name(p_name);
  v_region text := btrim(coalesce(p_region, ''));
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_local text := '';
  v_domain text;
  v_free boolean := false;
  v_warn jsonb := '[]'::jsonb;
  v_owner text;
  v_prev_limit text;
begin
  if v_tenant is null then
    raise exception 'missing identity' using errcode = '42501';
  end if;

  -- 名称与国家 / 地区都为空时无从比较
  if v_region = '' then
    return jsonb_build_object('warn', v_warn);
  end if;

  -- 先触发扩展加载：扩展未加载时 current_setting 读不到真实阈值，恢复会误写默认值
  perform bigm_similarity('a', 'a');
  perform similarity('a', 'a');

  -- 1. 名称高度相似（同国家 / 地区）；同名由 081 的「名称 + 国家相同」负责
  if length(v_name) >= 2 then
    v_prev_limit := current_setting('pg_bigm.similarity_limit', true);
    perform set_config('pg_bigm.similarity_limit', '0.75', true);
    select app.crm_dedup_mask(u.name)
      into v_owner
      from crm_accounts a
      left join users u on u.id = a.owner_user_id
     where a.tenant_id = v_tenant
       and a.archived_at is null
       and a.merged_into_id is null
       and a.region = v_region
       and a.name_norm <> ''
       and length(a.name_norm) >= 2
       and a.name_norm <> v_name
       and a.name_norm =% v_name
       and bigm_similarity(a.name_norm, v_name) >= 0.75
       and (p_exclude_account is null or a.id <> p_exclude_account)
     order by bigm_similarity(a.name_norm, v_name) desc, a.created_at asc
     limit 1;
    perform set_config('pg_bigm.similarity_limit', coalesce(v_prev_limit, '0.3'), true);

    if v_owner is not null then
      v_warn := v_warn || jsonb_build_array(
        jsonb_build_object('reason', 'name_similar', 'owner', v_owner, 'key', 'name')
      );
    end if;
  end if;

  -- 2. 邮箱本地部分高度相似（同国家 / 地区）；免尾缀域名不参与
  if position('@' in v_email) > 1 then
    v_local := split_part(v_email, '@', 1);
    v_domain := split_part(v_email, '@', 2);

    if length(v_local) >= 3 then
      select exists (
               select 1
                 from trade_dedup_domains d
                where d.tenant_id = v_tenant
                  and d.domain = v_domain
                  and d.enabled
             )
        into v_free;

      if not v_free then
        v_prev_limit := current_setting('pg_trgm.similarity_threshold', true);
        perform set_config('pg_trgm.similarity_threshold', '0.8', true);
        select app.crm_dedup_mask(u.name)
          into v_owner
          from crm_accounts a
          left join users u on u.id = a.owner_user_id
         where a.tenant_id = v_tenant
           and a.archived_at is null
           and a.merged_into_id is null
           and a.region = v_region
           and a.email_local_norm <> ''
           and length(a.email_local_norm) >= 3
           and a.email_local_norm <> v_local
           and a.email_local_norm % v_local
           and similarity(a.email_local_norm, v_local) >= 0.8
           and (p_exclude_account is null or a.id <> p_exclude_account)
         order by similarity(a.email_local_norm, v_local) desc, a.created_at asc
         limit 1;
        perform set_config('pg_trgm.similarity_threshold', coalesce(v_prev_limit, '0.3'), true);

        if v_owner is not null then
          v_warn := v_warn || jsonb_build_array(
            jsonb_build_object('reason', 'email_similar', 'owner', v_owner, 'key', 'email')
          );
        end if;
      end if;
    end if;
  end if;

  return jsonb_build_object('warn', v_warn);
end;
$fn$;

revoke all on function app.crm_dedup_fuzzy_warnings(text, text, text, uuid) from public;
grant execute on function app.crm_dedup_fuzzy_warnings(text, text, text, uuid) to jxf_app;
