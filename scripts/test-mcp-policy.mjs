/**
 * M4 工具策略纯函数自检（不连数据库、不发网络请求）。
 *
 * 验证：工具标识解析、停用 / 熔断 / 白名单判定、degraded 仍放行，
 * 以及首版策略绝不返回 require_approval。
 * 运行：npm run test:mcp-policy
 */
import { evaluateToolPolicy, parseToolRef } from "../src/lib/mcp/policy.ts";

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

const SERVER = "11111111-1111-4111-8111-111111111111";

// 工具标识解析
const parsed = parseToolRef(`mcp:${SERVER}:search`);
check("合法工具标识可解析", parsed?.serverId === SERVER && parsed?.toolName === "search");
check("缺少 mcp: 前缀被拒绝", parseToolRef(`${SERVER}:search`) === null);
check("非 UUID 服务端被拒绝", parseToolRef("mcp:not-a-uuid:search") === null);
check("空工具名被拒绝", parseToolRef(`mcp:${SERVER}:`) === null);
check("大写 UUID 归一化为小写", parseToolRef(`mcp:${SERVER.toUpperCase()}:search`)?.serverId === SERVER);
check(
  "工具名中的冒号保留",
  parseToolRef(`mcp:${SERVER}:a:b`)?.toolName === "a:b",
);
check("非字符串前缀被拒绝", parseToolRef("mcp:") === null);

const base = {
  toolName: "search",
  enabled: true,
  health: "healthy",
  allowedTools: [],
};

check("正常连接器放行", evaluateToolPolicy(base).decision === "allow");
check("停用连接器拒绝", evaluateToolPolicy({ ...base, enabled: false }).decision === "deny");
check(
  "停用原因正确",
  evaluateToolPolicy({ ...base, enabled: false }).reason === "connector_disabled",
);
check("熔断连接器拒绝", evaluateToolPolicy({ ...base, health: "down" }).decision === "deny");
check(
  "熔断原因正确",
  evaluateToolPolicy({ ...base, health: "down" }).reason === "connector_down",
);
check("degraded 仍放行", evaluateToolPolicy({ ...base, health: "degraded" }).decision === "allow");
check("unknown 仍放行", evaluateToolPolicy({ ...base, health: "unknown" }).decision === "allow");
check(
  "白名单包含时放行",
  evaluateToolPolicy({ ...base, allowedTools: ["search", "create"] }).decision === "allow",
);
check(
  "白名单不包含时拒绝",
  evaluateToolPolicy({ ...base, allowedTools: ["create"] }).reason === "tool_not_in_allowlist",
);
check("空白工具名拒绝", evaluateToolPolicy({ ...base, toolName: "  " }).reason === "invalid_tool_name");

// 首版只 allow / deny：遍历状态与白名单组合都不应出现 require_approval
const decisions = new Set();
for (const enabled of [true, false]) {
  for (const health of ["healthy", "degraded", "down", "unknown"]) {
    for (const allowedTools of [[], ["search"], ["other"]]) {
      decisions.add(evaluateToolPolicy({ toolName: "search", enabled, health, allowedTools }).decision);
    }
  }
}
check("首版不返回 require_approval", !decisions.has("require_approval"));
check(
  "判定只产生 allow / deny",
  [...decisions].every((decision) => decision === "allow" || decision === "deny"),
);

if (failed > 0) {
  console.error(`\n${failed} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\nall passed (${passed})`);
