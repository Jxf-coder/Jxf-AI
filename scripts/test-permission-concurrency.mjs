/**
 * P3-3 授权写入并发保护回归：两个管理员基于同一基线同时保存时，
 * 必须先到者成功、后到者得到明确冲突，且不产生部分写入。
 *
 * 验证方式：两个独立连接各自开启事务，第二个请求会在 advisory lock 上等待；
 * 第一个提交后，第二个读到新状态，与基线签名不一致 → 返回 conflict，不写库。
 *
 * 运行：npm run test:permission-concurrency
 */
import { Client } from "pg";

import { saveMemberGrantsGuarded, saveTemplateGrantsGuarded } from "../src/lib/permissions/admin-save.ts";

const TENANT = process.env.JXF_TENANT_ID;
const HOST = process.env.SEED_DB_HOST ?? "127.0.0.1";
const PORT = process.env.SEED_DB_PORT ?? process.env.POSTGRES_PORT ?? "5432";
const DB = process.env.POSTGRES_DB;
const OWNER_URL = `postgresql://${process.env.JXF_OWNER_USER}:${process.env.JXF_OWNER_PASSWORD}@${HOST}:${PORT}/${DB}`;
const APP_URL = `postgresql://${process.env.JXF_APP_USER}:${process.env.JXF_APP_PASSWORD}@${HOST}:${PORT}/${DB}`;

