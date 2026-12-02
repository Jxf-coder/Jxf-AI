/**
 * 技能契约纯函数自检（不连数据库、不发网络请求）。
 *
 * 验证：契约归一与上限裁剪、工具引用收敛、Schema 子集校验、输入/输出错误路径。
 * 运行：npm run test:skill-contracts
 */
import {
  SKILL_CONTRACT_LIMITS,
  normalizeContract,
  validateContract,
  validateInput,
  validateOutput,
} from "../src/lib/skills/contract.ts";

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

// ---- 契约归一 ----
const defaults = normalizeContract(undefined);
check("缺省 input/output 为 null", defaults.io.input === null && defaults.io.output === null);
check("缺省执行模式为 prompt", defaults.execution.mode === "prompt");
check("缺省 tier 为 deep", defaults.execution.tier === "deep");
check("缺省超时 120000", defaults.execution.timeoutMs === 120_000);
check("缺省重试 2", defaults.execution.maxAttempts === 2);
check("缺省输入上限 12000", defaults.execution.maxInputChars === 12_000);
check("缺省工具为空", defaults.tools.required.length === 0 && defaults.tools.optional.length === 0);

const clamped = normalizeContract({
  io: { input: { type: "object" } },
  execution: { tier: "fast", timeoutMs: 1, maxAttempts: 99, maxInputChars: 1 },
  tools: { required: [], optional: [] },
  unknownField: "drop-me",
});
check("超时下限收敛", clamped.execution.timeoutMs === SKILL_CONTRACT_LIMITS.timeoutMs.min);
check("重试上限收敛", clamped.execution.maxAttempts === SKILL_CONTRACT_LIMITS.maxAttempts.max);
check("输入上限收敛", clamped.execution.maxInputChars === SKILL_CONTRACT_LIMITS.maxInputChars.min);
check("fast tier 保留", clamped.execution.tier === "fast");
check("未知顶层字段被丢弃", !("unknownField" in clamped));
check("input Schema 原样保留", clamped.io.input?.type === "object");

check("非法 tier 回退 deep", normalizeContract({ execution: { tier: "turbo" } }).execution.tier === "deep");
check("非对象 io 归零", normalizeContract({ io: "bad" }).io.input === null);

const tools = normalizeContract({
  tools: {
    required: [
      `mcp:${SERVER}:search`,
      `mcp:${SERVER.toUpperCase()}:search`,
      `mcp:${SERVER}:send`,
      "calendar.list",
      "mcp:not-a-uuid:x",
    ],
    optional: [`mcp:${SERVER}:send`, `mcp:${SERVER}:extra`],
  },
});
check("合法工具引用保留并去重", tools.tools.required.length === 2);
check("服务端 ID 归一为小写", tools.tools.required[0] === `mcp:${SERVER}:search`);
check("非法工具引用被丢弃", tools.tools.required.includes("calendar.list") === false);
check("required 与 optional 不重复", tools.tools.optional.every((ref) => !tools.tools.required.includes(ref)));
check("optional 保留新增项", tools.tools.optional.includes(`mcp:${SERVER}:extra`));

// ---- 契约 Schema 自检 ----
const goodContract = normalizeContract({
  io: {
    input: {
      type: "object",
      properties: {
        companyName: { type: "string", minLength: 1, maxLength: 100 },
        tags: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 5 },
        priority: { type: "integer", minimum: 1, maximum: 5, multipleOf: 1 },
      },
      required: ["companyName"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: { summary: { type: "string" } },
      required: ["summary"],
    },
  },
});
check("合法契约无问题", validateContract(goodContract).length === 0, JSON.stringify(validateContract(goodContract)));

const unsupported = normalizeContract({ io: { input: { type: "object", $ref: "#/x" } } });
check("$ref 被拒绝", validateContract(unsupported).some((issue) => issue.message.includes("$ref")));

const misplaced = normalizeContract({ io: { input: { type: "object", minLength: 1 } } });
check("关键字与 type 不匹配被拒绝", validateContract(misplaced).some((issue) => issue.message.includes("minLength")));

