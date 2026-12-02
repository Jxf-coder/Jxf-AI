/**
 * MCP 工具目录纯函数自检（不连数据库、不发网络请求）。
 *
 * 验证：annotations 捕获、风险分级、调用统计映射、排序与可用状态。
 * 运行：npm run test:mcp-catalog
 */
import { normalizeTools } from "../src/lib/mcp/connectors.ts";
import {
  buildToolCatalogEntries,
  riskFromAnnotations,
} from "../src/lib/mcp/catalog.ts";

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

check("destructiveHint 优先于 readOnlyHint", riskFromAnnotations({
  readOnlyHint: true,
  destructiveHint: true,
}) === "destructive");
check("readOnlyHint 识别为只读", riskFromAnnotations({ readOnlyHint: true }) === "read");
check("无注解按写类保守处理", riskFromAnnotations(undefined) === "write");
check("显式 false 不走只读", riskFromAnnotations({ readOnlyHint: false }) === "write");

const normalized = normalizeTools([
  {
    name: "delete_account",
    title: "删除客户",
    description: "删除一个客户",
    annotations: { destructiveHint: true, idempotentHint: true },
  },
  {
    name: "search",
    description: "检索",
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  { name: "no_hints", description: "无注解" },
]);
check("工具数量正确", normalized.length === 3);
check("保留 destructive 注解", normalized[0].annotations?.destructiveHint === true);
check("保留 readOnly 注解", normalized[1].annotations?.readOnlyHint === true);
check("保留 title", normalized[0].title === "删除客户");
check("无注解工具保持 undefined", normalized[2].annotations === undefined);

const entries = buildToolCatalogEntries(
  [
    {
      id: "srv-a",
      name: "CRM",
      enabled: true,
      healthStatus: "healthy",
      allowedTools: ["search"],
      tools: normalized,
    },
    {
      id: "srv-b",
      name: "Mail",
      enabled: false,
      healthStatus: "down",
      allowedTools: [],
      tools: [
        {
          name: "send",
          description: "发信",
          annotations: { readOnlyHint: true },
        },
      ],
    },
  ],
  [
    {
      serverId: "srv-a",
      toolName: "delete_account",
      callCount: 4,
      failureCount: 1,
      avgDurationMs: 120,
      p95DurationMs: 260,
      lastCalledAt: "2026-12-01T10:00:00.000Z",
      lastError: "boom",
    },
  ],
);

check("目录条目数量正确", entries.length === 4);
check("破坏性工具排在最前", entries[0].toolName === "delete_account");
check("调用统计已映射", entries[0].callCount === 4 && entries[0].failureCount === 1);
check("失败率已计算", Math.abs(entries[0].failureRate - 0.25) < 1e-9);
check("P95 延迟已映射", entries[0].p95DurationMs === 260);
check("无统计工具 P95 为 null", entries.find((entry) => entry.toolName === "search")?.p95DurationMs === null);
check("最近错误已映射", entries[0].lastError === "boom");
check("allowed_tools 放行判断", entries.find((entry) => entry.toolName === "search")?.allowed === true);
check(
  "未列入 allowed_tools 的工具标记未放行",
  entries.find((entry) => entry.toolName === "delete_account")?.allowed === false,
);
check(
  "停用连接器标记不可用",
  entries.find((entry) => entry.serverId === "srv-b")?.serverEnabled === false,
);
check(
  "空白名单视为全部放行",
  entries.find((entry) => entry.serverId === "srv-b")?.allowed === true,
);

if (failed > 0) {
  console.error(`\n${failed} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\nall passed (${passed})`);
