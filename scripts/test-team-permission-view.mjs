/**
 * P1-5 / D1 只读部门权限总览的函数边界验收。
 *
 * 覆盖：
 *   1. L2 只能看到「本部门及子部门」成员，兄弟部门成员不可见；
 *   2. L3 调用返回 0 行（fail-closed）；
 *   3. 个人授权只返回生效中的记录，且字段含 key / scope / effect / expiresAt / grantedByName；
 *   4. 数据范围例外与资源共享只返回计数，结果集不含被授权人 / 资源明细列。
 *
 * 运行：npm run test:team-permission-view
 */
import { Client } from "pg";

const TENANT = process.env.JXF_TENANT_ID;
const HOST = process.env.SEED_DB_HOST ?? "127.0.0.1";
const PORT = process.env.SEED_DB_PORT ?? process.env.POSTGRES_PORT ?? "5432";
const DB = process.env.POSTGRES_DB;
const OWNER_URL = `postgresql://${process.env.JXF_OWNER_USER}:${process.env.JXF_OWNER_PASSWORD}@${HOST}:${PORT}/${DB}`;
const APP_URL = `postgresql://${process.env.JXF_APP_USER}:${process.env.JXF_APP_PASSWORD}@${HOST}:${PORT}/${DB}`;

const SUB_EMAIL = "p15-sub@local.test";
const SIBLING_EMAIL = "p15-sibling@local.test";
const SIBLING_DEPT_NAME = "P15 兄弟部门";

let passed = 0;
let failed = 0;

function check(name, condition, detail = "") {
  if (condition) {
    passed += 1;
    console.log(`[PASS] ${name}`);
    return;
  }
  failed += 1;
  console.error(`[FAIL] ${name}${detail ? ` :: ${detail}` : ""}`);
}