const unsafePattern = normalizeContract({ io: { input: { type: "string", pattern: "(?=secret)" } } });
check("不安全正则被拒绝", validateContract(unsafePattern).some((issue) => issue.message.includes("pattern")));

const badRange = normalizeContract({ io: { input: { type: "string", minLength: 5, maxLength: 2 } } });
check("长度区间非法被拒绝", validateContract(badRange).some((issue) => issue.message.includes("minLength")));

const badEnum = normalizeContract({ io: { input: { type: "string", enum: [] } } });
check("空 enum 被拒绝", validateContract(badEnum).some((issue) => issue.message.includes("enum")));

let deep = { type: "string" };
for (let i = 0; i < 8; i += 1) {
  deep = { type: "object", properties: { child: deep } };
}
check("过深 Schema 被拒绝", validateContract(normalizeContract({ io: { input: deep } })).some((issue) => issue.message.includes("嵌套")));

// ---- 输入校验 ----
check("未声明 input 不约束", validateInput(defaults, { anything: true }).length === 0);
check(
  "合法输入通过",
  validateInput(goodContract, {
    companyName: "ACME",
    tags: ["a"],
    priority: 3,
  }).length === 0,
);

const missing = validateInput(goodContract, { tags: ["a"] });
check("缺必填被拒绝", missing.length === 1);
check("缺必填路径正确", missing[0].path === "input.companyName");

const extra = validateInput(goodContract, { companyName: "ACME", extra: 1 });
check("额外字段被拒绝", extra.some((issue) => issue.message.includes("额外字段")));
check("额外字段路径正确", extra.some((issue) => issue.path === "input.extra"));

const wrongType = validateInput(goodContract, { companyName: 123 });
check("类型错误被拒绝", wrongType.some((issue) => issue.message.includes("字符串")));

const badArray = validateInput(goodContract, { companyName: "ACME", tags: [] });
check("数组下限被拒绝", badArray.some((issue) => issue.message.includes("至少")));

const badItem = validateInput(goodContract, { companyName: "ACME", tags: [1] });
check("数组元素路径正确", badItem.some((issue) => issue.path === "input.tags[0]"));

const badInteger = validateInput(goodContract, { companyName: "ACME", priority: 2.5 });
check("整数约束被拒绝", badInteger.some((issue) => issue.message.includes("整数")));

const badRangeValue = validateInput(goodContract, { companyName: "ACME", priority: 9 });
check("数值上限被拒绝", badRangeValue.some((issue) => issue.message.includes("不能大于")));

const patternContract = normalizeContract({
  io: { input: { type: "string", pattern: "^[A-Z]{2}-[0-9]{4}$" } },
});
check("正则不匹配被拒绝", validateInput(patternContract, "bad").length === 1);
check("正则匹配通过", validateInput(patternContract, "AB-1234").length === 0);

const enumContract = normalizeContract({ io: { input: { type: "string", enum: ["a", "b"] } } });
check("枚举外值被拒绝", validateInput(enumContract, "c").length === 1);
check("枚举内值通过", validateInput(enumContract, "b").length === 0);

const invalidSchemaInput = normalizeContract({
  io: { input: { type: "object", oneOf: [{ type: "string" }] } },
});
check(
  "Schema 问题在输入校验时可见",
  validateInput(invalidSchemaInput, {}).some((issue) => issue.path.startsWith("input")),
);

// ---- 输出校验 ----
const outputMissing = validateOutput(goodContract, {});
check("输出缺必填被拒绝", outputMissing.length === 1);
check("输出错误路径前缀正确", outputMissing[0].path === "output.summary");
check("输出合法通过", validateOutput(goodContract, { summary: "ok" }).length === 0);
check("未声明 output 不约束", validateOutput(defaults, { raw: "x" }).length === 0);

if (failed > 0) {
  console.error(`\n${failed} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\nall passed (${passed})`);
