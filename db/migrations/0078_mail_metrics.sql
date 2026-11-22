-- 可观测性：在既有聚合快照中补充邮件域计数（仍只返回聚合值，不含明细）。
--
-- 关注点：
--   - 邮箱账号规模与异常数；
--   - 群发任务与收件人队列积压（pending / running / failed）；
--   - 连续同步失败账号、退信抑制与黑名单规模。

CREATE OR REPLACE FUNCTION app.metrics_snapshot()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'generated_at', now(),
    'runs', coalesce(
      (SELECT jsonb_object_agg(s.status, s.total)
         FROM (SELECT status::text AS status, count(*)::int AS total FROM runs GROUP BY status) s),
      '{}'::jsonb
    ),
    'work_items', coalesce(
      (SELECT jsonb_object_agg(s.status, s.total)
         FROM (SELECT status::text AS status, count(*)::int AS total FROM work_items GROUP BY status) s),
      '{}'::jsonb
    ),
    'ops_tasks', coalesce(
      (SELECT jsonb_object_agg(s.status, s.total)
         FROM (SELECT status::text AS status, count(*)::int AS total FROM ops_tasks GROUP BY status) s),
      '{}'::jsonb
    ),
    'connectors', (
      SELECT jsonb_build_object(
        'total', count(*)::int,
        'healthy', count(*) filter (where health_status = 'healthy')::int,
        'degraded', count(*) filter (where health_status = 'degraded')::int,
        'down', count(*) filter (where health_status = 'down')::int,
        'unknown', count(*) filter (
          where health_status is null or health_status not in ('healthy', 'degraded', 'down')
        )::int
      )
      FROM mcp_servers
    ),
    'pipelines', (
      SELECT jsonb_build_object(
        'total', count(*)::int,
        'enabled', count(*) filter (where enabled)::int
      )
      FROM pipelines
    ),
    'pipeline_runs_open', (SELECT count(*)::int FROM pipeline_runs WHERE finished_at IS NULL),
    'audit_events', (SELECT count(*)::int FROM audit_events),
    'users', (SELECT count(*)::int FROM users),
    'mail', jsonb_build_object(
      'accounts', (
        SELECT jsonb_build_object(
          'total', count(*)::int,
          'active', count(*) filter (where status = 'active')::int,
          'error', count(*) filter (where status = 'error')::int
        )
        FROM mail_accounts
      ),
      'campaigns', coalesce(
        (SELECT jsonb_object_agg(s.status, s.total)
           FROM (SELECT status::text AS status, count(*)::int AS total FROM mail_campaigns GROUP BY status) s),
        '{}'::jsonb
      ),
      'campaign_recipients', coalesce(
        (SELECT jsonb_object_agg(s.status, s.total)
           FROM (
             SELECT status::text AS status, count(*)::int AS total
               FROM mail_campaign_recipients
              GROUP BY status
           ) s),
        '{}'::jsonb
      ),
      'sync_failed_accounts', (
        SELECT count(*)::int FROM mail_accounts WHERE sync_fail_count >= 3
      ),
      'suppressions', (SELECT count(*)::int FROM mail_suppressions),
      'blocklist', (SELECT count(*)::int FROM mail_blocklist)
    )
  )
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.metrics_snapshot() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.metrics_snapshot() TO jxf_app;
