/**
 * MCP 令牌 scope 矩阵自检（不依赖数据库）。
 *
 * 覆盖：技能域 / 精确工具 / 直写 / 审批 / 产线白名单 / 客户端通道 / 工具集版本。
 * 运行：npm run test:mcp-scope
 */
import {
  MCP_SCOPE_VERSION,
  MCP_TOOLS,
  channelAllowed,
  findTool,
  isToolAllowed,
  needsApproval,
  normalizeScope,
  scopeViolation,
  toolDenialReason,
  visibleTools,
} from "../src/lib/mcp/tools.ts";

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

function names(scope, version = MCP_SCOPE_VERSION) {
  return visibleTools(scope, version).map((tool) => tool.name);
}

const readTool = "knowledge.search";
const writeTool = "workitem.assign";
const versionedTool = "knowledge.experience.search";

const base = normalizeScope({
  skills: [],
  pipelines: [],
  tools: [],
  allowWrite: false,
  approvalTools: [],
  channels: [],
});

check("默认 scope 可见只读工具", names(base).includes(readTool));
check("默认 scope 不包含写工具", !names(base).includes(writeTool));
check("默认 scope 包含版本内工具", names(base).includes(versionedTool));

const writable = normalizeScope({ allowWrite: true });
check("allowWrite 后写工具可见", names(writable).includes(writeTool));

const onlyRead = normalizeScope({ tools: [readTool] });
check("精确工具白名单只保留目标工具", names(onlyRead).length === 1 && names(onlyRead)[0] === readTool);

const explicitVersioned = normalizeScope({ tools: [versionedTool] });
check(
  "显式白名单优先于版本门槛（可见）",
  names(explicitVersioned, 1).includes(versionedTool),
);
check(
  "显式白名单优先于版本门槛（拒绝原因为空）",
  toolDenialReason(findTool(versionedTool), explicitVersioned, 1) === null,
);

const versionedOnly = normalizeScope({});
check(
  "未显式授权时旧版本看不到新工具",
  !names(versionedOnly, 1).includes(versionedTool),
);
check(
  "旧版本拒绝原因是 scope_version_too_old",
  toolDenialReason(findTool(versionedTool), versionedOnly, 1) === "scope_version_too_old",
);

const workitemOnly = normalizeScope({ skills: ["workitem"] });
check("技能域过滤生效", names(workitemOnly).every((name) => findTool(name)?.skill === "workitem"));
check("技能域过滤排除知识工具", !names(workitemOnly).includes(readTool));

const explicitWrite = normalizeScope({ tools: [writeTool] });
check("显式写工具但未开直写时不可见", !names(explicitWrite).includes(writeTool));
check(
  "显式写工具但未开直写时拒绝原因正确",
  toolDenialReason(findTool(writeTool), explicitWrite, MCP_SCOPE_VERSION) === "not_allowed",
);

const explicitWriteAllowed = normalizeScope({ tools: [writeTool], allowWrite: true });
check("显式写工具 + 直写时可见", names(explicitWriteAllowed).includes(writeTool));

const approvalAll = normalizeScope({ allowWrite: true, approvalTools: ["*"] });
check("审批通配对写工具生效", needsApproval(findTool(writeTool), approvalAll));
check("审批通配不影响只读工具", !needsApproval(findTool(readTool), approvalAll));

const employeeA = "11111111-1111-4111-8111-111111111111";
const employeeB = "22222222-2222-4222-8222-222222222222";
const pipelineScope = normalizeScope({
  tools: [writeTool],
  allowWrite: true,
  pipelines: [employeeA],
});
check(
  "产线白名单拒绝未授权员工",
  scopeViolation(findTool(writeTool), { aiEmployeeId: employeeB }, pipelineScope) !== null,
);
check(
  "产线白名单放行已授权员工",
  scopeViolation(findTool(writeTool), { aiEmployeeId: employeeA }, pipelineScope) === null,
);

const channelScoped = normalizeScope({ channels: ["cursor"] });
check("客户端通道放行已登记客户端", channelAllowed(channelScoped, "cursor"));
check("客户端通道拒绝未登记客户端", !channelAllowed(channelScoped, "codex"));

const sanitized = normalizeScope({
  skills: ["knowledge", "unknown"],
  tools: ["knowledge.search", "unknown.tool"],
  channels: ["Cursor", "bad client!"],
});
check("未知技能被丢弃", sanitized.skills.length === 1 && sanitized.skills[0] === "knowledge");
check("未知工具被丢弃", sanitized.tools.length === 1 && sanitized.tools[0] === readTool);
check("客户端通道被规范化", sanitized.channels.length === 1 && sanitized.channels[0] === "cursor");

const allRead = MCP_TOOLS.filter((tool) => tool.action === "read").every((tool) =>
  isToolAllowed(tool, base, MCP_SCOPE_VERSION),
);
check("默认 scope 放行全部只读工具", allRead);

if (failed > 0) {
  console.error(`\n${failed} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\nall passed (${passed})`);
