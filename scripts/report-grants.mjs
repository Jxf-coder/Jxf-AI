/**
 * P3-2 授权治理 dry-run 报告（只读，不删除、不改动任何数据）。
 *
 * 输出三张清单：
 *   1. 有效授权：当前仍在生效的授权数量；
 *   2. 已过期：已过有效期但记录仍保留的授权；
 *   3. 疑似应清理：过期超过阈值、挂在不具在岗任用的账号上、
 *      授权给未上线 AI 员工、或共享指向已归档客户。
 *
 * 用法：
 *   npm run report:grants
 *   npm run report:grants -- --tenant <uuid> --stale-days 90
 *   npm run report:grants -- --json
 */
import { Client } from "pg";

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (!item.startsWith("--")) {
      continue;
    }
    const key = item.slice(2);
    const next = argv[index + 1];
    if (next && !next.startsWith("--")) {
      args[key] = next;
      index += 1;
    } else {
      args[key] = true;
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const TENANT = typeof args.tenant === "string" ? args.tenant : process.env.JXF_TENANT_ID;
const STALE_DAYS = Number(args["stale-days"] ?? 90);
const AS_JSON = args.json === true;
const HOST = process.env.SEED_DB_HOST ?? "127.0.0.1";
const PORT = process.env.POSTGRES_PORT ?? "5432";
const DB = process.env.POSTGRES_DB;
const OWNER_URL = `postgresql://${process.env.JXF_OWNER_USER}:${process.env.JXF_OWNER_PASSWORD}@${HOST}:${PORT}/${DB}`;

if (!TENANT) {
  console.error("[report:grants] 缺少租户：请设置 JXF_TENANT_ID 或传 --tenant <uuid>");
  process.exit(1);
}
if (!Number.isFinite(STALE_DAYS) || STALE_DAYS < 0) {
  console.error("[report:grants] --stale-days 必须是非负数字");
  process.exit(1);
}

const GRANTEE = "coalesce(u.name, u.phone, u.email, '未知成员')";

async function collect(client) {
  const effective = await client.query(
    `select
       (select count(*)::int from role_template_grants) as template_grants,
       (select count(*)::int from user_permission_grants
         where tenant_id = $1 and (expires_at is null or expires_at > now())) as user_grants,
       (select count(*)::int from data_scope_grants
         where tenant_id = $1 and (valid_until is null or valid_until > now())) as scope_grants,
       (select count(*)::int from resource_shares
         where tenant_id = $1 and (valid_until is null or valid_until > now())) as shares,
       (select count(*)::int from ai_employee_grants where tenant_id = $1) as ai_grants`,
    [TENANT],
  );

  const expired = await client.query(
    `with expired as (
       select 'user_permission_grants'::text as source, g.id, g.user_id as grantee_id,
              g.permission_key as capability, g.expires_at as expired_at
         from user_permission_grants g
        where g.tenant_id = $1 and g.expires_at is not null and g.expires_at <= now()
       union all
       select 'data_scope_grants', g.id, g.grantee_user_id,
              g.domain || ':' || g.capability, g.valid_until
         from data_scope_grants g
        where g.tenant_id = $1 and g.valid_until is not null and g.valid_until <= now()
       union all
       select 'resource_shares', g.id, g.grantee_user_id,
              g.resource_type || ':' || g.capability, g.valid_until
         from resource_shares g
        where g.tenant_id = $1 and g.valid_until is not null and g.valid_until <= now()
     )
     select e.source, e.id, ${GRANTEE} as grantee, e.capability, e.expired_at,
            floor(extract(epoch from (now() - e.expired_at)) / 86400)::int as days_overdue
       from expired e
       left join users u on u.id = e.grantee_id
      order by e.expired_at`,
    [TENANT],
  );

  const inactiveMembers = await client.query(
    `with grants as (
       select 'user_permission_grants'::text as source, g.id, g.user_id as grantee_id,
              g.permission_key as capability
         from user_permission_grants g
        where g.tenant_id = $1
       union all
       select 'data_scope_grants', g.id, g.grantee_user_id,
              g.domain || ':' || g.capability
         from data_scope_grants g
        where g.tenant_id = $1
       union all
       select 'resource_shares', g.id, g.grantee_user_id,
              g.resource_type || ':' || g.capability
         from resource_shares g
        where g.tenant_id = $1
     )
     select g.source, g.id, ${GRANTEE} as grantee, g.capability
       from grants g
       left join users u on u.id = g.grantee_id
      where not exists (
        select 1 from memberships m
         where m.user_id = g.grantee_id and m.status = 'active' and m.removed_at is null
      )
      order by g.grantee_id, g.source`,
    [TENANT],
  );

  const inactiveAgents = await client.query(
    `select e.id, e.name, e.status, count(*)::int as grants
       from ai_employee_grants g
       join ai_employees e on e.id = g.ai_employee_id
      where g.tenant_id = $1 and e.status <> 'active'
      group by e.id, e.name, e.status
      order by grants desc`,
    [TENANT],
  );

  const archivedShares = await client.query(
    `select s.id, a.code, a.name as account_name, ${GRANTEE} as grantee,
            s.capability, a.archived_at
       from resource_shares s
       join crm_accounts a on a.id = s.resource_id
       left join users u on u.id = s.grantee_user_id
      where s.tenant_id = $1
        and s.resource_type = 'crm_account'
        and a.archived_at is not null
      order by a.archived_at desc`,
    [TENANT],
  );

  return {
    tenant: TENANT,
    staleDays: STALE_DAYS,
    generatedAt: new Date().toISOString(),
    effective: effective.rows[0],
    expired: expired.rows,
    suspected: {
      stale: expired.rows.filter((row) => row.days_overdue >= STALE_DAYS),
      inactiveMembers: inactiveMembers.rows,
      inactiveAgents: inactiveAgents.rows,
      archivedShares: archivedShares.rows,
    },
  };
}

function printRows(title, rows, format) {
  console.log(`\n${title}（${rows.length}）`);
  if (rows.length === 0) {
    console.log("  （无）");
    return;
  }
  for (const row of rows.slice(0, 50)) {
    console.log(`  - ${format(row)}`);
  }
  if (rows.length > 50) {
    console.log(`  … 其余 ${rows.length - 50} 条省略（需要完整清单请用 --json）`);
  }
}

async function main() {
  const client = new Client({ connectionString: OWNER_URL, application_name: "jxf-report-grants" });
  await client.connect();
  let report;
  try {
    report = await collect(client);
  } finally {
    await client.end();
  }

  if (AS_JSON) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`[report:grants] 租户 ${report.tenant} · 生成于 ${report.generatedAt}`);
  console.log(`[report:grants] 过期阈值 ${report.staleDays} 天；本命令只读，不会删除任何授权`);

  console.log("\n== 1. 有效授权 ==");
  console.log(`  角色模板授权：${report.effective.template_grants} 条（全局模板）`);
  console.log(`  用户级授权：${report.effective.user_grants} 条`);
  console.log(`  数据范围例外：${report.effective.scope_grants} 条`);
  console.log(`  资源共享：${report.effective.shares} 条`);
  console.log(`  AI 员工能力授权：${report.effective.ai_grants} 条`);

  console.log("\n== 2. 已过期 ==");
  printRows(
    "已过期但记录仍保留",
    report.expired,
    (row) => `${row.source} · ${row.grantee} · ${row.capability} · 过期 ${row.days_overdue} 天`,
  );

  console.log("\n== 3. 疑似应清理 ==");
  printRows(
    `过期超过 ${report.staleDays} 天`,
    report.suspected.stale,
    (row) => `${row.source} · ${row.grantee} · ${row.capability} · 已过期 ${row.days_overdue} 天`,
  );
  printRows(
    "挂在不具在岗任用的账号上",
    report.suspected.inactiveMembers,
    (row) => `${row.source} · ${row.grantee} · ${row.capability}`,
  );
  printRows(
    "授权给未上线 AI 员工",
    report.suspected.inactiveAgents,
    (row) => `${row.name}（${row.status}）· ${row.grants} 条`,
  );
  printRows(
    "共享指向已归档客户",
    report.suspected.archivedShares,
    (row) => `${row.code} ${row.account_name} · ${row.grantee} · ${row.capability}`,
  );

  const suspectedTotal =
    report.suspected.stale.length +
    report.suspected.inactiveMembers.length +
    report.suspected.inactiveAgents.length +
    report.suspected.archivedShares.length;
  console.log(
    `\n[report:grants] 有效 ${report.effective.user_grants + report.effective.scope_grants + report.effective.shares + report.effective.template_grants + report.effective.ai_grants} 条 · 已过期 ${report.expired.length} 条 · 疑似应清理 ${suspectedTotal} 条`,
  );
}

main().catch((error) => {
  console.error(`[report:grants] 失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
