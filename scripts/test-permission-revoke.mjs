/**
 * P3-5 撤权即时生效回归：同一个账号在「授权 → 撤权」之后，
 * 下一次请求重新解析权限时必须立即失去能力，不依赖客户端快照。
 *
 * 验证方式：临时创建一个 L3 测试账号，用真实模板 + 用户级授权走一遍
 * 「新事务 = 新请求」的解析链路；撤权后再次解析，断言：
 *   - crm:write 的作用域从 DEPT 回到模板的 SELF；
 *   - 对他人客户档案的写入判定从允许变为拒绝；
 *   - 权限版本号递增，证明是重新读库而不是复用旧结果。
 *
 * 运行：npm run test:permission-revoke
 */
import { Client } from "pg";

import { authorize } from "../src/lib/permissions/authorize.ts";
import { loadGrantRules, resolveEffectivePermissions } from "../src/lib/permissions/resolve.ts";

const TENANT = process.env.JXF_TENANT_ID;
const HOST = process.env.SEED_DB_HOST ?? "127.0.0.1";
const PORT = process.env.SEED_DB_PORT ?? process.env.POSTGRES_PORT ?? "5432";
const DB = process.env.POSTGRES_DB;
const OWNER_URL = `postgresql://${process.env.JXF_OWNER_USER}:${process.env.JXF_OWNER_PASSWORD}@${HOST}:${PORT}/${DB}`;
const APP_URL = `postgresql://${process.env.JXF_APP_USER}:${process.env.JXF_APP_PASSWORD}@${HOST}:${PORT}/${DB}`;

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
  const client = new Client({ connectionString: url, application_name: "jxf-permission-revoke-test" });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function runAs(actor, fn) {
  return withClient(APP_URL, async (client) => {
    await client.query("begin");
    await client.query(
      `select
         set_config('app.user_id', $1, true),
         set_config('app.tenant_id', $2, true),
         set_config('app.access_level', $3, true),
         set_config('app.department_ids', $4, true),
         set_config('app.active_department_id', $5, true),
         set_config('app.membership_id', $6, true)`,
      [
        actor.userId,
        TENANT,
        actor.level,
        `{${actor.departmentId}}`,
        actor.departmentId,
        actor.membershipId,
      ],
    );
    try {
      const result = await fn(client);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    }
  });
}

/** 一次「请求」：新事务 + 重新读取模板与个人授权 */
async function resolveRequest(actor) {
  return runAs(actor, async (client) => {
    const loaded = await loadGrantRules(client, {
      tenantId: TENANT,
      userId: actor.userId,
      level: actor.level,
      membershipId: actor.membershipId,
    });
    const resolved = resolveEffectivePermissions({
      userId: actor.userId,
      level: actor.level,
      activeMembershipId: actor.membershipId,
      activeDepartmentId: actor.departmentId,
      subtreeDepartmentIds: [actor.departmentId],
      templateGrants: loaded.templateGrants,
      userGrants: loaded.userGrants,
      version: loaded.version,
      allowBeyondCeiling: loaded.beyondCeiling,
    });
    return { resolved, version: loaded.version };
  });
}

async function cleanup(owner, userId) {
  if (!userId) {
    return;
  }
  await owner.query("delete from user_permission_grants where user_id = $1", [userId]);
  await owner.query("delete from permission_revisions where user_id = $1", [userId]);
  await owner.query("delete from memberships where user_id = $1", [userId]);
  await owner.query("delete from users where id = $1", [userId]);
}

