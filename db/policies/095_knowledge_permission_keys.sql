-- 095 知识库权限键收口
--
-- 017/018/019 的知识库策略只按部门与共享标记判定，没有校验 permission key，
-- 导致 L3 在数据库层可以写本部门知识、deny 也无法阻止读取。
-- 这里用 RESTRICTIVE 策略叠加权限键：读要 knowledge:read，写要 knowledge:write。
-- 必须排在 066 之后（依赖 app.has_permission_key）。
-- 说明：
--   - qa_logs 只加读校验；问答日志写入由应用层控制，避免 L3 提问时被拒。
--   - regression_* 只加读校验；回归执行属于管理动作，写路径由应用守卫控制。

do $$
declare
  t text;
  read_tables text[] := array[
    'assets',
    'ingest_runs',
    'ingest_files',
    'documents',
    'doc_chunks',
    'knowledge_cards',
    'card_evidence',
    'knowledge_gaps',
    'knowledge_card_versions',
    'qa_logs',
    'regression_questions',
    'regression_runs',
    'regression_items'
  ];
  write_tables text[] := array[
    'assets',
    'ingest_runs',
    'ingest_files',
    'documents',
    'doc_chunks',
    'knowledge_cards',
    'card_evidence',
    'knowledge_gaps',
    'knowledge_card_versions'
  ];
begin
  foreach t in array read_tables loop
    execute format('drop policy if exists %I on %I', t || '_perm_read', t);
    execute format(
      'create policy %I on %I as restrictive for select to jxf_app using (app.has_permission_key(''knowledge:read''))',
      t || '_perm_read',
      t
    );
  end loop;

  foreach t in array write_tables loop
    execute format('drop policy if exists %I on %I', t || '_perm_insert', t);
    execute format(
      'create policy %I on %I as restrictive for insert to jxf_app with check (app.has_permission_key(''knowledge:write''))',
      t || '_perm_insert',
      t
    );

    execute format('drop policy if exists %I on %I', t || '_perm_update', t);
    execute format(
      'create policy %I on %I as restrictive for update to jxf_app using (app.has_permission_key(''knowledge:write'')) with check (app.has_permission_key(''knowledge:write''))',
      t || '_perm_update',
      t
    );

    execute format('drop policy if exists %I on %I', t || '_perm_delete', t);
    execute format(
      'create policy %I on %I as restrictive for delete to jxf_app using (app.has_permission_key(''knowledge:write''))',
      t || '_perm_delete',
      t
    );
  end loop;
end $$;