async function withClient(url, fn) {
  const client = new Client({ connectionString: url, application_name: "jxf-team-view-test" });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function setContext(client, actor) {
  await client.query(
    `select
       set_config('app.user_id', $1, true),
       set_config('app.tenant_id', $2, true),
       set_config('app.access_level', $3, true),
       set_config('app.department_ids', $4, true),
       set_config('app.active_department_id', $5, true),
       set_config('app.membership_id', $6, true)`,
    [actor.userId, TENANT, actor.level, `{${actor.departmentId}}`, actor.departmentId, actor.membershipId],
  );
}

async function main() {
  if (!TENANT || !DB || !process.env.JXF_OWNER_USER || !process.env.JXF_APP_USER) {
    throw new Error("缺少数据库环境变量，请用 npm run test:team-permission-view 执行");
  }

  const fixtures = await withClient(OWNER_URL, async (owner) => {
    const l2 = await owner.query(
      `select m.user_id, m.id as membership_id, m.department_id, m.access_level
         from memberships m
        where m.tenant_id = $1 and m.status = 'active' and m.access_level = 'L2'
        order by m.created_at
        limit 1`,
      [TENANT],
    );
    const l3 = await owner.query(
      `select m.user_id, m.id as membership_id, m.department_id, m.access_level
         from memberships m
        where m.tenant_id = $1 and m.status = 'active' and m.access_level = 'L3'
        order by m.created_at
        limit 1`,
      [TENANT],
    );
    const root = await owner.query(
      "select id from departments where tenant_id = $1 and parent_id is null order by created_at limit 1",
      [TENANT],
    );
    if (l2.rows.length === 0 || l3.rows.length === 0 || root.rows.length === 0) {
      throw new Error("需要至少一位 L2、一位 L3 与一个根部门作为测试前提");
    }

    const l2Actor = {
      userId: l2.rows[0].user_id,
      membershipId: l2.rows[0].membership_id,
      departmentId: l2.rows[0].department_id,
    };
    const l3Actor = {
      userId: l3.rows[0].user_id,
      membershipId: l3.rows[0].membership_id,
      departmentId: l3.rows[0].department_id,
    };
    l2Actor.level = "L2";
    l3Actor.level = "L3";

    // 旧数据清理
    await owner.query("delete from users where email = any($1::text[])", [[SUB_EMAIL, SIBLING_EMAIL]]);
    await owner.query("delete from departments where tenant_id = $1 and name = $2", [TENANT, SIBLING_DEPT_NAME]);

    // 兄弟部门（不属于 L2 的子树）
    const siblingDept = await owner.query(
      `insert into departments (tenant_id, parent_id, name, slug, sort_order)
       values ($1, $2, $3, 'p15-sibling', 900)
       returning id`,
      [TENANT, root.rows[0].id, SIBLING_DEPT_NAME],
    );
    const siblingDeptId = siblingDept.rows[0].id;

    const subUser = await owner.query(
      `insert into users (name, email) values ('P15 子部门成员', $1) returning id`,
      [SUB_EMAIL],
    );
    const subUserId = subUser.rows[0].id;
    await owner.query(
      `insert into memberships (tenant_id, user_id, department_id, title, access_level)
       values ($1, $2, $3, '测试成员', 'L3')`,
      [TENANT, subUserId, l2Actor.departmentId],
    );

    const siblingUser = await owner.query(
      `insert into users (name, email) values ('P15 兄弟成员', $1) returning id`,
      [SIBLING_EMAIL],
    );
    const siblingUserId = siblingUser.rows[0].id;
    await owner.query(
      `insert into memberships (tenant_id, user_id, department_id, title, access_level)
       values ($1, $2, $3, '测试成员', 'L3')`,
      [TENANT, siblingUserId, siblingDeptId],
    );

    // 个人授权：一条生效、一条已过期
    await owner.query(
      `insert into user_permission_grants (tenant_id, user_id, permission_key, scope_type, effect, granted_by)
       values ($1, $2, 'member:view', 'SELF', 'allow', $3)`,
      [TENANT, subUserId, l2Actor.userId],
    );
    await owner.query(
      `insert into user_permission_grants (tenant_id, user_id, permission_key, scope_type, effect, expires_at)
       values ($1, $2, 'crm:read', 'SELF', 'allow', now() - interval '1 day')`,
      [TENANT, subUserId],
    );

    // 数据范围例外 + 资源共享（只应体现为计数）
    await owner.query(
      `insert into data_scope_grants (tenant_id, grantee_user_id, domain, scope_type, scope_refs, capability, granted_by)
       values ($1, $2, 'crm', 'USERS', array[$3]::uuid[], 'read', $4)`,
      [TENANT, subUserId, l3Actor.userId, l2Actor.userId],
    );
    await owner.query(
      `insert into resource_shares (tenant_id, resource_type, resource_id, grantee_user_id, capability, granted_by)
       values ($1, 'crm_account', gen_random_uuid(), $2, 'read', $3)`,
      [TENANT, subUserId, l2Actor.userId],
    );

    return { l2Actor, l3Actor, subUserId, siblingUserId };
  });

  const subtree = await withClient(OWNER_URL, async (owner) => {
    const result = await owner.query("select app.department_subtree_ids($1) as ids", [
      fixtures.l2Actor.departmentId,
    ]);
    return new Set(result.rows[0]?.ids ?? []);
  });

  try {
    const l2Rows = await withClient(APP_URL, async (client) => {
      await client.query("begin");
      await setContext(client, fixtures.l2Actor);
      const result = await client.query("select * from app.team_permission_overview()");
      await client.query("rollback");
      return result.rows;
    });

    const subRow = l2Rows.find((row) => row.user_id === fixtures.subUserId);
    const siblingRow = l2Rows.find((row) => row.user_id === fixtures.siblingUserId);

    check("L2 能看到本部门成员", Boolean(subRow), `rows=${l2Rows.length}`);
    check("L2 看不到兄弟部门成员", !siblingRow);
    check(
      "L2 结果只包含本部门及子部门",
      l2Rows.length > 0 && l2Rows.every((row) => subtree.has(row.department_id)),
      JSON.stringify(l2Rows.map((row) => row.department_id)),
    );

    const personal = subRow?.personal_grants ?? [];
    check("个人授权只含生效记录", personal.length === 1, JSON.stringify(personal));
    const grant = personal[0] ?? {};
    check(
      "个人授权字段齐全（key/scope/effect/expiresAt/grantedByName）",
      ["key", "scope", "effect", "expiresAt", "grantedByName"].every((key) =>
        Object.prototype.hasOwnProperty.call(grant, key),
      ),
      JSON.stringify(grant),
    );
    check(
      "授予人解析为姓名",
      typeof grant.grantedByName === "string" && grant.grantedByName.length > 0,
      String(grant.grantedByName),
    );
    check("数据范围例外只给计数", subRow?.exception_count === 1, String(subRow?.exception_count));
    check("资源共享只给计数", subRow?.share_count === 1, String(subRow?.share_count));

    const columns = l2Rows[0] ? Object.keys(l2Rows[0]) : [];
    const expectedColumns = [
      "user_id",
      "member_name",
      "member_phone",
      "access_level",
      "department_id",
      "department_name",
      "template_id",
      "template_name",
      "template_node_count",
      "personal_grants",
      "exception_count",
      "share_count",
    ];
    check(
      "结果集不含例外/共享明细列",
      expectedColumns.every((name) => columns.includes(name)) && columns.length === expectedColumns.length,
      columns.join(","),
    );

    const l3Rows = await withClient(APP_URL, async (client) => {
      await client.query("begin");
      await setContext(client, fixtures.l3Actor);
      const result = await client.query("select * from app.team_permission_overview()");
      await client.query("rollback");
      return result.rows;
    });
    check("L3 调用返回 0 行", l3Rows.length === 0, `rows=${l3Rows.length}`);
  } finally {
    await withClient(OWNER_URL, async (owner) => {
      await owner.query(
        "delete from user_permission_grants where user_id = any($1::uuid[])",
        [[fixtures.subUserId, fixtures.siblingUserId]],
      );
      await owner.query(
        "delete from data_scope_grants where grantee_user_id = any($1::uuid[])",
        [[fixtures.subUserId]],
      );
      await owner.query(
        "delete from resource_shares where grantee_user_id = any($1::uuid[])",
        [[fixtures.subUserId]],
      );
      await owner.query(
        "delete from memberships where user_id = any($1::uuid[])",
        [[fixtures.subUserId, fixtures.siblingUserId]],
      );
      await owner.query("delete from users where id = any($1::uuid[])", [
        [fixtures.subUserId, fixtures.siblingUserId],
      ]);
      await owner.query("delete from departments where tenant_id = $1 and name = $2", [
        TENANT,
        SIBLING_DEPT_NAME,
      ]);
    });
  }

  console.log(`\n[team-permission-view] passed=${passed} failed=${failed}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
