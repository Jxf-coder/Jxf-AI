/**
 * 模块四验收：员工资产与汇报。
 *
 * 覆盖：资产创建/编辑/转正/归档、直接写 active 被 RLS 拒绝、汇报聚合与提交、
 *       区间重复生成被拒绝、审计落库。
 *
 * 使用开发租户的真实 L1/L2 账号；写入走 owner 播种，断言走 jxf_app + RLS。
 * 运行：npm run test:evolution
 */
import { Client } from "pg";

import {
  archiveEmployeeAsset,
  createEmployeeAsset,
  listEmployeeAssets,
  promoteEmployeeAsset,
  updateEmployeeAsset,
} from "../src/lib/employee-assets.ts";
import {
  generateEmployeeReport,
  listEmployeeReports,
  submitEmployeeReport,
} from "../src/lib/employee-reports.ts";
import { withUserContext } from "../src/lib/db/user-context.ts";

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
    departmentIds: [actor.department_id],
    subtreeDepartmentIds: [actor.department_id],
    accessLevel: actor.access_level,
    permissionVersion: Number(version.rows[0]?.version ?? 0),
  };
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

async function main() {
  if (!TENANT || !DB || !process.env.JXF_OWNER_USER) {
    throw new Error("缺少数据库环境变量，请用 npm run test:evolution 执行");
  }

  const owner = new Client({ connectionString: OWNER_URL, application_name: "jxf-evolution-test" });
  await owner.connect();

  const l1Actor = await loadActor(owner, "L1");
  const l2Actor = await loadActor(owner, "L2");
  if (!l1Actor) {
    throw new Error("需要至少一位有效 L1");
  }

  const stamp = Date.now();
  let employeeId = null;
  const assetIds = [];
  const reportIds = [];
  const workItemIds = [];

  try {
    const employee = await owner.query(
      `insert into ai_employees (tenant_id, slug, name, status, created_by)
       values ($1, $2, $3, 'active', $4)
       returning id`,
      [TENANT, `evolution-test-${stamp}`, `进化测试员工 ${stamp}`, l1Actor.user_id],
    );
    employeeId = employee.rows[0].id;
    await owner.query(
      `insert into ai_employee_grants (tenant_id, ai_employee_id, department_id, capability, created_by)
       values ($1, $2, $3, 'use', $4)`,
      [TENANT, employeeId, l1Actor.department_id, l1Actor.user_id],
    );

    const l1 = await buildContext(owner, l1Actor);
    const l2 = l2Actor ? await buildContext(owner, l2Actor) : null;

    // ------------------------------------------------------------------
    // 1. 员工资产
    // ------------------------------------------------------------------
    const asset = await createEmployeeAsset(l1, {
      employeeId,
      kind: "reflection",
      title: `询盘报价漏项 ${stamp}`,
      body: "现象：漏报运费。\n根因：模板未含附加项。\n下次规避：报价前对照清单。",
    });
    assetIds.push(asset.id);
    check("L1 可创建员工资产草稿", asset.status === "draft" && asset.kind === "reflection");

    const listedAssets = await listEmployeeAssets(l1, employeeId);
    check(
      "资产出现在员工列表",
      listedAssets.some((item) => item.id === asset.id && item.employeeName.length > 0),
    );

    await updateEmployeeAsset(l1, asset.id, {
      title: `询盘报价漏项（已补充）${stamp}`,
      body: "补充：附加项清单已加入模板。",
      evidence: [],
    });
    const updatedAssets = await listEmployeeAssets(l1, employeeId);
    check(
      "草稿资产可编辑",
      updatedAssets.some((item) => item.id === asset.id && item.title.includes("已补充")),
    );

    const directActive = await withUserContext(l1, (client) =>
      client.query("update employee_assets set status = 'active' where id = $1", [asset.id]),
    )
      .then(() => false)
      .catch(() => true);
    check("应用角色不能直接写 active", directActive);

    if (l2) {
      const l2Promote = await promoteEmployeeAsset(l2, asset.id)
        .then(() => false)
        .catch(() => true);
      check("无 knowledge:confirm 的 L2 不能转正", l2Promote);
    }

    await promoteEmployeeAsset(l1, asset.id);
    const promoted = (await listEmployeeAssets(l1, employeeId)).find((item) => item.id === asset.id);
    check("L1 可转正员工资产", promoted?.status === "active" && Boolean(promoted?.decidedAt));

    const editActive = await updateEmployeeAsset(l1, asset.id, {
      title: "试图改已生效资产",
      body: "x",
      evidence: [],
    })
      .then(() => false)
      .catch(() => true);
    check("已生效资产不可编辑", editActive);

    const second = await createEmployeeAsset(l1, {
      employeeId,
      kind: "profile",
      title: `画像草稿 ${stamp}`,
      body: "偏好：先给结论再给依据。",
    });
    assetIds.push(second.id);
    await archiveEmployeeAsset(l1, second.id);
    const archived = (await listEmployeeAssets(l1, employeeId)).find(
      (item) => item.id === second.id,
    );
    check("资产可归档", archived?.status === "archived");

    // ------------------------------------------------------------------
    // 2. 员工汇报
    // ------------------------------------------------------------------
    const item = await owner.query(
      `insert into work_items
         (tenant_id, department_id, title, brief, ai_employee_id, assigned_by,
          status, review_note, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, 'done', $7, now(), now() + interval '10 minutes')
       returning id`,
      [
        TENANT,
        l1Actor.department_id,
        `汇报样本 ${stamp}`,
        "统计样本",
        employeeId,
        l1Actor.user_id,
        "偏离报价模板",
      ],
    );
    workItemIds.push(item.rows[0].id);

    const day = today();
    const report = await generateEmployeeReport(l1, {
      employeeId,
      periodStart: day,
      periodEnd: day,
    });
    reportIds.push(report.id);
    check(
      "生成汇报草稿并聚合工作项",
      report.status === "draft" &&
        report.stats.total >= 1 &&
        report.stats.done >= 1 &&
        report.summary.includes("共派发"),
      JSON.stringify(report.stats),
    );

    const duplicate = await generateEmployeeReport(l1, {
      employeeId,
      periodStart: day,
      periodEnd: day,
    })
      .then(() => false)
      .catch(() => true);
    check("同一员工同一起始日期不能重复生成", duplicate);

    await submitEmployeeReport(l1, report.id);
    const reports = await listEmployeeReports(l1, employeeId);
    check(
      "汇报可提交并冻结",
      reports.some((item) => item.id === report.id && item.status === "submitted"),
    );

    const resubmit = await submitEmployeeReport(l1, report.id)
      .then(() => false)
      .catch(() => true);
    check("已提交汇报不能再次提交", resubmit);

    const audits = await owner.query(
      "select action from audit_events where target_id = any($1::uuid[])",
      [[asset.id, report.id]],
    );
    check(
      "资产与汇报均写审计",
      ["employee_asset.promoted", "employee_report.generated", "employee_report.submitted"].every(
        (action) => audits.rows.some((row) => row.action === action),
      ),
      JSON.stringify(audits.rows.map((row) => row.action)),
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
    if (reportIds.length > 0) {
      await owner
        .query("delete from audit_events where target_id = any($1::uuid[])", [reportIds])
        .catch(() => undefined);
      await owner
        .query("delete from employee_reports where id = any($1::uuid[])", [reportIds])
        .catch(() => undefined);
    }
    if (assetIds.length > 0) {
      await owner
        .query("delete from audit_events where target_id = any($1::uuid[])", [assetIds])
        .catch(() => undefined);
      await owner
        .query("delete from employee_assets where id = any($1::uuid[])", [assetIds])
        .catch(() => undefined);
    }
    if (employeeId) {
      await owner
        .query("delete from ai_employee_grants where ai_employee_id = $1", [employeeId])
        .catch(() => undefined);
      await owner
        .query("delete from ai_employees where id = $1", [employeeId])
        .catch(() => undefined);
    }
    await owner.end().catch(() => undefined);
  }

  console.log(`\n[evolution] passed=${passed} failed=${failed}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`[evolution] 失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
