/**
 * 模块一补充验收：出站破坏性工具授权。
 *
 * 覆盖：worker 闸门落待审批单、重复申请只保留一条 pending、L1 授权/驳回、
 *       L2 无权查看、授权后放行、审计落库、worker 角色可读已授权记录。
 *
 * 运行：npm run test:mcp-outbound
 */
import { Client } from "pg";

import { withUserContext } from "../src/lib/db/user-context.ts";
import {
  decideOutboundApproval,
  listOutboundApprovals,
} from "../src/lib/mcp/outbound-approvals.ts";
import { ensureOutboundApproval } from "../src/lib/mcp/worker-tools.ts";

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

function tool(serverId, toolName) {
  return {
    alias: `mcp_${toolName}`,
    serverId,
    serverName: "出站授权测试连接器",
    toolName,
    destructive: true,
    rateLimitPerMin: 60,
    dailyQuota: 0,
    config: {},
  };
}

async function main() {
  if (!TENANT || !DB || !process.env.JXF_OWNER_USER) {
    throw new Error("缺少数据库环境变量，请用 npm run test:mcp-outbound 执行");
  }

  const owner = new Client({ connectionString: OWNER_URL, application_name: "jxf-outbound-test" });
  await owner.connect();

  const l1Actor = await loadActor(owner, "L1");
  const l2Actor = await loadActor(owner, "L2");
  if (!l1Actor) {
    throw new Error("需要至少一位有效 L1");
  }

  const stamp = Date.now();
  let employeeId = null;
  let serverId = null;
  const approvalIds = [];

  try {
    const employee = await owner.query(
      `insert into ai_employees (tenant_id, slug, name, status, created_by)
       values ($1, $2, $3, 'active', $4)
       returning id`,
      [TENANT, `outbound-test-${stamp}`, `出站测试员工 ${stamp}`, l1Actor.user_id],
    );
    employeeId = employee.rows[0].id;
    await owner.query(
      `insert into ai_employee_grants (tenant_id, ai_employee_id, department_id, capability, created_by)
       values ($1, $2, $3, 'use', $4)`,
      [TENANT, employeeId, l1Actor.department_id, l1Actor.user_id],
    );

    const server = await owner.query(
      `insert into mcp_servers (tenant_id, node_key, name, transport, url, created_by)
       values ($1, $2, $3, 'http', 'https://example.invalid/mcp', $4)
       returning id`,
      [TENANT, `outbound-test-${stamp}`, `出站测试连接器 ${stamp}`, l1Actor.user_id],
    );
    serverId = server.rows[0].id;

    const l1 = await buildContext(owner, l1Actor);
    const meta = {
      tenantId: TENANT,
      departmentId: l1Actor.department_id,
      runId: null,
      stepId: null,
      employeeId,
      principalId: l1Actor.user_id,
      knowledgeScope: null,
    };

    const destructiveTool = tool(serverId, "delete_campaign");

    // 1. 未授权：落 pending 并阻塞
    const blocked = await ensureOutboundApproval(owner, destructiveTool, meta);
    check("未授权时阻塞并提示已提交", typeof blocked === "string" && blocked.includes("已提交人工授权"), String(blocked));
    const pendingRows = await owner.query(
      `select id from mcp_outbound_approvals
        where tenant_id = $1 and employee_id = $2 and server_id = $3 and tool_name = $4 and status = 'pending'`,
      [TENANT, employeeId, serverId, "delete_campaign"],
    );
    const firstApprovalId = pendingRows.rows[0]?.id ?? null;
    if (firstApprovalId) {
      approvalIds.push(firstApprovalId);
    }
    check("待审批单已落库", pendingRows.rowCount === 1, `rowCount=${pendingRows.rowCount}`);

    // 2. 重复调用不重复建单
    const again = await ensureOutboundApproval(owner, destructiveTool, meta);
    check("重复申请只保留一条 pending", typeof again === "string" && again.includes("已存在"), String(again));
    const pendingCount = await owner.query(
      `select count(*)::int as n from mcp_outbound_approvals
        where tenant_id = $1 and employee_id = $2 and server_id = $3 and tool_name = $4 and status = 'pending'`,
      [TENANT, employeeId, serverId, "delete_campaign"],
    );
    check("pending 数量仍为 1", pendingCount.rows[0]?.n === 1, String(pendingCount.rows[0]?.n));

    // 3. L1 可见，L2 不可见
    const listed = await listOutboundApprovals(l1, 50);
    check(
      "L1 可见待授权记录（含员工与连接器名）",
      listed.some(
        (item) =>
          item.id === firstApprovalId &&
          item.status === "pending" &&
          item.employeeName?.includes(`出站测试员工 ${stamp}`) &&
          item.serverName?.includes(`出站测试连接器 ${stamp}`),
      ),
    );
    if (l2Actor) {
      const l2 = await buildContext(owner, l2Actor);
      const denied = await listOutboundApprovals(l2, 50).then(() => false).catch(() => true);
      check("L2 无权查看出站授权", denied);
    }

    // 4. L1 授权后放行
    if (!firstApprovalId) {
      throw new Error("没有生成待审批单，后续用例无法执行");
    }
    const approved = await decideOutboundApproval(l1, firstApprovalId, "approve");
    check("L1 可授权", approved.status === "approved");
    const allowed = await ensureOutboundApproval(owner, destructiveTool, meta);
    check("已授权后闸门放行", allowed === null, String(allowed));
    const audits = await owner.query(
      "select action from audit_events where target_id = $1",
      [firstApprovalId],
    );
    check(
      "授权写审计",
      audits.rows.some((row) => row.action === "mcp.outbound_tool_approved"),
      JSON.stringify(audits.rows.map((row) => row.action)),
    );

    // 5. 驳回后再次申请，仍阻塞
    const rejectTool = tool(serverId, "drop_table");
    const rejectRequest = await ensureOutboundApproval(owner, rejectTool, meta);
    check("另一破坏性工具首次调用阻塞", typeof rejectRequest === "string" && rejectRequest.includes("已提交人工授权"));
    const rejectRows = await owner.query(
      `select id from mcp_outbound_approvals
        where tenant_id = $1 and employee_id = $2 and server_id = $3 and tool_name = $4 and status = 'pending'`,
      [TENANT, employeeId, serverId, "drop_table"],
    );
    const rejectId = rejectRows.rows[0]?.id ?? null;
    if (rejectId) {
      approvalIds.push(rejectId);
    }
    const rejected = rejectId ? await decideOutboundApproval(l1, rejectId, "reject") : null;
    check("L1 可驳回", rejected?.status === "rejected");
    const reRequest = await ensureOutboundApproval(owner, rejectTool, meta);
    check(
      "驳回后再次调用仍阻塞并重新建单",
      typeof reRequest === "string" && reRequest.includes("已提交人工授权"),
      String(reRequest),
    );
    const rePending = await owner.query(
      `select id from mcp_outbound_approvals
        where tenant_id = $1 and employee_id = $2 and server_id = $3 and tool_name = $4 and status = 'pending'`,
      [TENANT, employeeId, serverId, "drop_table"],
    );
    if (rePending.rows[0]?.id) {
      approvalIds.push(rePending.rows[0].id);
    }
    check("驳回后可重新发起 pending", rePending.rowCount === 1, `rowCount=${rePending.rowCount}`);

    // 6. worker 角色可读已授权记录
    if (process.env.WORKER_DATABASE_URL) {
      const worker = new Client({
        connectionString: process.env.WORKER_DATABASE_URL,
        application_name: "jxf-outbound-worker-probe",
      });
      await worker.connect();
      try {
        const seen = await worker.query(
          `select id from mcp_outbound_approvals where id = $1 and status = 'approved'`,
          [firstApprovalId],
        );
        check("worker 可读已授权记录", seen.rowCount === 1, `rowCount=${seen.rowCount}`);
      } finally {
        await worker.end().catch(() => undefined);
      }
    } else {
      console.log("[SKIP] 未配置 WORKER_DATABASE_URL，跳过 worker 角色读取用例");
    }
  } finally {
    if (approvalIds.length > 0) {
      await owner
        .query("delete from audit_events where target_id = any($1::uuid[])", [approvalIds])
        .catch(() => undefined);
      await owner
        .query("delete from mcp_outbound_approvals where id = any($1::uuid[])", [approvalIds])
        .catch(() => undefined);
    }
    if (employeeId) {
      await owner
        .query("delete from mcp_outbound_approvals where employee_id = $1", [employeeId])
        .catch(() => undefined);
      await owner
        .query("delete from ai_employee_grants where ai_employee_id = $1", [employeeId])
        .catch(() => undefined);
      await owner
        .query("delete from ai_employees where id = $1", [employeeId])
        .catch(() => undefined);
    }
    if (serverId) {
      await owner.query("delete from mcp_servers where id = $1", [serverId]).catch(() => undefined);
    }
    await owner.end().catch(() => undefined);
  }

  console.log(`\n[mcp-outbound] passed=${passed} failed=${failed}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
