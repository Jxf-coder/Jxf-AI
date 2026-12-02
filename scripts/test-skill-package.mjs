/**
 * 技能包纯函数自检（不连数据库、不发网络请求）。
 *
 * 验证：canonical 序列化与 checksum 稳定性、包体校验、密钥/绝对路径/脚本拒绝、往返一致。
 * 运行：npm run test:skill-package
 */
import {
  buildSkillPackage,
  canonicalJson,
  computePackageChecksum,
  verifySkillPackage,
} from "../src/lib/skills/package.ts";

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

function withChecksum(pkg) {
  const { checksum, ...body } = pkg;
  return { ...body, checksum: computePackageChecksum(body) };
}

const base = {
  key: "demo-skill",
  name: "演示技能",
  version: 1,
  category: "tool",
  summary: "用于导入导出校验",
  hint: "先填参数再运行",
  promptBody: "你是演示助手，请按输入输出结果。",
  contract: {
    io: {
      input: {
        type: "object",
        properties: { question: { type: "string", minLength: 1 } },
        required: ["question"],
        additionalProperties: false,
      },
    },
  },
};

const pkg = buildSkillPackage(base);
check("包格式正确", pkg.format === "jxf.skill.package/v1");
check("checksum 格式正确", /^sha256:[0-9a-f]{64}$/.test(pkg.checksum));
check("合法包通过校验", verifySkillPackage(pkg).ok, JSON.stringify(verifySkillPackage(pkg).issues));

check(
  "canonical 键按字典序",
  canonicalJson({ b: 1, a: 2 }) === '{"a":2,"b":1}',
);
check(
  "canonical 忽略 undefined",
  canonicalJson({ a: undefined, b: 1 }) === '{"b":1}',
);

const reordered = {
  checksum: pkg.checksum,
  name: pkg.name,
  key: pkg.key,
  version: pkg.version,
  category: pkg.category,
  summary: pkg.summary,
  hint: pkg.hint,
  promptBody: pkg.promptBody,
  contract: pkg.contract,
  format: pkg.format,
};
check("键顺序不影响校验", verifySkillPackage(reordered).ok);

const roundTrip = JSON.parse(JSON.stringify(pkg));
check("JSON 往返后仍通过", verifySkillPackage(roundTrip).ok);

const tampered = { ...pkg, promptBody: `${pkg.promptBody} 额外` };
const tamperedResult = verifySkillPackage(tampered);
check("篡改包体后 checksum 不通过", !tamperedResult.ok && tamperedResult.issues.some((item) => item.message.includes("checksum")));

const missingChecksum = (() => {
  const { checksum, ...body } = pkg;
  return body;
})();
check("缺少 checksum 被拒绝", !verifySkillPackage(missingChecksum).ok);

const badFormat = withChecksum({ ...pkg, format: "jxf.skill.package/v2" });
check("format 错误被拒绝", !verifySkillPackage(badFormat).ok);

const badKey = withChecksum({ ...pkg, key: "Bad Key" });
check("key 形状错误被拒绝", !verifySkillPackage(badKey).ok);

const longName = withChecksum({ ...pkg, name: "名".repeat(61) });
check("name 过长被拒绝", !verifySkillPackage(longName).ok);

const badCategory = withChecksum({ ...pkg, category: "unknown" });
check("category 非法被拒绝", !verifySkillPackage(badCategory).ok);

const badVersion = withChecksum({ ...pkg, version: 0 });
check("version 非正整数被拒绝", !verifySkillPackage(badVersion).ok);

const longPrompt = withChecksum({ ...pkg, promptBody: "x".repeat(12_001) });
check("promptBody 超长被拒绝", !verifySkillPackage(longPrompt).ok);

const unsupportedContract = withChecksum({
  ...pkg,
  contract: {
    ...pkg.contract,
    io: { input: { type: "object", $ref: "#/x" } },
  },
});
check(
  "$ref 契约被拒绝",
  !verifySkillPackage(unsupportedContract).ok
    && verifySkillPackage(unsupportedContract).issues.some((item) => item.message.includes("$ref")),
);

const secret = withChecksum({ ...pkg, promptBody: "token = sk-abcdefghijklmnopqrst" });
check(
  "密钥被拒绝",
  !verifySkillPackage(secret).ok
    && verifySkillPackage(secret).issues.some((item) => item.message.includes("密钥")),
);

const absolutePath = withChecksum({ ...pkg, summary: "读取 C:\\secret\\file.txt" });
check(
  "绝对路径被拒绝",
  !verifySkillPackage(absolutePath).ok
    && verifySkillPackage(absolutePath).issues.some((item) => item.message.includes("绝对路径")),
);

const script = withChecksum({ ...pkg, promptBody: "#!/bin/sh\necho hi" });
check(
  "脚本内容被拒绝",
  !verifySkillPackage(script).ok
    && verifySkillPackage(script).issues.some((item) => item.message.includes("脚本")),
);

const unknownField = withChecksum({ ...pkg, extra: "x" });
check(
  "未知顶层字段被拒绝",
  !verifySkillPackage(unknownField).ok
    && verifySkillPackage(unknownField).issues.some((item) => item.message.includes("未知字段")),
);

const longBodyPkg = buildSkillPackage({ ...base, promptBody: "y".repeat(20_000) });
check("构建时 promptBody 截断到上限", longBodyPkg.promptBody.length === 12_000);

if (failed > 0) {
  console.error(`\n${failed} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\nall passed (${passed})`);
