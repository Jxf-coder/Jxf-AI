/**
 * P1 越权验收（§5.1 十条的可执行版本）——部门模型。
 * 使用真实 PostgreSQL + jxf_app 角色，逐条验证 RLS 在「无身份 / 越权 / 离岗」时 fail-closed。
 *
 * 运行：npm run test:rls
 */
import { randomUUID } from "node:crypto";

import { Client } from "pg";

const TENANT = process.env.RLS_TEST_TENANT ?? "11111111-1111-4111-8111-111111111111";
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
  } else {
    failed += 1;
    console.error(`[FAIL] ${name}${detail ? ` :: ${detail}` : ""}`);
  }
}

async function withClient(url, fn) {
  const client = new Client({ connectionString: url, application_name: "jxf-rls-test" });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function runAs(user, fn) {
  return withClient(APP_URL, async (client) => {
    await client.query("begin");
    await client.query(
      `select
         set_config('app.user_id', $1, true),
         set_config('app.tenant_id', $2, true),
         set_config('app.access_level', $3, true),
         set_config('app.department_ids', $4, true)`,
      [user.userId, TENANT, user.level ?? "", `{${user.departmentIds.join(",")}}`],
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

async function resolveDepartments(userId) {
  return withClient(APP_URL, async (client) => {
    const { rows } = await client.query(
      "select app.user_department_ids($1) as department_ids, app.effective_access_level($1) as level",
      [userId],
    );
    return {
      userId,
      departmentIds: rows[0]?.department_ids ?? [],
      level: rows[0]?.level ?? null,
    };
  });
}

async function expectError(fn, code) {
  try {
    await fn();
    return { ok: false, error: null };
  } catch (error) {
    return { ok: error.code === code, error };
  }
}

async function anonQuery(sql, params = []) {
  return withClient(APP_URL, async (client) => {
    await client.query("begin");
    const result = await client.query(sql, params);
    await client.query("commit");
    return result;
  });
}

async function cleanup(owner) {
  await owner.query("delete from audit_events where tenant_id = $1", [TENANT]);
  // 先删子表：部门级联只覆盖带 department_id 的表，skills 与 ai_employees 必须显式清理
  await owner.query("delete from pipeline_run_gates where tenant_id = $1", [TENANT]);
  await owner.query("delete from automation_tasks where tenant_id = $1", [TENANT]);
  await owner.query("delete from employee_assets where tenant_id = $1", [TENANT]);
  await owner.query("delete from employee_reports where tenant_id = $1", [TENANT]);
  await owner.query("delete from mcp_outbound_approvals where tenant_id = $1", [TENANT]);
  await owner.query("delete from mcp_servers where tenant_id = $1", [TENANT]);
  await owner.query("delete from pipeline_runs where tenant_id = $1", [TENANT]);
  await owner.query("delete from pipelines where tenant_id = $1", [TENANT]);
  await owner.query("delete from skill_versions where tenant_id = $1", [TENANT]);
  await owner.query("delete from skill_packages where tenant_id = $1", [TENANT]);
  await owner.query("delete from skills where tenant_id = $1", [TENANT]);
  await owner.query("delete from ai_employees where tenant_id = $1", [TENANT]);
  await owner.query("delete from department_packs where department_id in (select id from departments where tenant_id = $1)", [TENANT]);
  await owner.query("delete from memberships where tenant_id = $1", [TENANT]);
  await owner.query(
    "delete from departments where tenant_id = $1 and id in (select descendant_id from department_closure where depth >= 2)",
    [TENANT],
  );
  await owner.query(
    "delete from departments where tenant_id = $1 and id in (select descendant_id from department_closure where depth = 1)",
    [TENANT],
  );
  await owner.query("delete from departments where tenant_id = $1", [TENANT]);
  await owner.query("delete from users where email like '%@rls.test'");
}

async function main() {
  if (!DB || !process.env.JXF_OWNER_USER || !process.env.JXF_APP_USER) {
    throw new Error("缺少数据库环境变量，请用 npm run test:rls 执行");
  }

  const fixtures = await withClient(OWNER_URL, async (owner) => {
    await owner.query("begin");
    await cleanup(owner);

    const userRows = await owner.query(
      `insert into users (email, name) values
         ('u1@rls.test', '王五'),
         ('u2@rls.test', '赵六'),
         ('u3@rls.test', '李四'),
         ('u4@rls.test', '已离岗'),
         ('u5@rls.test', '张三')
       returning id, email`,
    );
    const userIds = Object.fromEntries(userRows.rows.map((row) => [row.email, row.id]));

    const root = await owner.query(
      `insert into departments (tenant_id, parent_id, slug, name)
       values ($1, null, 'rls-root', 'RLS 总部') returning id`,
      [TENANT],
    );
    const childA = await owner.query(
      `insert into departments (tenant_id, parent_id, slug, name)
       values ($1, $2, 'rls-child-a', 'RLS 一组') returning id`,
      [TENANT, root.rows[0].id],
    );
    const childB = await owner.query(
      `insert into departments (tenant_id, parent_id, slug, name)
       values ($1, $2, 'rls-child-b', 'RLS 二组') returning id`,
      [TENANT, root.rows[0].id],
    );
    const grandA = await owner.query(
      `insert into departments (tenant_id, parent_id, slug, name)
       values ($1, $2, 'rls-grand-a', 'RLS 华东小组') returning id`,
      [TENANT, childA.rows[0].id],
    );

    const memberships = await owner.query(
      `insert into memberships (tenant_id, user_id, department_id, title, access_level, status, removed_at) values
         ($1, $2, $3, '交付顾问', 'L3', 'active', null),
         ($1, $4, $5, '解决方案工程师', 'L3', 'active', null),
         ($1, $6, $3, '交付经理', 'L2', 'active', null),
         ($1, $7, $3, '顾问', 'L3', 'removed', now()),
         ($1, $8, $9, '创始人', 'L1', 'active', null)
       returning id, user_id, department_id, status`,
      [
        TENANT,
        userIds["u1@rls.test"],
        childA.rows[0].id,
        userIds["u2@rls.test"],
        childB.rows[0].id,
        userIds["u3@rls.test"],
        userIds["u4@rls.test"],
        userIds["u5@rls.test"],
        root.rows[0].id,
      ],
    );

    await owner.query(
      "insert into audit_events (tenant_id, actor_user_id, action) values ($1, $2, 'rls.test')",
      [TENANT, userIds["u5@rls.test"]],
    );

    // 模块三 / 四新增表的依赖数据：技能版本与导入包、AI 员工、产线运行卡点、定时任务、员工资产与汇报
    const skill = await owner.query(
      `insert into skills (tenant_id, key, name, category, origin, status, department_id, created_by)
       values ($1, 'rls-test-skill', 'RLS 测试技能', 'tool', 'tenant', 'active', $2, $3)
       returning id`,
      [TENANT, childA.rows[0].id, userIds["u1@rls.test"]],
    );
    const skillVersion = await owner.query(
      `insert into skill_versions (tenant_id, skill_id, version, status, snapshot, created_by)
       values ($1, $2, 1, 'published', '{"name":"RLS 测试技能"}'::jsonb, $3)
       returning id`,
      [TENANT, skill.rows[0].id, userIds["u1@rls.test"]],
    );
    const skillPackage = await owner.query(
      `insert into skill_packages (tenant_id, skill_id, package_key, package_version, checksum, manifest, imported_by)
       values ($1, $2, 'rls-test-package', 1, $3, '{}'::jsonb, $4)
       returning id`,
      [TENANT, skill.rows[0].id, `sha256:${"a".repeat(64)}`, userIds["u1@rls.test"]],
    );

    const employeeA = await owner.query(
      `insert into ai_employees (tenant_id, slug, name, status, created_by)
       values ($1, 'rls-test-employee-a', 'RLS 测试员工 A', 'draft', $2)
       returning id`,
      [TENANT, userIds["u5@rls.test"]],
    );
    const employeeB = await owner.query(
      `insert into ai_employees (tenant_id, slug, name, status, created_by)
       values ($1, 'rls-test-employee-b', 'RLS 测试员工 B', 'draft', $2)
       returning id`,
      [TENANT, userIds["u5@rls.test"]],
    );

    const pipelineA = await owner.query(
      `insert into pipelines (tenant_id, department_id, name, steps, created_by)
       values ($1, $2, 'RLS 测试产线 A', '[{"title":"步骤一"}]'::jsonb, $3)
       returning id`,
      [TENANT, childA.rows[0].id, userIds["u1@rls.test"]],
    );
    const pipelineB = await owner.query(
      `insert into pipelines (tenant_id, department_id, name, steps, created_by)
       values ($1, $2, 'RLS 测试产线 B', '[{"title":"步骤一"}]'::jsonb, $3)
       returning id`,
      [TENANT, childB.rows[0].id, userIds["u2@rls.test"]],
    );
    const runA = await owner.query(
      `insert into pipeline_runs (pipeline_id, tenant_id, department_id, requested_by)
       values ($1, $2, $3, $4) returning id`,
      [pipelineA.rows[0].id, TENANT, childA.rows[0].id, userIds["u1@rls.test"]],
    );
    const runB = await owner.query(
      `insert into pipeline_runs (pipeline_id, tenant_id, department_id, requested_by)
       values ($1, $2, $3, $4) returning id`,
      [pipelineB.rows[0].id, TENANT, childB.rows[0].id, userIds["u2@rls.test"]],
    );
    const gateA = await owner.query(
      `insert into pipeline_run_gates (tenant_id, department_id, pipeline_run_id, step_index, step_title)
       values ($1, $2, $3, 0, '人工审批') returning id`,
      [TENANT, childA.rows[0].id, runA.rows[0].id],
    );
    const gateB = await owner.query(
      `insert into pipeline_run_gates (tenant_id, department_id, pipeline_run_id, step_index, step_title)
       values ($1, $2, $3, 0, '人工审批') returning id`,
      [TENANT, childB.rows[0].id, runB.rows[0].id],
    );

    const automationTaskA = await owner.query(
      `insert into automation_tasks (tenant_id, department_id, name, employee_id, schedule_interval_minutes, created_by)
       values ($1, $2, 'RLS 定时任务 A', $3, 60, $4) returning id`,
      [TENANT, childA.rows[0].id, employeeA.rows[0].id, userIds["u1@rls.test"]],
    );
    const automationTaskB = await owner.query(
      `insert into automation_tasks (tenant_id, department_id, name, employee_id, schedule_interval_minutes, created_by)
       values ($1, $2, 'RLS 定时任务 B', $3, 60, $4) returning id`,
      [TENANT, childB.rows[0].id, employeeB.rows[0].id, userIds["u2@rls.test"]],
    );

    const assetA = await owner.query(
      `insert into employee_assets (tenant_id, department_id, employee_id, kind, title, status, source_type, created_by)
       values ($1, $2, $3, 'experience', 'RLS 员工资产 A', 'draft', 'manual', $4) returning id`,
      [TENANT, childA.rows[0].id, employeeA.rows[0].id, userIds["u1@rls.test"]],
    );
    const assetB = await owner.query(
      `insert into employee_assets (tenant_id, department_id, employee_id, kind, title, status, source_type, created_by)
       values ($1, $2, $3, 'experience', 'RLS 员工资产 B', 'draft', 'manual', $4) returning id`,
      [TENANT, childB.rows[0].id, employeeB.rows[0].id, userIds["u2@rls.test"]],
    );

    const reportA = await owner.query(
      `insert into employee_reports (tenant_id, department_id, employee_id, period_start, period_end, status, created_by)
       values ($1, $2, $3, '2026-01-01', '2026-01-31', 'draft', $4) returning id`,
      [TENANT, childA.rows[0].id, employeeA.rows[0].id, userIds["u1@rls.test"]],
    );
    const reportB = await owner.query(
      `insert into employee_reports (tenant_id, department_id, employee_id, period_start, period_end, status, created_by)
       values ($1, $2, $3, '2026-01-01', '2026-01-31', 'draft', $4) returning id`,
      [TENANT, childB.rows[0].id, employeeB.rows[0].id, userIds["u2@rls.test"]],
    );

    const outboundServer = await owner.query(
      `insert into mcp_servers (tenant_id, node_key, name, transport, url, created_by)
       values ($1, 'rls-test-server', 'RLS 测试连接器', 'http', 'https://example.invalid/mcp', $2)
       returning id`,
      [TENANT, userIds["u5@rls.test"]],
    );
    const outboundA = await owner.query(
      `insert into mcp_outbound_approvals
         (tenant_id, department_id, employee_id, server_id, tool_name, status, requested_by)
       values ($1, $2, $3, $4, 'rls_tool_a', 'pending', $5) returning id`,
      [TENANT, childA.rows[0].id, employeeA.rows[0].id, outboundServer.rows[0].id, userIds["u1@rls.test"]],
    );
    const outboundB = await owner.query(
      `insert into mcp_outbound_approvals
         (tenant_id, department_id, employee_id, server_id, tool_name, status, requested_by)
       values ($1, $2, $3, $4, 'rls_tool_b', 'pending', $5) returning id`,
      [TENANT, childB.rows[0].id, employeeB.rows[0].id, outboundServer.rows[0].id, userIds["u2@rls.test"]],
    );

    await owner.query("commit");
    return {
      userIds,
      rootId: root.rows[0].id,
      childAId: childA.rows[0].id,
      childBId: childB.rows[0].id,
      grandAId: grandA.rows[0].id,
      membershipOfU1: memberships.rows.find((row) => row.user_id === userIds["u1@rls.test"]).id,
      membershipOfU2: memberships.rows.find((row) => row.user_id === userIds["u2@rls.test"]).id,
      membershipOfU3: memberships.rows.find((row) => row.user_id === userIds["u3@rls.test"]).id,
      membershipOfU4: memberships.rows.find((row) => row.user_id === userIds["u4@rls.test"]).id,
      membershipOfU5: memberships.rows.find((row) => row.user_id === userIds["u5@rls.test"]).id,
      skillId: skill.rows[0].id,
      skillVersionId: skillVersion.rows[0].id,
      skillPackageId: skillPackage.rows[0].id,
      runAId: runA.rows[0].id,
      gateAId: gateA.rows[0].id,
      gateBId: gateB.rows[0].id,
      automationTaskAId: automationTaskA.rows[0].id,
      automationTaskBId: automationTaskB.rows[0].id,
      assetAId: assetA.rows[0].id,
      assetBId: assetB.rows[0].id,
      outboundServerId: outboundServer.rows[0].id,
      outboundApprovalAId: outboundA.rows[0].id,
      outboundApprovalBId: outboundB.rows[0].id,
      employeeAId: employeeA.rows[0].id,
      reportAId: reportA.rows[0].id,
      reportBId: reportB.rows[0].id,
    };
  });

  const seatAUser = await resolveDepartments(fixtures.userIds["u1@rls.test"]);
  const seatBUser = await resolveDepartments(fixtures.userIds["u2@rls.test"]);
  const leadUser = await resolveDepartments(fixtures.userIds["u3@rls.test"]);
  const removedUser = await resolveDepartments(fixtures.userIds["u4@rls.test"]);
  const ownerUser = await resolveDepartments(fixtures.userIds["u5@rls.test"]);

  // 1. L3 读兄弟部门 → 0 行
  const sibling = await runAs(seatAUser, (client) =>
    client.query("select id from departments where id = $1", [fixtures.childBId]),
  );
  check("L3 读兄弟部门", sibling.rowCount === 0, `rowCount=${sibling.rowCount}`);

  // 2. L2 读自身与下级小组 → 2 行
  const descendants = await runAs(leadUser, (client) =>
    client.query("select id from departments where id = any($1::uuid[])", [
      [fixtures.childAId, fixtures.grandAId],
    ]),
  );
  check("L2 读自身部门与下级小组", descendants.rowCount === 2, `rowCount=${descendants.rowCount}`);

  // 3. L3 读父部门 → 0 行
  const parent = await runAs(seatAUser, (client) =>
    client.query("select id from departments where id = $1", [fixtures.rootId]),
  );
  check("L3 读父部门", parent.rowCount === 0, `rowCount=${parent.rowCount}`);

  // 4. 成员可见性：L3 读不到兄弟部门成员
  const foreignMember = await runAs(seatBUser, (client) =>
    client.query("select id from memberships where department_id = $1", [fixtures.childAId]),
  );
  check("L3 读兄弟部门成员", foreignMember.rowCount === 0, `rowCount=${foreignMember.rowCount}`);

  // 5. 已离岗 → department_ids 为空且读 0 行
  check("离岗用户 department_ids 为空", removedUser.departmentIds.length === 0, JSON.stringify(removedUser));
  const removedRead = await runAs(removedUser, (client) => client.query("select id from departments"));
  check("离岗用户读部门", removedRead.rowCount === 0, `rowCount=${removedRead.rowCount}`);

  // 6. L3 读审计 → 0 行；L1 可见
  const l3Audit = await runAs(seatAUser, (client) => client.query("select id from audit_events"));
  check("L3 读 audit_events", l3Audit.rowCount === 0, `rowCount=${l3Audit.rowCount}`);
  const l1Audit = await runAs(ownerUser, (client) => client.query("select id from audit_events"));
  check("L1 读 audit_events", l1Audit.rowCount > 0, `rowCount=${l1Audit.rowCount}`);

  // 7. 显式传他人 department_id（IDOR）→ 0 行
  const idor = await runAs(seatAUser, (client) =>
    client.query("select id from departments where id = any($1::uuid[])", [
      [fixtures.childBId, fixtures.rootId],
    ]),
  );
  check("IDOR 显式传入他人 department_id", idor.rowCount === 0, `rowCount=${idor.rowCount}`);

  // 8. 未注入任何身份 → 0 行
  const anon = await withClient(APP_URL, async (client) => {
    await client.query("begin");
    const result = await client.query("select id from departments where tenant_id = $1", [TENANT]);
    await client.query("commit");
    return result;
  });
  check("未注入身份读取", anon.rowCount === 0, `rowCount=${anon.rowCount}`);

  // 8.1 users 行级安全：匿名清空、L3 只见本部门、L3 不能改他人
  const anonUsers = await withClient(APP_URL, async (client) => {
    await client.query("begin");
    const result = await client.query("select count(*)::int as n from users");
    await client.query("commit");
    return result.rows[0].n;
  });
  check("未注入身份读取 users", anonUsers === 0, `n=${anonUsers}`);

  const l3Users = await runAs(seatAUser, (client) =>
    client.query("select email from users where email like '%@rls.test'"),
  );
  check("L3 只看到本部门成员", l3Users.rowCount === 2, `rowCount=${l3Users.rowCount}`);

  const l1Users = await runAs(ownerUser, (client) =>
    client.query("select email from users where email like '%@rls.test'"),
  );
  check("L1 看到全部人员", l1Users.rowCount === 5, `rowCount=${l1Users.rowCount}`);

  const l3UpdateOther = await runAs(seatAUser, (client) =>
    client.query("update users set name = name where email = $1", ["u2@rls.test"]),
  );
  check("L3 不能改他人资料", l3UpdateOther.rowCount === 0, `rowCount=${l3UpdateOther.rowCount}`);

  const l3UpdateSelf = await runAs(seatAUser, (client) =>
    client.query("update users set name = name where email = $1", ["u1@rls.test"]),
  );
  check("L3 可改本人资料", l3UpdateSelf.rowCount === 1, `rowCount=${l3UpdateSelf.rowCount}`);

  const statusProbe = await withClient(APP_URL, (client) =>
    client.query("select app.user_status($1) as status", [fixtures.userIds["u1@rls.test"]]),
  );
  check(
    "无上下文可查账号状态",
    statusProbe.rows[0]?.status === "active",
    `status=${statusProbe.rows[0]?.status ?? "-"}`,
  );

  // 9. L3 越权写入 → RLS 拒绝（42501）
  const deniedWrite = await expectError(
    () =>
      runAs(seatAUser, (client) =>
        client.query(
          `insert into departments (tenant_id, parent_id, slug, name)
           values ($1, $2, 'rls-illegal', 'Illegal')`,
          [TENANT, fixtures.childAId],
        ),
      ),
    "42501",
  );
  check("L3 越权创建部门被拒绝", deniedWrite.ok, deniedWrite.error ? `code=${deniedWrite.error.code}` : "未报错");

  // 10. L1 可在可读子树内创建部门（在 childA 下建小组）
  const createdDepartmentId = randomUUID();
  await runAs(ownerUser, (client) =>
    client.query(
      `insert into departments (id, tenant_id, parent_id, slug, name)
       values ($1, $2, $3, 'rls-l1-created', 'L1 Created')`,
      [createdDepartmentId, TENANT, fixtures.childAId],
    ),
  );
  const createdDepartment = await withClient(OWNER_URL, (client) =>
    client.query("select id from departments where id = $1", [createdDepartmentId]),
  );
  check("L1 在子树内创建部门", createdDepartment.rowCount === 1, `rowCount=${createdDepartment.rowCount}`);

  // 11. 删除最后一个 L1 → 事务回滚
  const lastL1 = await expectError(
    () => runAs(ownerUser, (client) => client.query("select app.remove_membership($1)", [fixtures.membershipOfU5])),
    "23514",
  );
  check("删除最后一个 L1 被拒绝", lastL1.ok, lastL1.error ? `code=${lastL1.error.code}` : "未报错");

  // 12. 005 move_membership：仅 L1，且源 / 目标部门都要在可读子树内
  const moveByL3 = await expectError(
    () =>
      runAs(seatAUser, (client) =>
        client.query("select app.move_membership($1, $2)", [fixtures.membershipOfU1, fixtures.childBId]),
      ),
    "42501",
  );
  check("005 L3 调用 move_membership 被拒绝", moveByL3.ok, moveByL3.error ? `code=${moveByL3.error.code}` : "未报错");

  await runAs(ownerUser, (client) =>
    client.query("select app.move_membership($1, $2)", [fixtures.membershipOfU2, fixtures.childAId]),
  );
  const moved = await withClient(OWNER_URL, (client) =>
    client.query("select department_id from memberships where id = $1", [fixtures.membershipOfU2]),
  );
  check(
    "005 L1 换部门生效",
    moved.rows[0]?.department_id === fixtures.childAId,
    `department_id=${moved.rows[0]?.department_id}`,
  );

  const moveMissing = await expectError(
    () =>
      runAs(ownerUser, (client) =>
        client.query("select app.move_membership($1, $2)", [randomUUID(), fixtures.childAId]),
      ),
    "P0002",
  );
  check("005 不存在的任用被拒绝", moveMissing.ok, moveMissing.error ? `code=${moveMissing.error.code}` : "未报错");

  // 13. 006 restore_membership：仅 L1，且不产生物理删除
  const restoreByL3 = await expectError(
    () => runAs(seatAUser, (client) => client.query("select app.restore_membership($1)", [fixtures.membershipOfU4])),
    "42501",
  );
  check("006 L3 调用 restore_membership 被拒绝", restoreByL3.ok, restoreByL3.error ? `code=${restoreByL3.error.code}` : "未报错");

  await runAs(ownerUser, (client) =>
    client.query("select app.restore_membership($1)", [fixtures.membershipOfU4]),
  );
  const restored = await withClient(OWNER_URL, (client) =>
    client.query("select status, removed_at from memberships where id = $1", [fixtures.membershipOfU4]),
  );
  check(
    "006 L1 恢复已停用任用",
    restored.rows[0]?.status === "active" && restored.rows[0]?.removed_at === null,
    JSON.stringify(restored.rows[0]),
  );

  const restoreAgain = await expectError(
    () => runAs(ownerUser, (client) => client.query("select app.restore_membership($1)", [fixtures.membershipOfU4])),
    "P0002",
  );
  check("006 重复恢复被拒绝", restoreAgain.ok, restoreAgain.error ? `code=${restoreAgain.error.code}` : "未报错");

  // 14. 007 membership_blockers：仅 L1；M2 / M3 表未建时计数为 0
  const blockersByL3 = await expectError(
    () => runAs(seatAUser, (client) => client.query("select app.membership_blockers($1)", [fixtures.membershipOfU2])),
    "42501",
  );
  check("007 L3 调用 membership_blockers 被拒绝", blockersByL3.ok, blockersByL3.error ? `code=${blockersByL3.error.code}` : "未报错");

  const blockers = await runAs(ownerUser, (client) =>
    client.query("select app.membership_blockers($1) as blockers", [fixtures.membershipOfU2]),
  );
  const blockersValue = blockers.rows[0]?.blockers ?? {};
  check(
    "007 L1 拿到阻塞项计数",
    blockersValue.open_work === 0 && blockersValue.assets === 0,
    JSON.stringify(blockersValue),
  );

  const blockersMissing = await expectError(
    () => runAs(ownerUser, (client) => client.query("select app.membership_blockers($1)", [randomUUID()])),
    "P0002",
  );
  check("007 不存在的任用被拒绝", blockersMissing.ok, blockersMissing.error ? `code=${blockersMissing.error.code}` : "未报错");

  // 15. 008 update_membership_profile：L3 只读 / L2 仅下级 L3 / 部门与等级仅 L1
  const titleByL3 = await expectError(
    () =>
      runAs(seatAUser, (client) =>
        client.query("select app.update_membership_profile($1, $2, null, null)", [
          fixtures.membershipOfU1,
          "自助改名",
        ]),
      ),
    "42501",
  );
  check("008 L3 改岗位被拒绝", titleByL3.ok, titleByL3.error ? `code=${titleByL3.error.code}` : "未报错");

  await runAs(leadUser, (client) =>
    client.query("select app.update_membership_profile($1, $2, null, null)", [
      fixtures.membershipOfU1,
      "高级交付顾问",
    ]),
  );
  const titleUpdated = await withClient(OWNER_URL, (client) =>
    client.query("select title from memberships where id = $1", [fixtures.membershipOfU1]),
  );
  check(
    "008 L2 可改下级 L3 岗位",
    titleUpdated.rows[0]?.title === "高级交付顾问",
    `title=${titleUpdated.rows[0]?.title}`,
  );

  const selfTitleByL2 = await expectError(
    () =>
      runAs(leadUser, (client) =>
        client.query("select app.update_membership_profile($1, $2, null, null)", [
          fixtures.membershipOfU3,
          "自己改自己",
        ]),
      ),
    "42501",
  );
  check("008 L2 改本人岗位被拒绝", selfTitleByL2.ok, selfTitleByL2.error ? `code=${selfTitleByL2.error.code}` : "无 membership");

  const departmentByL2 = await expectError(
    () =>
      runAs(leadUser, (client) =>
        client.query("select app.update_membership_profile($1, null, $2, null)", [
          fixtures.membershipOfU1,
          fixtures.childBId,
        ]),
      ),
    "42501",
  );
  check("008 L2 改部门被拒绝", departmentByL2.ok, departmentByL2.error ? `code=${departmentByL2.error.code}` : "未报错");

  const invalidLevel = await expectError(
    () =>
      runAs(ownerUser, (client) =>
        client.query("select app.update_membership_profile($1, null, null, $2)", [
          fixtures.membershipOfU2,
          "L9",
        ]),
      ),
    "22023",
  );
  check("008 非法等级被拒绝", invalidLevel.ok, invalidLevel.error ? `code=${invalidLevel.error.code}` : "未报错");

  const demoteLastL1 = await expectError(
    () =>
      runAs(ownerUser, (client) =>
        client.query("select app.update_membership_profile($1, null, null, 'L2')", [fixtures.membershipOfU5]),
      ),
    "23514",
  );
  check("008 最后一位 L1 降级被拒绝", demoteLastL1.ok, demoteLastL1.error ? `code=${demoteLastL1.error.code}` : "未报错");

  // 16. 新增表 RLS：技能版本 / 导入包 / 产线卡点 / 定时任务 / 员工资产与汇报
  const skillVersionRead = await runAs(seatAUser, (client) =>
    client.query("select id from skill_versions where id = $1", [fixtures.skillVersionId]),
  );
  check("L3 读本租户技能版本", skillVersionRead.rowCount === 1, `rowCount=${skillVersionRead.rowCount}`);

  const skillVersionAnon = await anonQuery("select id from skill_versions where id = $1", [fixtures.skillVersionId]);
  check("未注入身份读取 skill_versions", skillVersionAnon.rowCount === 0, `rowCount=${skillVersionAnon.rowCount}`);

  const skillVersionDenied = await expectError(
    () =>
      runAs(seatAUser, (client) =>
        client.query(
          `insert into skill_versions (tenant_id, skill_id, version, status, created_by)
           values ($1, $2, 2, 'draft', $3)`,
          [TENANT, fixtures.skillId, fixtures.userIds["u2@rls.test"]],
        ),
      ),
    "42501",
  );
  check(
    "L3 伪造创建人写入 skill_versions 被拒绝",
    skillVersionDenied.ok,
    skillVersionDenied.error ? `code=${skillVersionDenied.error.code}` : "未报错",
  );

  const skillPackageRead = await runAs(seatAUser, (client) =>
    client.query("select id from skill_packages where id = $1", [fixtures.skillPackageId]),
  );
  check("L3 读本租户导入包", skillPackageRead.rowCount === 1, `rowCount=${skillPackageRead.rowCount}`);

  const skillPackageAnon = await anonQuery("select id from skill_packages where id = $1", [fixtures.skillPackageId]);
  check("未注入身份读取 skill_packages", skillPackageAnon.rowCount === 0, `rowCount=${skillPackageAnon.rowCount}`);

  const skillPackageDenied = await expectError(
    () =>
      runAs(seatAUser, (client) =>
        client.query(
          `insert into skill_packages (tenant_id, package_key, checksum, imported_by)
           values ($1, 'rls-test-package-2', $2, $3)`,
          [TENANT, `sha256:${"b".repeat(64)}`, fixtures.userIds["u2@rls.test"]],
        ),
      ),
    "42501",
  );
  check(
    "L3 伪造导入人写入 skill_packages 被拒绝",
    skillPackageDenied.ok,
    skillPackageDenied.error ? `code=${skillPackageDenied.error.code}` : "未报错",
  );

  const gateReadOwn = await runAs(seatAUser, (client) =>
    client.query("select id from pipeline_run_gates where id = $1", [fixtures.gateAId]),
  );
  check("L3 读本部门产线卡点", gateReadOwn.rowCount === 1, `rowCount=${gateReadOwn.rowCount}`);

  const gateReadSibling = await runAs(seatAUser, (client) =>
    client.query("select id from pipeline_run_gates where id = $1", [fixtures.gateBId]),
  );
  check("L3 读兄弟部门产线卡点", gateReadSibling.rowCount === 0, `rowCount=${gateReadSibling.rowCount}`);

  const gateAnon = await anonQuery("select id from pipeline_run_gates where id = $1", [fixtures.gateAId]);
  check("未注入身份读取 pipeline_run_gates", gateAnon.rowCount === 0, `rowCount=${gateAnon.rowCount}`);

  const gateUpdateSibling = await runAs(seatAUser, (client) =>
    client.query("update pipeline_run_gates set note = '越权修改' where id = $1", [fixtures.gateBId]),
  );
  check("L3 不能修改兄弟部门产线卡点", gateUpdateSibling.rowCount === 0, `rowCount=${gateUpdateSibling.rowCount}`);

  const gateInsertDenied = await expectError(
    () =>
      runAs(seatAUser, (client) =>
        client.query(
          `insert into pipeline_run_gates (tenant_id, department_id, pipeline_run_id, step_index, step_title)
           values ($1, $2, $3, 1, '越权卡点')`,
          [TENANT, fixtures.childBId, fixtures.runAId],
        ),
      ),
    "42501",
  );
  check("L3 越权写入产线卡点被拒绝", gateInsertDenied.ok, gateInsertDenied.error ? `code=${gateInsertDenied.error.code}` : "未报错");

  const taskReadOwn = await runAs(seatAUser, (client) =>
    client.query("select id from automation_tasks where id = $1", [fixtures.automationTaskAId]),
  );
  check("L3 读本部门定时任务", taskReadOwn.rowCount === 1, `rowCount=${taskReadOwn.rowCount}`);

  const taskReadSibling = await runAs(seatAUser, (client) =>
    client.query("select id from automation_tasks where id = $1", [fixtures.automationTaskBId]),
  );
  check("L3 读兄弟部门定时任务", taskReadSibling.rowCount === 0, `rowCount=${taskReadSibling.rowCount}`);

  const taskAnon = await anonQuery("select id from automation_tasks where id = $1", [fixtures.automationTaskAId]);
  check("未注入身份读取 automation_tasks", taskAnon.rowCount === 0, `rowCount=${taskAnon.rowCount}`);

  const taskInsertDenied = await expectError(
    () =>
      runAs(seatAUser, (client) =>
        client.query(
          `insert into automation_tasks (tenant_id, department_id, name, employee_id, schedule_interval_minutes, created_by)
           values ($1, $2, 'RLS 越权任务', $3, 60, $4)`,
          [TENANT, fixtures.childBId, fixtures.employeeAId, fixtures.userIds["u1@rls.test"]],
        ),
      ),
    "42501",
  );
  check("L3 越权创建定时任务被拒绝", taskInsertDenied.ok, taskInsertDenied.error ? `code=${taskInsertDenied.error.code}` : "未报错");

  const assetReadOwn = await runAs(seatAUser, (client) =>
    client.query("select id from employee_assets where id = $1", [fixtures.assetAId]),
  );
  check("L3 读本部门员工资产", assetReadOwn.rowCount === 1, `rowCount=${assetReadOwn.rowCount}`);

  const assetReadSibling = await runAs(seatAUser, (client) =>
    client.query("select id from employee_assets where id = $1", [fixtures.assetBId]),
  );
  check("L3 读兄弟部门员工资产", assetReadSibling.rowCount === 0, `rowCount=${assetReadSibling.rowCount}`);

  const assetAnon = await anonQuery("select id from employee_assets where id = $1", [fixtures.assetAId]);
  check("未注入身份读取 employee_assets", assetAnon.rowCount === 0, `rowCount=${assetAnon.rowCount}`);

  const assetActiveDenied = await expectError(
    () =>
      runAs(seatAUser, (client) =>
        client.query(
          `insert into employee_assets (tenant_id, department_id, employee_id, kind, title, status, source_type, created_by)
           values ($1, $2, $3, 'experience', 'RLS 直接转正资产', 'active', 'manual', $4)`,
          [TENANT, fixtures.childAId, fixtures.employeeAId, fixtures.userIds["u1@rls.test"]],
        ),
      ),
    "42501",
  );
  check(
    "L3 直接写入 active 员工资产被拒绝",
    assetActiveDenied.ok,
    assetActiveDenied.error ? `code=${assetActiveDenied.error.code}` : "未报错",
  );

  const reportReadOwn = await runAs(seatAUser, (client) =>
    client.query("select id from employee_reports where id = $1", [fixtures.reportAId]),
  );
  check("L3 读本部门员工汇报", reportReadOwn.rowCount === 1, `rowCount=${reportReadOwn.rowCount}`);

  const reportReadSibling = await runAs(seatAUser, (client) =>
    client.query("select id from employee_reports where id = $1", [fixtures.reportBId]),
  );
  check("L3 读兄弟部门员工汇报", reportReadSibling.rowCount === 0, `rowCount=${reportReadSibling.rowCount}`);

  const reportAnon = await anonQuery("select id from employee_reports where id = $1", [fixtures.reportAId]);
  check("未注入身份读取 employee_reports", reportAnon.rowCount === 0, `rowCount=${reportAnon.rowCount}`);

  const reportInsertDenied = await expectError(
    () =>
      runAs(seatAUser, (client) =>
        client.query(
          `insert into employee_reports (tenant_id, department_id, employee_id, period_start, period_end, status, created_by)
           values ($1, $2, $3, '2026-02-01', '2026-02-28', 'draft', $4)`,
          [TENANT, fixtures.childBId, fixtures.employeeBId, fixtures.userIds["u1@rls.test"]],
        ),
      ),
    "42501",
  );
  check(
    "L3 越权创建员工汇报被拒绝",
    reportInsertDenied.ok,
    reportInsertDenied.error ? `code=${reportInsertDenied.error.code}` : "未报错",
  );

  const outboundReadOwn = await runAs(seatAUser, (client) =>
    client.query("select id from mcp_outbound_approvals where id = $1", [fixtures.outboundApprovalAId]),
  );
  check("L3 读本部门出站授权", outboundReadOwn.rowCount === 1, `rowCount=${outboundReadOwn.rowCount}`);

  const outboundReadSibling = await runAs(seatAUser, (client) =>
    client.query("select id from mcp_outbound_approvals where id = $1", [fixtures.outboundApprovalBId]),
  );
  check(
    "L3 读兄弟部门出站授权",
    outboundReadSibling.rowCount === 0,
    `rowCount=${outboundReadSibling.rowCount}`,
  );

  const outboundAnon = await anonQuery("select id from mcp_outbound_approvals where id = $1", [
    fixtures.outboundApprovalAId,
  ]);
  check(
    "未注入身份读取 mcp_outbound_approvals",
    outboundAnon.rowCount === 0,
    `rowCount=${outboundAnon.rowCount}`,
  );

  const outboundDecideByL3 = await runAs(seatAUser, (client) =>
    client.query("update mcp_outbound_approvals set status = 'approved' where id = $1", [
      fixtures.outboundApprovalAId,
    ]),
  );
  check(
    "L3 不能裁决出站授权",
    outboundDecideByL3.rowCount === 0,
    `rowCount=${outboundDecideByL3.rowCount}`,
  );

  const outboundInsertDenied = await expectError(
    () =>
      runAs(seatAUser, (client) =>
        client.query(
          `insert into mcp_outbound_approvals
             (tenant_id, department_id, employee_id, server_id, tool_name, status, requested_by)
           values ($1, $2, $3, $4, 'rls_tool_c', 'pending', $5)`,
          [
            TENANT,
            fixtures.childAId,
            fixtures.employeeAId,
            fixtures.outboundServerId,
            fixtures.userIds["u1@rls.test"],
          ],
        ),
      ),
    "42501",
  );
  check(
    "L3 越权创建出站授权被拒绝",
    outboundInsertDenied.ok,
    outboundInsertDenied.error ? `code=${outboundInsertDenied.error.code}` : "未报错",
  );

  // 17. L1 移除 L3 任用 → 成功，且对方立即失效
  await runAs(ownerUser, (client) =>
    client.query("select app.remove_membership($1)", [fixtures.membershipOfU1]),
  );
  const seatAAfterRemoval = await resolveDepartments(fixtures.userIds["u1@rls.test"]);
  check(
    "移除 L3 后 department_ids 为空",
    seatAAfterRemoval.departmentIds.length === 0,
    JSON.stringify(seatAAfterRemoval),
  );

  // 18. L1 删除子树内子部门 → 成功；根节点不可删除 → 0 行
  const deletedChild = await runAs(ownerUser, (client) =>
    client.query("delete from departments where id = $1", [fixtures.grandAId]),
  );
  check("L1 删除子树内子部门", deletedChild.rowCount === 1, `rowCount=${deletedChild.rowCount}`);

  const deleteRoot = await runAs(ownerUser, (client) =>
    client.query("delete from departments where id = $1", [fixtures.rootId]),
  );
  check("根节点不可删除", deleteRoot.rowCount === 0, `rowCount=${deleteRoot.rowCount}`);

  const renameRoot = await runAs(ownerUser, (client) =>
    client.query("update departments set name = 'Renamed' where id = $1", [fixtures.rootId]),
  );
  check("根节点不可改名", renameRoot.rowCount === 0, `rowCount=${renameRoot.rowCount}`);

  // 19. 连接角色本身无特权
  const roleInfo = await withClient(APP_URL, (client) =>
    client.query(
      "select current_user as name, (select rolsuper from pg_roles where rolname = current_user) as is_super, (select rolbypassrls from pg_roles where rolname = current_user) as bypass_rls",
    ),
  );
  const info = roleInfo.rows[0];
  check(
    "应用连接为 jxf_app 且非 superuser / 非 bypassrls",
    info.name === process.env.JXF_APP_USER && info.is_super === false && info.bypass_rls === false,
    JSON.stringify(info),
  );

  if (process.env.KEEP_RLS_FIXTURES !== "1") {
    await withClient(OWNER_URL, cleanup);
  }

  console.log(`\n[RLS] passed=${passed} failed=${failed}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch(async (error) => {
  console.error(JSON.stringify({ level: "error", msg: "rls_test_failed", error: String(error) }));
  process.exit(1);
});
