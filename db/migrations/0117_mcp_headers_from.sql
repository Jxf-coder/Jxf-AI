-- 0117 MCP 连接器：请求头按环境变量名引用
--
-- 目标：
--   - 远程 MCP（http / sse）常需要 Authorization / X-* 等请求头；
--   - 库里只存「Header 名 -> 环境变量名」映射，真实值从运行容器环境读取，避免密钥落库；
--   - env 继续保持「变量名 -> 空值」的既有语义；历史值不做破坏性清空，由界面提示清理。

alter table "mcp_servers"
  add column if not exists "headers_from" jsonb not null default '{}'::jsonb;
--> statement-breakpoint
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'mcp_servers_headers_from_object'
  ) then
    alter table "mcp_servers"
      add constraint "mcp_servers_headers_from_object"
      check (jsonb_typeof("headers_from") = 'object');
  end if;
end $$;