async function main() {
  if (!TENANT || !DB || !process.env.JXF_OWNER_USER || !process.env.JXF_APP_USER) {
    throw new Error("缺少数据库环境变量，请用 npm run test:permission-revoke 执行");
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
      throw new Error("需要至少一位有效 L1 来执行撤权测试");
    }

    const existing = await owner.query("select id from users where email = 'p35-revoke@local.test'");
    if (existing.rows[0]) {
      await cleanup(owner, existing.rows[0].id);
    }

    const user = await owner.query(
      `insert into users (name, email)
       values ('P35 撤权测试', 'p35-revoke@local.test')
       returning id`,
    );
    const userId = user.rows[0].id;

    const membership = await owner.query(
      `insert into memberships (tenant_id, user_id, department_id, title, access_level)
       values ($1, $2, $3, '测试成员', 'L3')
       returning id`,
      [TENANT, userId, l1.rows[0].department_id],
    );

    return {
      userId,
      membershipId: membership.rows[0].id,
      departmentId: l1.rows[0].department_id,
      l1UserId: l1.rows[0].user_id,
      l1MembershipId: l1.rows[0].membership_id,
    };
  });

  const actorL3 = {
    userId: fixtures.userId,
    level: "L3",
    departmentId: fixtures.departmentId,
    membershipId: fixtures.membershipId,
  };
  const actorL1 = {
    userId: fixtures.l1UserId,
    level: "L1",
    departmentId: fixtures.departmentId,
    membershipId: fixtures.l1MembershipId,
  };
  // 资源属于同部门的另一个人：DEPT 允许，SELF 拒绝
  const peerResource = {
    kind: "crm_account",
    id: "00000000-0000-0000-0000-000000000000",
    departmentId: fixtures.departmentId,
    ownerUserId: fixtures.l1UserId,
  };

  try {
    // 1. 初始：只有模板的 SELF，对他人资源不可写
    const before = await resolveRequest(actorL3);
    check(
      "初始作用域为模板 SELF",
      before.resolved.grants.get("crm:write") === "SELF",
      String(before.resolved.grants.get("crm:write")),
    );
    check(
      "初始不能写他人档案",
      !authorize(before.resolved, "crm:write", peerResource).allowed,
    );

    // 2. 授权：L1 给该成员加一条 DEPT 的个人授权
    await runAs(actorL1, (client) =>
      client.query("select app.save_user_permission_grants($1, $2, $3::jsonb)", [
        fixtures.userId,
        fixtures.departmentId,
        JSON.stringify([{ permissionKey: "crm:write", scope: "DEPT", effect: "allow" }]),
      ]),
    );

    const granted = await resolveRequest(actorL3);
    check(
      "授权后作用域提升为 DEPT",
      granted.resolved.grants.get("crm:write") === "DEPT",
      String(granted.resolved.grants.get("crm:write")),
    );
    check(
      "授权后可以写他人档案",
      authorize(granted.resolved, "crm:write", peerResource).allowed,
    );

    // 3. 撤权：清空个人授权（下一次请求必须立即失去能力）
    await runAs(actorL1, (client) =>
      client.query("select app.clear_user_permission_grants($1)", [fixtures.userId]),
    );

    const revoked = await resolveRequest(actorL3);
    check(
      "撤权后作用域回到 SELF",
      revoked.resolved.grants.get("crm:write") === "SELF",
      String(revoked.resolved.grants.get("crm:write")),
    );
    check(
      "撤权后不能写他人档案",
      !authorize(revoked.resolved, "crm:write", peerResource).allowed,
    );
    check(
      "撤权后权限版本递增（重新读库）",
      revoked.version > granted.version,
      `granted=${granted.version} revoked=${revoked.version}`,
    );

    // 4. 再次授权：同样立即生效，证明双向即时
    await runAs(actorL1, (client) =>
      client.query("select app.save_user_permission_grants($1, $2, $3::jsonb)", [
        fixtures.userId,
        fixtures.departmentId,
        JSON.stringify([{ permissionKey: "crm:write", scope: "DEPT", effect: "allow" }]),
      ]),
    );
    const regranted = await resolveRequest(actorL3);
    check(
      "重新授权后立即恢复 DEPT",
      regranted.resolved.grants.get("crm:write") === "DEPT" &&
        authorize(regranted.resolved, "crm:write", peerResource).allowed,
    );
  } finally {
    await withClient(OWNER_URL, (owner) => cleanup(owner, fixtures.userId));
  }

  console.log(`\n[permission-revoke] passed=${passed} failed=${failed}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
