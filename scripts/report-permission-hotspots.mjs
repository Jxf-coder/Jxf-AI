/**
 * P4-4 权限热点报表（只读，不改动任何数据）。
 *
 * 基于 audit_events 聚合「授权/撤权/重置/共享」类事件的分布：
 *   1. 按动作（action）统计；
 *   2. 操作者热点：谁在频繁改权限；
 *   3. 被调整成员热点：哪些成员被反复调整；
 *   4. 资源共享热点：共享给了谁；
 *   5. 按天趋势。
 *
 * 口径说明：权限拒绝（permission_denied）只写结构化日志，不落 audit_events，
 * 因此本报表不包含拒绝热点；需要拒绝分析时应在日志侧聚合。
 *
 * 用法：
 *   npm run report:permission-hotspots
 *   npm run report:permission-hotspots -- --days 7 --limit 5
 *   npm run report:permission-hotspots -- --json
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
const DAYS = Number(args.days ?? 30);
const LIMIT = Number(args.limit ?? 10);
const AS_JSON = args.json === true;
const HOST = process.env.SEED_DB_HOST ?? "127.0.0.1";
const PORT = process.env.POSTGRES_PORT ?? "5432";
const DB = process.env.POSTGRES_DB;
const OWNER_URL = `postgresql://${process.env.JXF_OWNER_USER}:${process.env.JXF_OWNER_PASSWORD}@${HOST}:${PORT}/${DB}`;

if (!TENANT) {
  console.error("[report:permission-hotspots] 缺少租户：请设置 JXF_TENANT_ID 或传 --tenant <uuid>");
  process.exit(1);
}
if (!Number.isFinite(DAYS) || DAYS <= 0) {
  console.error("[report:permission-hotspots] --days 必须是正整数");
  process.exit(1);
}
if (!Number.isFinite(LIMIT) || LIMIT <= 0) {
  console.error("[report:permission-hotspots] --limit 必须是正整数");
  process.exit(1);
}

const WINDOW = "e.created_at >= now() - make_interval(days => $2)";

async function collect(client) {
  const byAction = await client.query(
    `select e.action,
            count(*)::int as events,
            count(distinct e.actor_user_id)::int as actors
       from audit_events e
      where e.tenant_id = $1 and ${WINDOW} and e.action like 'permission.%'
      group by e.action
      order by events desc, e.action`,
    [TENANT, DAYS],
  );

  const byActor = await client.query(
    `select coalesce(u.name, u.phone, u.email, '未知成员') as actor,
            count(*)::int as events,
            count(distinct e.action)::int as action_kinds
       from audit_events e
       left join users u on u.id = e.actor_user_id
      where e.tenant_id = $1 and ${WINDOW} and e.action like 'permission.%'
      group by actor
      order by events desc, actor
      limit $3`,
    [TENANT, DAYS, LIMIT],
  );

  const byTarget = await client.query(
    `select case when e.target_type = 'membership' then '成员任用' else '成员' end as target_kind,
            coalesce(u.name, mu.name, e.target_id::text) as target_label,
            count(*)::int as events
       from audit_events e
       left join users u on e.target_type = 'user' and u.id = e.target_id
       left join memberships m on e.target_type = 'membership' and m.id = e.target_id
       left join users mu on mu.id = m.user_id
      where e.tenant_id = $1 and ${WINDOW} and e.action like 'permission.%'
        and e.target_type in ('user', 'membership')
      group by target_kind, target_label
      order by events desc, target_label
      limit $3`,
    [TENANT, DAYS, LIMIT],
  );

  const shareHotspots = await client.query(
    `select coalesce(e.payload->>'granteeName', u.name, e.payload->>'granteeUserId', '未知成员') as grantee,
            count(*)::int as events
       from audit_events e
       left join users u on u.id = nullif(e.payload->>'granteeUserId', '')::uuid
      where e.tenant_id = $1 and ${WINDOW}
        and e.action in ('permission.resource_shared', 'permission.resource_unshared')
      group by grantee
      order by events desc, grantee
      limit $3`,
    [TENANT, DAYS, LIMIT],
  );

  const daily = await client.query(
    `select to_char(date_trunc('day', e.created_at), 'YYYY-MM-DD') as day,
            count(*)::int as events
       from audit_events e
      where e.tenant_id = $1 and ${WINDOW} and e.action like 'permission.%'
      group by day
      order by day`,
    [TENANT, DAYS],
  );

  return { byAction: byAction.rows, byActor: byActor.rows, byTarget: byTarget.rows, shareHotspots: shareHotspots.rows, daily: daily.rows };
}

function printTable(title, rows, columns) {
  if (rows.length === 0) {
    console.log(`\n${title}：期间内无记录`);
    return;
  }
  console.log(`\n${title}（${rows.length}）`);
  const widths = columns.map((column) => Math.max(column.label.length, ...rows.map((row) => String(row[column.key] ?? "").length)));
  const line = (cells) => cells.map((cell, index) => String(cell).padEnd(widths[index])).join("  ");
  console.log(line(columns.map((column) => column.label)));
  console.log(line(widths.map((width) => "-".repeat(width))));
  for (const row of rows) {
    console.log(line(columns.map((column) => row[column.key] ?? "")));
  }
}

async function main() {
  const client = new Client({ connectionString: OWNER_URL, application_name: "jxf-permission-hotspots" });
  await client.connect();
  try {
    const data = await collect(client);

    if (AS_JSON) {
      console.log(
        JSON.stringify(
          {
            tenant: TENANT,
            days: DAYS,
            limit: LIMIT,
            note: "拒绝事件（permission_denied）只写结构化日志，不在 audit_events 中",
            ...data,
          },
          null,
          2,
        ),
      );
      return;
    }

    console.log(`[report:permission-hotspots] 租户 ${TENANT} · 最近 ${DAYS} 天 · Top ${LIMIT}`);
    printTable("按动作分布", data.byAction, [
      { key: "action", label: "动作" },
      { key: "events", label: "次数" },
      { key: "actors", label: "操作者数" },
    ]);
    printTable("操作者热点", data.byActor, [
      { key: "actor", label: "操作者" },
      { key: "events", label: "次数" },
      { key: "action_kinds", label: "动作种类" },
    ]);
    printTable("被调整成员热点", data.byTarget, [
      { key: "target_kind", label: "对象类型" },
      { key: "target_label", label: "成员" },
      { key: "events", label: "次数" },
    ]);
    printTable("资源共享热点", data.shareHotspots, [
      { key: "grantee", label: "被共享成员" },
      { key: "events", label: "次数" },
    ]);
    printTable("按天趋势", data.daily, [
      { key: "day", label: "日期" },
      { key: "events", label: "次数" },
    ]);

    const total = data.byAction.reduce((sum, row) => sum + Number(row.events ?? 0), 0);
    console.log(`\n合计 ${total} 条权限类事件。`);
    console.log("口径：权限拒绝（permission_denied）只写结构化日志，不在 audit_events 中；拒绝热点请在日志侧聚合。");
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`[report:permission-hotspots] 失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