const TEMP_TEMPLATE_ID = "t35-concurrency";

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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withClient(url, fn) {
  const client = new Client({ connectionString: url, application_name: "jxf-permission-concurrency-test" });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** 打开一个「请求」：独立连接 + 事务 + SET LOCAL 上下文 */
async function openRequest(actor) {
  const client = new Client({ connectionString: APP_URL, application_name: "jxf-permission-concurrency-test" });
  await client.connect();
  await client.query("begin");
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
  return client;
}

async function cleanup(owner, userId) {
  if (userId) {
    await owner.query("delete from user_permission_grants where user_id = $1", [userId]);
    await owner.query("delete from permission_revisions where user_id = $1", [userId]);
    await owner.query("delete from memberships where user_id = $1", [userId]);
    await owner.query("delete from users where id = $1", [userId]);
  }
  await owner.query("delete from role_template_grants where template_id = $1", [TEMP_TEMPLATE_ID]);
  await owner.query("delete from role_templates where id = $1", [TEMP_TEMPLATE_ID]);
}

async function main() {
  if (!TENANT || !DB || !process.env.JXF_OWNER_USER || !process.env.JXF_APP_USER) {
    throw new Error("缺少数据库环境变量，请用 npm run test:permission-concurrency 执行");
  }

  const fixtures = await withClient(OWNER_URL, async (owner) => {
    const l1 = await owner.query(
      `select m.user_id, m.id as membership_id, m.department_id
         from memberships m
        where m.tenant_id = $1 and m.status = 'active' and m.access_level = 'L1'
        order by m.created_at
        limit 1`,
      [TENANT],
    );
    if (l1.rows.length === 0) {
      throw new Error("需要至少一位有效 L1 来执行并发测试");
    }

    const existing = await owner.query("select id from users where email = 'p33-concurrency@local.test'");
    if (existing.rows[0]) {
      await cleanup(owner, existing.rows[0].id);
    } else {
      await cleanup(owner, null);
    }

    const user = await owner.query(
      `insert into users (name, email)
       values ('P33 并发测试', 'p33-concurrency@local.test')
       returning id`,
    );
    const userId = user.rows[0].id;

    const membership = await owner.query(
      `insert into memberships (tenant_id, user_id, department_id, title, access_level)
       values ($1, $2, $3, '测试成员', 'L3')
       returning id`,
      [TENANT, userId, l1.rows[0].department_id],
    );

    await owner.query(
      `insert into role_templates (id, name, level, is_system, sort_order)
       values ($1, 'P33 并发测试模板', 'L3', false, 900)`,
      [TEMP_TEMPLATE_ID],
    );

    return {
      userId,
      membershipId: membership.rows[0].id,
      departmentId: l1.rows[0].department_id,
      l1UserId: l1.rows[0].user_id,
      l1MembershipId: l1.rows[0].membership_id,
    };
  });

  const actorL1 = {
    userId: fixtures.l1UserId,
    level: "L1",
    departmentId: fixtures.departmentId,
    membershipId: fixtures.l1MembershipId,
  };

  try {
    // ---------------------------------------------------------------------
    // 1. 成员授权：两个管理员基于同一基线同时保存，后到者冲突
    // ---------------------------------------------------------------------
    const grantsA = [{ permissionKey: "crm:write", scope: "DEPT", effect: "allow" }];
    const grantsB = [{ permissionKey: "knowledge:read", scope: "DEPT_TREE", effect: "allow" }];

    const first = await openRequest(actorL1);
    const second = await openRequest(actorL1);
    const firstResultPromise = saveMemberGrantsGuarded(first, {
      tenantId: TENANT,
      userId: fixtures.userId,
      departmentId: fixtures.departmentId,
      grants: grantsA,
      baseSignature: "",
    });
    await sleep(120);
    const secondResultPromise = saveMemberGrantsGuarded(second, {
      tenantId: TENANT,
      userId: fixtures.userId,
      departmentId: fixtures.departmentId,
      grants: grantsB,
      baseSignature: "",
    });
    await sleep(200);
    await first.query("commit");
    const firstResult = await firstResultPromise;
    const secondResult = await secondResultPromise;
    await second.query("commit");
    await first.end();
    await second.end();

    check("成员授权：先到者保存成功", firstResult.conflict === false, JSON.stringify(firstResult));
    check("成员授权：后到者明确冲突", secondResult.conflict === true, JSON.stringify(secondResult));

    const memberRows = await withClient(OWNER_URL, async (owner) => {
      const rows = await owner.query(
        "select permission_key, scope_type, effect from user_permission_grants where user_id = $1",
        [fixtures.userId],
      );
      const revision = await owner.query(
        "select version from permission_revisions where user_id = $1",
        [fixtures.userId],
      );
      return { rows: rows.rows, version: Number(revision.rows[0]?.version ?? 0) };
    });
    check(
      "成员授权：库里只保留先到者的结果（无部分写入）",
      memberRows.rows.length === 1 &&
        memberRows.rows[0]?.permission_key === "crm:write" &&
        memberRows.rows[0]?.scope_type === "DEPT",
      JSON.stringify(memberRows.rows),
    );
    check("成员授权：版本只推进一次", memberRows.version === 1, `version=${memberRows.version}`);

    // ---------------------------------------------------------------------
    // 2. 角色模板：同一基线并发保存，后到者冲突
    // ---------------------------------------------------------------------
    const templateGrantsA = [{ permissionKey: "knowledge:read", scope: "DEPT", effect: "allow" }];
    const templateGrantsB = [{ permissionKey: "member:view", scope: "SELF", effect: "allow" }];

    const templateFirst = await openRequest(actorL1);
    const templateSecond = await openRequest(actorL1);
    const templateFirstPromise = saveTemplateGrantsGuarded(templateFirst, {
      templateId: TEMP_TEMPLATE_ID,
      grants: templateGrantsA,
      baseSignature: "",
    });
    await sleep(120);
    const templateSecondPromise = saveTemplateGrantsGuarded(templateSecond, {
      templateId: TEMP_TEMPLATE_ID,
      grants: templateGrantsB,
      baseSignature: "",
    });
    await sleep(200);
    await templateFirst.query("commit");
    const templateFirstResult = await templateFirstPromise;
    const templateSecondResult = await templateSecondPromise;
    await templateSecond.query("commit");
    await templateFirst.end();
    await templateSecond.end();

    check("模板授权：先到者保存成功", templateFirstResult.conflict === false, JSON.stringify(templateFirstResult));
    check("模板授权：后到者明确冲突", templateSecondResult.conflict === true, JSON.stringify(templateSecondResult));

    const templateRows = await withClient(OWNER_URL, (owner) =>
      owner.query(
        "select permission_key, scope_type, effect from role_template_grants where template_id = $1",
        [TEMP_TEMPLATE_ID],
      ),
    );
    check(
      "模板授权：库里只保留先到者的结果（无部分写入）",
      templateRows.rows.length === 1 &&
        templateRows.rows[0]?.permission_key === "knowledge:read" &&
        templateRows.rows[0]?.scope_type === "DEPT",
      JSON.stringify(templateRows.rows),
    );
  } finally {
    await withClient(OWNER_URL, (owner) => cleanup(owner, fixtures.userId));
  }

  console.log(`\n[permission-concurrency] passed=${passed} failed=${failed}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
