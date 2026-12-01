-- 087 私海持有上限：按次校验（建档 / 批量导入 / 定向分配）
--
-- 背景：公海上限原本只在「领用 / 领用审批」里校验，L2 / L3 可以靠「自己建档」
-- 或「CSV 导入」绕开上限无限持有客户，主管分配也只提示不拦截。
--
-- 本函数复用 046 的三层上限口径（个体覆盖 > 部门策略 > 默认 L3 150 / L2 500，0 = 不限），
-- 只做「当前持有 + 本次新增 是否超过上限」的判定，超出即抛 23514 并给出中文原因。
--
-- 并发：同一用户的检查与后续写入必须在同一事务内，函数先取事务级 advisory lock，
-- 保证多个入口（建档 / 导入 / 分配）同时执行时不会「先查后写」穿透上限。

create or replace function app.crm_assert_holder_cap(p_user_id uuid, p_adding integer)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_adding integer := greatest(coalesce(p_adding, 0), 0);
  v_cap integer;
  v_held integer;
begin
  if p_user_id is null or v_adding = 0 then
    return;
  end if;

  -- 锁随调用方事务结束自动释放；键按用户隔离，不影响其它成员
  perform pg_advisory_xact_lock(hashtextextended('crm_holder_cap:' || p_user_id::text, 0));

  v_cap := app.crm_effective_holder_cap(p_user_id);
  -- null 或 0 = 不限
  if v_cap is null or v_cap <= 0 then
    return;
  end if;

  v_held := app.crm_held_count(p_user_id);
  if v_held + v_adding > v_cap then
    raise exception '私海持有上限为 %，当前已持有 %，本次新增 % 将超出，请先释放客户或申请临时提额',
      v_cap, v_held, v_adding
      using errcode = '23514';
  end if;
end;
$fn$;

revoke all on function app.crm_assert_holder_cap(uuid, integer) from public;
grant execute on function app.crm_assert_holder_cap(uuid, integer) to jxf_app;
