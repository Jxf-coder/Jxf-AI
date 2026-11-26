/**
 * UI 基础设施审计脚本（阶段 0：只建立基线，不阻断、不接入 CI）。
 *
 * 设计依据：docs/ui-infrastructure/UI基础设施分阶段治理与迁移计划.md
 * - A 级规则：确定性，可逐文件计数，进入 scripts/ui-baseline.json；
 *   默认只对“新增违规”失败（新文件命中，或同文件计数超过基线）。
 * - B 级规则：启发式，只输出报告，不阻断。
 *
 * 用法：
 *   node scripts/ui-audit.mjs                 # 对比基线，仅新增问题失败
 *   node scripts/ui-audit.mjs --write-baseline # 生成/更新基线（人工执行）
 *   node scripts/ui-audit.mjs --verbose        # 输出 B 级问题明细
 *
 * 注意：本脚本不修改任何业务代码，只读写 scripts/ui-baseline.json。
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = process.cwd();
const SRC = resolve(ROOT, "src");
const BASELINE_PATH = resolve(ROOT, "scripts/ui-baseline.json");

const WRITE_BASELINE = process.argv.includes("--write-baseline");
const VERBOSE = process.argv.includes("--verbose");
const SELF_TEST = process.argv.includes("--self-test");
const ACCEPT_INCREASE = process.argv.includes("--accept-increase");
const REASON_INDEX = process.argv.indexOf("--reason");
const REASON = REASON_INDEX >= 0 ? (process.argv[REASON_INDEX + 1] ?? "").trim() : "";

/** A 级：确定性规则，进入基线并只对新增失败（A7 已降级为报告项 B6） */
const A_RULES = ["A1", "A2", "A3", "A4", "A5", "A6"];
const A_LABELS = {
  A1: "原生 <select>",
  A2: "ui-control 叠加配色",
  A3: "半像素字号",
  A4: "任意圆角 rounded-[Npx]",
  A5: "任意层级 z-[N]",
  A6: "裸色值 #hex",
};

const RULE_VERSION = 1;

/** 允许出现原生 <select> 的文件：与 verify-ui-controls.mjs 保持一致 */
const NATIVE_SELECT_ALLOW = new Set([
  "src/components/ui/select.tsx",
  "src/components/mail/UnifiedEmailEditor.tsx",
]);

/**
 * 基线内置豁免：必须写明 reason / owner / reviewBy。
 * 仅用于“确定不是 UI 违规”的展示页或等价实现，不用于掩盖真实问题。
 */
const DEFAULT_ALLOWLIST = [
  {
    rule: "A1",
    file: "src/components/ui/select.tsx",
    reason: "全局唯一下拉实现，内部必须是原生 select",
    owner: "frontend",
    reviewBy: "2027-06-30",
  },
  {
    rule: "A1",
    file: "src/components/mail/UnifiedEmailEditor.tsx",
    reason: "邮件编辑器工具条的动作型下拉，不是表单字段",
    owner: "frontend",
    reviewBy: "2027-06-30",
  },
  {
    rule: "A6",
    file: "src/app/(app)/design/page.tsx",
    reason: "控件基准页，需要展示原始设计值作为样张",
    owner: "frontend",
    reviewBy: "2027-06-30",
  },
  {
    rule: "A6",
    file: "src/app/global-error.tsx",
    reason: "全局错误兜底页，内联样式在 CSS 加载失败时仍需可读",
    owner: "frontend",
    reviewBy: "2027-06-30",
  },
];

const FORBIDDEN_ON_CONTROL =
  /(?<![!\w-])(?:bg|border|ring)-(?:white|black|zinc|apple|slate|gray|neutral|rose|emerald|amber|sky|blue|indigo|purple|\[)/g;

const HEX_COLOR_CLASS =
  /\b(?:bg|text|border|ring|shadow|from|to|via|fill|stroke|outline|decoration|placeholder|divide|accent|caret)-\[#[0-9a-fA-F]{3,8}\]/g;
const HEX_COLOR_STYLE =
  /(?:color|background|backgroundColor|borderColor|fill|stroke|boxShadow)\s*:\s*["'`]#[0-9a-fA-F]{3,8}["'`]/g;

const DUPLICATE_COMPONENT_NAMES = new Set([
  "Drawer",
  "Modal",
  "Pagination",
  "EmptyState",
  "Toast",
  "ConfirmDialog",
  "Alert",
]);

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) {
      continue;
    }
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(path, out);
      continue;
    }
    if (/\.(tsx?|jsx?)$/.test(entry.name)) {
      out.push(path);
    }
  }
  return out;
}

