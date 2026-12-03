/**
 * 团队模块验收（迁移 + 领域层）：组织关系与工作交接。
 *
 * 覆盖：部门/上级/值班/交接策略维护、自指与成环拒绝、同部门交接、
 *       非法目标拒绝、待审批/驳回/批准、never 直接建子项、团队树可见性、审计。
 *
 * 运行：npm run test:team-handoff
 */
import { Client } from "pg";

import { withUserContext } from "../src/lib/db/user-context.ts";
import {
  getAiEmployeeOrganization,
  listTeamTree,
  updateAiEmployeeOrganization,
} from "../src/lib/team/org.ts";
import {
  decideHandoff,
  listHandoffCandidates,
  requestHandoff,
} from "../src/lib/team/delegation.ts";

const TENANT = process.env.JXF_TENANT_ID;
const HOST = process.env.SEED_DB_HOST ?? "127.0.0.1";
const PORT = process.env.SEED_DB_PORT ?? process.env.POSTGRES_PORT ?? "5432";
const DB = process.env.POSTGRES_DB;
const OWNER_URL = `postgresql://${process.env.JXF_OWNER_USER}:${process.env.JXF_OWNER_PASSWORD}@${HOST}:${PORT}/${DB}`;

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

async function loadActor(client, level) {
  const { rows } = await client.query(
    `select m.user_id, m.id as membership_id, m.department_id, d.name as department_name, m.access_level
       from memberships m
       join departments d on d.id = m.department_id
      where m.tenant_id = $1 and m.status = 'active' and m.access_level = $2
      order by m.created_at
      limit 1`,
    [TENANT, level],
  );
  return rows[0] ?? null;
}

async function buildContext(client, actor) {
  const version = await client.query("select app.user_permission_version($1) as version", [
    actor.user_id,
  ]);
  // 与生产一致：L1 的 RLS 根是全租户部门，L2/L3 只有当前部门
  const departmentIds =
    actor.access_level === "L1"
      ? (
          await client.query("select id from departments where tenant_id = $1", [TENANT])
        ).rows.map((row) => row.id)
      : [actor.department_id];
  return {
    userId: actor.user_id,
    tenantId: TENANT,
    activeMembership: {
      id: actor.membership_id,
      departmentId: actor.department_id,
      departmentName: actor.department_name,
      level: actor.access_level,
      title: "",
    },
    activeMemberships: [],
    activeMembershipId: actor.membership_id,
    activeDepartmentId: actor.department_id,
    activeDepartmentName: actor.department_name,
    membershipDepartmentIds: [actor.department_id],
    departmentIds,
    subtreeDepartmentIds: departmentIds,
    accessLevel: actor.access_level,
    permissionVersion: Number(version.rows[0]?.version ?? 0),
  };
}

