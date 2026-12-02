/**
 * MCP 连接器密钥语义自检（不连数据库、不发网络请求）。
 *
 * 验证：env 只保留名称、headers_from 只保留 Header -> 环境变量名、调用时按名解析。
 * 运行：npm run test:mcp-secrets
 */
import {
  resolveHeadersFrom,
  sanitizeEnvNames,
  sanitizeHeadersFrom,
} from "../src/lib/mcp/connectors.ts";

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

const env = sanitizeEnvNames({
  DESCRIPT_API_KEY: "real-secret",
  "bad-name": "x",
  "": "y",
});
check("env 只保留合法名称", Object.keys(env).length === 1 && env.DESCRIPT_API_KEY === "");
check("env 值被丢弃", !JSON.stringify(env).includes("real-secret"));

const headers = sanitizeHeadersFrom({
  Authorization: "MCP_AUTH_TOKEN",
  Host: "MCP_HOST",
  "X-Bad Name": "MCP_BAD",
  "X-Empty": "MCP_EMPTY",
  "X-Dup": "MCP_ONE",
  "x-dup": "MCP_TWO",
});
check("请求头只保留合法 Header", Object.keys(headers).length === 3);
check("保留 Authorization 映射", headers.Authorization === "MCP_AUTH_TOKEN");
check("拒绝 Host 头", !("Host" in headers));
check("拒绝非法 Header 名", !("X-Bad Name" in headers));
check("重复 Header 只保留第一条", headers["X-Dup"] === "MCP_ONE");

process.env.MCP_AUTH_TOKEN = "Bearer test-token";
process.env.MCP_EMPTY = "";
const resolved = resolveHeadersFrom({
  Authorization: "MCP_AUTH_TOKEN",
  "X-Empty": "MCP_EMPTY",
  "X-Missing": "MCP_MISSING",
});
check("调用时解析已有环境变量", resolved.Authorization === "Bearer test-token");
check("空环境变量不写入请求头", !("X-Empty" in resolved));
check("缺失环境变量不写入请求头", !("X-Missing" in resolved));

delete process.env.MCP_AUTH_TOKEN;
delete process.env.MCP_EMPTY;

if (failed > 0) {
  console.error(`\n${failed} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\nall passed (${passed})`);