function toKey(file) {
  return relative(ROOT, file).split("\\").join("/");
}

/** 取包含 ui-control 的字符串字面量 */
function controlLiterals(source) {
  const literals = [];
  const pattern = /(["'`])([^"'`]*ui-control[^"'`]*)\1/g;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    literals.push(match[2]);
  }
  return literals;
}

function countMatches(source, pattern) {
  const hits = source.match(pattern);
  return hits ? hits.length : 0;
}

/** 仅扫描 UI 代码目录（app / components），排除 API 路由与服务端常量，避免把导出/二维码等算成 UI 裸色值 */
function isUiFile(key) {
  if (key.startsWith("src/app/api/")) return false;
  return key.startsWith("src/app/") || key.startsWith("src/components/");
}

function isAllowlisted(allowlist, rule, file) {
  return allowlist.some((item) => item.rule === rule && item.file === file);
}

/**
 * 扫描全部源码，返回 { [rule]: { files: {file: count}, total } } 与 B 级报告。
 */
function scan(allowlist) {
  const files = walk(SRC);
  const counts = Object.fromEntries(A_RULES.map((rule) => [rule, {}]));
  const bReport = { B1: {}, B2: {}, B3: {}, B4: {}, B5: {}, B6: {} };
  const componentDefs = new Map(); // name -> Map(file, count)

  for (const file of files) {
    const key = toKey(file);
    const source = readFileSync(file, "utf8");
    const add = (rule, amount = 1) => {
      if (amount <= 0) return;
      if (isAllowlisted(allowlist, rule, key)) return;
      counts[rule][key] = (counts[rule][key] ?? 0) + amount;
    };

    // A1 原生 select
    if (!NATIVE_SELECT_ALLOW.has(key)) {
      add("A1", countMatches(source, /<select\b/g));
    }

    // A2 ui-control 叠加配色
    let controlHits = 0;
    for (const literal of controlLiterals(source)) {
      const hits = [
        ...new Set(literal.match(FORBIDDEN_ON_CONTROL) ?? []),
      ];
      controlHits += hits.length;
    }
    add("A2", controlHits);

    // A3 半像素字号
    add("A3", countMatches(source, /text-\[(?:10\.5|11\.5|12\.5|13\.5)px\]/g));

    // A4 任意圆角
    add("A4", countMatches(source, /rounded-\[\d+px\]/g));

    // A5 任意层级
    add("A5", countMatches(source, /z-\[\d+\]/g));

    // A6 裸色值：仅 UI 目录，且只认类名任意值与 style 颜色键
    if (isUiFile(key)) {
      add(
        "A6",
        countMatches(source, HEX_COLOR_CLASS) + countMatches(source, HEX_COLOR_STYLE),
      );
    }

    // A7 同名组件重复定义
    const defPattern = /^(?:export\s+)?(?:async\s+)?function\s+([A-Z][A-Za-z0-9]*)\b/gm;
    let def;
    while ((def = defPattern.exec(source)) !== null) {
      const name = def[1];
      if (!DUPLICATE_COMPONENT_NAMES.has(name)) continue;
      if (!componentDefs.has(name)) componentDefs.set(name, new Map());
      const map = componentDefs.get(name);
      map.set(key, (map.get(key) ?? 0) + 1);
    }

    // B1 自建抽屉：fixed inset-0 + animate-sheet-in，且未引用 Drawer
    if (
      source.includes("fixed inset-0") &&
      source.includes("animate-sheet-in") &&
      !source.includes("@/components/ui/drawer")
    ) {
      bReport.B1[key] = 1;
    }

    // B2 手写分页
    if (
      source.includes("上一页") &&
      source.includes("下一页") &&
      !key.endsWith("components/ui/patterns/pagination.tsx")
    ) {
      bReport.B2[key] = 1;
    }

    // B3 手写确认弹窗
    if (
      (source.includes("confirm-layer") || source.includes("confirm-card")) &&
      !key.startsWith("src/components/ui/")
    ) {
      bReport.B3[key] = 1;
    }

    // B4 原生文件输入（未使用 FileDrop）
    if (!source.includes("FileDrop")) {
      const hits = countMatches(source, /type=["']file["']/g);
      if (hits > 0) bReport.B4[key] = hits;
    }

    // B5 原生日期输入（未使用 DateField）
    if (!source.includes("DateField")) {
      const hits = countMatches(source, /type=["']date["']/g);
      if (hits > 0) bReport.B5[key] = hits;
    }
  }

  // B6（报告项）：同名组件出现在 >1 个文件，仅提示，不进入 A 级基线
  for (const [, map] of componentDefs) {
    if (map.size <= 1) continue;
    for (const [key, amount] of map) {
      bReport.B6[key] = (bReport.B6[key] ?? 0) + amount;
    }
  }

  const rules = {};
  for (const rule of A_RULES) {
    const filesMap = counts[rule];
    const keys = Object.keys(filesMap).sort();
    const sorted = {};
    let total = 0;
    for (const key of keys) {
      sorted[key] = filesMap[key];
      total += filesMap[key];
    }
    rules[rule] = { ruleVersion: RULE_VERSION, total, files: sorted };
  }

  return { rules, bReport };
}

function readBaseline() {
  if (!existsSync(BASELINE_PATH)) {
    return null;
  }
  try {
    return JSON.parse(readFileSync(BASELINE_PATH, "utf8"));
  } catch (error) {
    console.error(`[ui-audit] 基线 JSON 解析失败：${error.message}`);
    process.exit(1);
  }
}

/**
 * 应用迁移映射：只处理中性路径变化。
 * 校验失败视为配置错误，直接返回 errors（调用方必须终止），不再“警告后继续”。
 * 规则见迁移计划 §2.6.1。
 */
function applyMoves(rules, moves) {
  const errors = [];
  if (!Array.isArray(moves) || moves.length === 0) {
    return errors;
  }

  const usedPaths = new Map(); // rule -> Set(path)

  moves.forEach((move, index) => {
    const label = `moves[${index}]`;
    if (!move || typeof move !== "object") {
      errors.push(`${label} 不是对象`);
      return;
    }
    const rule = rules[move.rule];
    if (!rule || !rule.files) {
      errors.push(`${label} 引用未知规则 ${String(move.rule)}`);
      return;
    }

    const normalize = (value) => (Array.isArray(value) ? value : [value]);
    const froms = normalize(move.from);
    const tos = normalize(move.to);
    const isNonEmpty = (value) => typeof value === "string" && value.trim().length > 0;
    if (
      froms.length === 0 ||
      tos.length === 0 ||
      !froms.every(isNonEmpty) ||
      !tos.every(isNonEmpty)
    ) {
      errors.push(`${label} from/to 必须是非空字符串或非空字符串数组`);
      return;
    }
    if (new Set(froms).size !== froms.length || new Set(tos).size !== tos.length) {
      errors.push(`${label} from/to 内部存在重复路径`);
      return;
    }
    const fromSet = new Set(froms);
    if (tos.some((path) => fromSet.has(path))) {
      errors.push(`${label} from 与 to 不得重叠`);
      return;
    }
    const used = usedPaths.get(move.rule) ?? new Set();
    const reused = [...froms, ...tos].filter((path) => used.has(path));
    if (reused.length > 0) {
      errors.push(`${label} 路径被多条映射重复使用：${reused.join(", ")}`);
      return;
    }
    const missing = froms.filter((path) => (rule.files[path] ?? 0) <= 0);
    if (missing.length > 0) {
      errors.push(`${label} from 不在基线或计数为 0：${missing.join(", ")}`);
      return;
    }

    const fromTotal = froms.reduce((sum, path) => sum + (rule.files[path] ?? 0), 0);
    const mergingIntoExisting = tos.some((path) => (rule.files[path] ?? 0) > 0);
    const isOneToOne = froms.length === 1 && tos.length === 1;

    let expected = move.expected;
    if (!expected) {
      if (!isOneToOne || mergingIntoExisting) {
        errors.push(`${label} 拆分/合并或合并到已有目标时必须提供 expected`);
        return;
      }
      expected = { [tos[0]]: fromTotal };
    }
    if (typeof expected !== "object" || Array.isArray(expected)) {
      errors.push(`${label} expected 必须是对象`);
      return;
    }
    const expectedKeys = Object.keys(expected).sort();
    const targetKeys = [...tos].sort();
    if (JSON.stringify(expectedKeys) !== JSON.stringify(targetKeys)) {
      errors.push(`${label} expected 的键必须与 to 完全一致`);
      return;
    }
    if (
      Object.values(expected).some((value) => !Number.isInteger(value) || value < 0)
    ) {
      errors.push(`${label} expected 的值必须是非负整数`);
      return;
    }
    const existingTargetTotal = tos.reduce((sum, path) => sum + (rule.files[path] ?? 0), 0);
    const expectedTotal = Object.values(expected).reduce((sum, value) => sum + value, 0);
    if (expectedTotal !== fromTotal + existingTargetTotal) {
      errors.push(
        `${label} expected 总量校验失败：期望 ${fromTotal} + ${existingTargetTotal}，实际 ${expectedTotal}`,
      );
      return;
    }

    for (const path of froms) {
      delete rule.files[path];
    }
    for (const path of tos) {
      rule.files[path] = expected[path];
    }
    for (const path of [...froms, ...tos]) {
      used.add(path);
    }
    usedPaths.set(move.rule, used);
  });

  return errors;
}

function buildBaseline(current, previous) {
  const previousMoves = previous && Array.isArray(previous.moves) ? previous.moves : [];
  const previousLastMoves =
    previous && Array.isArray(previous.lastMoves) ? previous.lastMoves : [];
  const previousAllowlist =
    previous && Array.isArray(previous.allowlist) ? previous.allowlist : [];

  // 合并默认豁免与历史豁免（按 rule + file 去重）
  const mergedAllowlist = [...previousAllowlist];
  for (const item of DEFAULT_ALLOWLIST) {
    if (!mergedAllowlist.some((row) => row.rule === item.rule && row.file === item.file)) {
      mergedAllowlist.push(item);
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  return {
    version: 1,
    generatedAt: today,
    rules: current.rules,
    moves: [],
    lastMoves: [...previousLastMoves, ...previousMoves].slice(-50),
    allowlist: mergedAllowlist.sort((a, b) =>
      `${a.rule}:${a.file}`.localeCompare(`${b.rule}:${b.file}`),
    ),
  };
}

function ruleTotal(rule) {
  return Object.values(rule.files ?? {}).reduce((sum, value) => sum + value, 0);
}

function printSummary(current, baseline) {
  console.log(`[ui-audit] 基线：scripts/ui-baseline.json${baseline ? `（${baseline.generatedAt}）` : "（未找到）"}`);
  for (const rule of A_RULES) {
    const files = current.rules[rule].files;
    const count = Object.keys(files).length;
    console.log(
      `  ${rule} ${A_LABELS[rule]}：total=${current.rules[rule].total}，files=${count}`,
    );
  }
}

function detectNewViolations(mappedRules, currentRules) {
  const violations = [];
  const reductions = [];

  for (const rule of A_RULES) {
    const baseRule = mappedRules[rule] ?? { total: 0, files: {} };
    const baseFiles = baseRule.files ?? {};
    const currentFiles = currentRules[rule].files;

    for (const [file, count] of Object.entries(currentFiles)) {
      const baseCount = baseFiles[file] ?? 0;
      if (count > baseCount) {
        violations.push({ rule, file, count, baseCount });
      }
    }

    const baseTotal = ruleTotal(baseRule);
    const currentTotal = currentRules[rule].total;
    if (currentTotal < baseTotal) {
      reductions.push({ rule, baseTotal, currentTotal });
    }
  }

  return { violations, reductions };
}

function detectIncreases(mappedRules, currentRules) {
  const increases = [];
  for (const rule of A_RULES) {
    const baseFiles = mappedRules[rule]?.files ?? {};
    const currentFiles = currentRules[rule].files;
    for (const [file, count] of Object.entries(currentFiles)) {
      const base = baseFiles[file] ?? 0;
      if (count > base) {
        increases.push({ rule, file, base, count });
      }
    }
  }
  return increases;
}

/**
 * 本机自检：不修改 src，只在内存中模拟“新增一处 A3 违规”，
 * 验证对比逻辑能发现新增、且不会把历史基线误报为新增。
 */
function runSelfTest(baseline, current, mappedRules) {
  const simulated = JSON.parse(JSON.stringify(current.rules));
  const fakeFile = "src/app/(app)/__ui_audit_self_test__.tsx";
  simulated.A3.files[fakeFile] = 1;
  simulated.A3.total += 1;

  const { violations } = detectNewViolations(mappedRules, simulated);
  const detected = violations.some(
    (item) => item.rule === "A3" && item.file === fakeFile && item.count === 1 && item.baseCount === 0,
  );
  const baselineOnly = detectNewViolations(mappedRules, current.rules).violations.length === 0;

  console.log(`[ui-audit][self-test] 基线：${baseline.generatedAt}`);
  console.log(`[ui-audit][self-test] 模拟新增 A3 违规：${detected ? "PASS" : "FAIL"}`);
  console.log(`[ui-audit][self-test] 现有代码相对基线无新增：${baselineOnly ? "PASS" : "FAIL"}`);

  if (!detected || !baselineOnly) {
    process.exit(1);
  }
}

function main() {
  const baseline = readBaseline();
  const allowlist = [
    ...DEFAULT_ALLOWLIST,
    ...((baseline && Array.isArray(baseline.allowlist)) ? baseline.allowlist : []),
  ];
  const current = scan(allowlist);

  if (WRITE_BASELINE) {
    // 防绕过：写基线前若检测到数量上升，必须显式确认并说明原因
    if (baseline) {
      const mappedForWrite = JSON.parse(JSON.stringify(baseline.rules ?? {}));
      const moveErrors = applyMoves(mappedForWrite, baseline.moves);
      if (moveErrors.length > 0) {
        console.error("[ui-audit] moves 校验失败，已拒绝写入基线：");
        for (const error of moveErrors) {
          console.error(`  - ${error}`);
        }
        process.exit(1);
      }

      const increases = detectIncreases(mappedForWrite, current.rules);
      if (increases.length > 0) {
        console.error("[ui-audit] 检测到基线数量上升：");
        for (const item of increases) {
          console.error(
            `  [${item.rule}] ${item.file}：基线 ${item.base} → 当前 ${item.count}`,
          );
        }
        if (!ACCEPT_INCREASE) {
          console.error("[ui-audit] 已拒绝写入基线。");
          console.error("[ui-audit] 如确认是历史基线的真实变化，请显式确认并说明原因：");
          console.error(
            '  node scripts/ui-audit.mjs --write-baseline --accept-increase --reason "说明原因"',
          );
          process.exit(1);
        }
        if (!REASON) {
          console.error('[ui-audit] 使用 --accept-increase 时必须同时提供 --reason "说明原因"。');
          process.exit(1);
        }
        console.warn(`[ui-audit] 已按人工确认接受基线上升：${REASON}`);
      }
    }

    const next = buildBaseline(current, baseline);
    writeFileSync(BASELINE_PATH, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    console.log(`[ui-audit] 已写入基线：${relative(ROOT, BASELINE_PATH)}`);
    for (const rule of A_RULES) {
      console.log(
        `  ${rule} ${A_LABELS[rule]}：total=${next.rules[rule].total}，files=${Object.keys(next.rules[rule].files).length}`,
      );
    }
    return;
  }

  if (!baseline) {
    console.error("[ui-audit] 未找到 scripts/ui-baseline.json，请先运行：npm run verify:ui:baseline");
    process.exit(1);
  }

  const mappedRules = JSON.parse(JSON.stringify(baseline.rules ?? {}));
  const moveErrors = applyMoves(mappedRules, baseline.moves);
  if (moveErrors.length > 0) {
    console.error("[ui-audit] moves 校验失败（配置错误，需先修复）：");
    for (const error of moveErrors) {
      console.error(`  - ${error}`);
    }
    process.exit(1);
  }

  if (SELF_TEST) {
    runSelfTest(baseline, current, mappedRules);
    return;
  }

  printSummary(current, baseline);

  const { violations, reductions } = detectNewViolations(mappedRules, current.rules);
  for (const item of reductions) {
    console.log(
      `  ${item.rule} 总量下降：${item.baseTotal} → ${item.currentTotal}（可在下次更新基线时下调）`,
    );
  }

  // B 级报告（不阻断）
  const bTotals = Object.fromEntries(
    Object.entries(current.bReport).map(([rule, files]) => [
      rule,
      {
        files: Object.keys(files).length,
        count: Object.values(files).reduce((sum, value) => sum + value, 0),
      },
    ]),
  );
  console.log(
    `[ui-audit] 报告项（B 级，不阻断）：` +
      Object.entries(bTotals)
        .map(([rule, item]) => `${rule}=${item.files} 文件/${item.count} 处`)
        .join("，"),
  );
  if (VERBOSE) {
    for (const [rule, files] of Object.entries(current.bReport)) {
      for (const [file, count] of Object.entries(files)) {
        console.log(`  [${rule}] ${file}（${count}）`);
      }
    }
  }

  if (violations.length === 0) {
    console.log("[ui-audit] 未发现新增的 A 级违规。");
    return;
  }

  console.error(`[ui-audit] 发现 ${violations.length} 处新增 A 级违规：`);
  for (const item of violations) {
    console.error(
      `  [${item.rule}] ${item.file}：当前 ${item.count}，基线 ${item.baseCount}`,
    );
  }
  process.exit(1);
}

main();