async function main() {
  if (!TENANT || !DB || !process.env.JXF_OWNER_USER) {
    throw new Error("缺少数据库环境变量，请用 npm run test:team-handoff 执行");
  }

  const owner = new Client({ connectionString: OWNER_URL, application_name: "jxf-team-test" });
  await owner.connect();

  const l1Actor = await loadActor(owner, "L1");
  const l2Actor = await loadActor(owner, "L2");
  if (!l1Actor) {
    throw new Error("需要至少一位有效 L1");
  }

  const stamp = Date.now();
  const employeeIds = [];
  const workItemIds = [];
  const runIds = [];

  const workDeptId = l2Actor?.department_id ?? l1Actor.department_id;

  try {
    const employees = {};
    for (const [key, name] of [
      ["manager", "团队测试主管"],
      ["source", "团队测试来源"],
      ["sub", "团队测试下级"],
      ["peer", "团队测试平级"],
      ["other", "团队测试跨部门"],
    ]) {
      const row = await owner.query(
        `insert into ai_employees (tenant_id, slug, name, status, created_by)
         values ($1, $2, $3, 'active', $4) returning id`,
        [TENANT, `team-${key}-${stamp}`, `${name} ${stamp}`, l1Actor.user_id],
      );
      employees[key] = row.rows[0].id;
      employeeIds.push(employees[key]);
    }

    // 可见性：来源与目标都必须被当前账号看到
    for (const employeeId of employeeIds) {
      for (const departmentId of new Set([l1Actor.department_id, workDeptId])) {
        await owner.query(
          `insert into ai_employee_grants (tenant_id, ai_employee_id, department_id, capability, created_by)
           values ($1, $2, $3, 'use', $4)`,
          [TENANT, employeeId, departmentId, l1Actor.user_id],
        );
      }
    }

    const l1 = await buildContext(owner, l1Actor);

    // 1. 组织关系
    await updateAiEmployeeOrganization(l1, employees.source, {
      departmentId: workDeptId,
      managerEmployeeId: employees.manager,
      dutyWindow: { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" },
      reviewPolicy: { handoff: "always", minChars: 10 },
    });
    await updateAiEmployeeOrganization(l1, employees.sub, {
      departmentId: workDeptId,
      managerEmployeeId: employees.source,
    });
    await updateAiEmployeeOrganization(l1, employees.peer, {
      departmentId: workDeptId,
      managerEmployeeId: employees.manager,
    });
    await updateAiEmployeeOrganization(l1, employees.other, {
      departmentId: l1Actor.department_id,
      managerEmployeeId: employees.source,
    });

    const org = await getAiEmployeeOrganization(l1, employees.source);
    check(
      "组织关系已保存",
      org?.departmentId === workDeptId &&
        org?.managerEmployeeId === employees.manager &&
        org?.dutyWindow.days.length === 5 &&
        org?.reviewPolicy.handoff === "always",
      JSON.stringify(org),
    );

    const selfManager = await updateAiEmployeeOrganization(l1, employees.source, {
      managerEmployeeId: employees.source,
    }).then(() => false).catch(() => true);
    check("不能把自己设置为上级", selfManager);

    const cycle = await updateAiEmployeeOrganization(l1, employees.source, {
      managerEmployeeId: employees.sub,
    }).then(() => false).catch(() => true);
    check("不能把下级设置为上级（成环）", cycle);

    const invalidWindow = await updateAiEmployeeOrganization(l1, employees.source, {
      dutyWindow: { days: [1], start: "09:00" },
    }).then(() => false).catch(() => true);
    check("值班时段必须成对填写", invalidWindow);

    // 2. 来源工作项
    const sourceItem = await owner.query(
      `insert into work_items
         (tenant_id, department_id, title, brief, input, ai_employee_id, assigned_by, reviewer_id, status, deliverable)
       values ($1, $2, $3, $4, '{"tier":"deep","review":{"mode":"manual","minChars":120}}'::jsonb,
               $5, $6, $6, 'done', $7::jsonb)
       returning id`,
      [
        TENANT,
        workDeptId,
        `团队交接来源 ${stamp}`,
        "完成客户背景调查并输出结论。",
        employees.source,
        l1Actor.user_id,
        JSON.stringify({ text: "已完成客户背景调查，结论与证据见附件，下一步建议进入报价准备。" }),
      ],
    );
    const sourceItemId = sourceItem.rows[0].id;
    workItemIds.push(sourceItemId);

    // 3. 候选：直属下级 + 同上级平级，跨部门排除
    const candidates = await listHandoffCandidates(l1, sourceItemId);
    check(
      "候选包含直属下级",
      candidates.some((item) => item.id === employees.sub && item.relation === "subordinate"),
      JSON.stringify(candidates),
    );
    check(
      "候选包含同上级平级",
      candidates.some((item) => item.id === employees.peer && item.relation === "peer"),
      JSON.stringify(candidates),
    );
    check(
      "候选排除跨部门员工",
      !candidates.some((item) => item.id === employees.other),
      JSON.stringify(candidates),
    );

    const crossDept = await requestHandoff(l1, sourceItemId, employees.other, "交给跨部门")
      .then(() => false)
      .catch(() => true);
    check("跨部门交接被拒绝", crossDept);

    // 4. always：待审批 → 驳回 → 再次发起 → 批准
    const pending = await requestHandoff(l1, sourceItemId, employees.sub, "请继续准备报价");
    check("always 策略进入待审批", pending.status === "pending" && pending.workItemId === null);

    const pendingRow = await owner.query(
      "select handoff_status, handoff_target_employee_id from work_items where id = $1",
      [sourceItemId],
    );
    check(
      "来源工作项标记待审批",
      pendingRow.rows[0]?.handoff_status === "pending" &&
        pendingRow.rows[0]?.handoff_target_employee_id === employees.sub,
      JSON.stringify(pendingRow.rows[0]),
    );

    const rejected = await decideHandoff(l1, sourceItemId, "reject", "先不交接");
    check("交接可驳回", rejected.status === "rejected");
    const rejectedRow = await owner.query(
      "select handoff_status from work_items where id = $1",
      [sourceItemId],
    );
    check("驳回后状态为 rejected", rejectedRow.rows[0]?.handoff_status === "rejected");

    const pendingAgain = await requestHandoff(l1, sourceItemId, employees.sub, "重新交接");
    check("驳回后可再次发起", pendingAgain.status === "pending");

    const approved = await decideHandoff(l1, sourceItemId, "approve", "同意交接");
    check(
      "批准后生成子工作项并入队",
      approved.status === "approved" && Boolean(approved.workItemId) && Boolean(approved.runId),
      JSON.stringify(approved),
    );
    if (approved.workItemId) {
      workItemIds.push(approved.workItemId);
    }
    if (approved.runId) {
      runIds.push(approved.runId);
    }

    const child = await owner.query(
      `select parent_work_item_id, origin, ai_employee_id, department_id, status, current_run_id,
              input->>'tier' as tier
         from work_items where id = $1`,
      [approved.workItemId],
    );
    check(
      "子项继承来源部门与父链",
      child.rows[0]?.parent_work_item_id === sourceItemId &&
        child.rows[0]?.origin === "handoff" &&
        child.rows[0]?.ai_employee_id === employees.sub &&
        child.rows[0]?.department_id === workDeptId,
      JSON.stringify(child.rows[0]),
    );
    check(
      "子项已生成运行",
      child.rows[0]?.status === "queued" && Boolean(child.rows[0]?.current_run_id),
      JSON.stringify(child.rows[0]),
    );

    // 5. never：直接建子项
    await updateAiEmployeeOrganization(l1, employees.source, {
      reviewPolicy: { handoff: "never", minChars: 10 },
    });
    const sourceItem2 = await owner.query(
      `insert into work_items
         (tenant_id, department_id, title, brief, input, ai_employee_id, assigned_by, reviewer_id, status, deliverable)
       values ($1, $2, $3, $4, '{"tier":"deep"}'::jsonb, $5, $6, $6, 'done', $7::jsonb)
       returning id`,
      [
        TENANT,
        workDeptId,
        `团队交接来源二 ${stamp}`,
        "完成第二轮调查。",
        employees.source,
        l1Actor.user_id,
        JSON.stringify({ text: "第二轮调查完成，已整理风险点与建议合作方式，可进入下一步。" }),
      ],
    );
    const sourceItem2Id = sourceItem2.rows[0].id;
    workItemIds.push(sourceItem2Id);

    const direct = await requestHandoff(l1, sourceItem2Id, employees.peer, "平级接力");
    check(
      "never 策略直接批准并建子项",
      direct.status === "approved" && Boolean(direct.workItemId) && Boolean(direct.runId),
      JSON.stringify(direct),
    );
    if (direct.workItemId) {
      workItemIds.push(direct.workItemId);
    }
    if (direct.runId) {
      runIds.push(direct.runId);
    }

    const directRow = await owner.query(
      "select parent_work_item_id, origin, ai_employee_id from work_items where id = $1",
      [direct.workItemId],
    );
    check(
      "平级交接子项关系正确",
      directRow.rows[0]?.parent_work_item_id === sourceItem2Id &&
        directRow.rows[0]?.origin === "handoff" &&
        directRow.rows[0]?.ai_employee_id === employees.peer,
      JSON.stringify(directRow.rows[0]),
    );

    // 6. 团队树：可见员工按上级关系挂载
    const tree = await listTeamTree(l1);
    const flatten = (nodes) => nodes.flatMap((node) => [node, ...flatten(node.children)]);
    const flatTree = flatten(tree);
    const sourceNode = flatTree.find((node) => node.id === employees.source);
    const managerNode = flatTree.find((node) => node.id === employees.manager);
    check(
      "团队树按上级关系挂载",
      sourceNode?.managerEmployeeId === employees.manager &&
        Boolean(managerNode?.children.some((node) => node.id === employees.source)),
      JSON.stringify(flatTree.map((node) => ({ id: node.id, manager: node.managerEmployeeId }))),
    );

    // 7. 审计
    const audits = await owner.query(
      `select action from audit_events
        where target_id = any($1::uuid[])`,
      [[employees.source, sourceItemId, sourceItem2Id]],
    );
    const actions = audits.rows.map((row) => row.action);
    check(
      "组织与交接均写审计",
      ["team.organization_updated", "team.handoff_requested", "team.handoff_rejected", "team.handoff_approved"].every(
        (action) => actions.includes(action),
      ),
      JSON.stringify(actions),
    );
  } finally {
    if (workItemIds.length > 0) {
      await owner
        .query("delete from audit_events where target_id = any($1::uuid[])", [workItemIds])
        .catch(() => undefined);
      await owner
        .query("delete from work_items where id = any($1::uuid[])", [workItemIds])
        .catch(() => undefined);
    }
    if (runIds.length > 0) {
      await owner.query("delete from runs where id = any($1::uuid[])", [runIds]).catch(() => undefined);
    }
    if (employeeIds.length > 0) {
      await owner
        .query("delete from audit_events where target_id = any($1::uuid[])", [employeeIds])
        .catch(() => undefined);
      await owner
        .query("delete from ai_employee_grants where ai_employee_id = any($1::uuid[])", [employeeIds])
        .catch(() => undefined);
      await owner
        .query("delete from ai_employees where id = any($1::uuid[])", [employeeIds])
        .catch(() => undefined);
    }
    await owner.end().catch(() => undefined);
  }

  console.log(`\n[team-handoff] passed=${passed} failed=${failed}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
