#!/usr/bin/env node
/**
 * /design 覆盖守卫（阶段 6，C 级报告 + 新增阻断）
 *
 * 规则（与迁移计划 10.1 的“基于基线，仅新增”一致）：
 * - 扫描 `src/components/ui/*.tsx` 导出的组件名；
 * - `/design` 页面文本中出现该名字 → 视为已覆盖；
 * - 未覆盖但已登记在 `scripts/ui-design-baseline.json` → 允许（历史缺口）；
 * - 未覆盖且不在基线 → 失败，提示把示例补进 `/design` 或说明理由后登记基线。
 *
 * 用法：
 *   node scripts/verify-ui-catalog.mjs            # 校验
 *   node scripts/verify-ui-catalog.mjs --write-baseline  # 生成/更新基线
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const UI_DIR = "src/components/ui";
const DESIGN_DIR = "src/app/(app)/design";
const BASELINE = "scripts/ui-design-baseline.json";

const NAME_RE = /export (?:function|const) ([A-Z][A-Za-z0-9_]*)/g;
const names = new Set();

/** 图标集与内部实现不属于 /design 需要展示的“可视组件” */
const SKIP_FILES = new Set(["icons.tsx"]);
const SKIP_NAMES = new Set(["Overlay", "ToastViewport"]);

for (const file of readdirSync(UI_DIR)) {
  if (!file.endsWith(".tsx") || file.endsWith(".test.tsx")) continue;
  if (SKIP_FILES.has(file)) continue;
  const source = readFileSync(join(UI_DIR, file), "utf8");
  for (const match of source.matchAll(NAME_RE)) {
    const name = match[1];
    if (name.endsWith("_CLASS") || SKIP_NAMES.has(name)) continue;
    names.add(name);
  }
}

const design = (() => {
  try {
    return readdirSync(DESIGN_DIR)
      .filter((file) => file.endsWith(".tsx"))
      .map((file) => readFileSync(join(DESIGN_DIR, file), "utf8"))
      .join("\n");
  } catch {
    return null;
  }
})();
if (design === null) {
  console.log(`[ui-catalog] 未找到 ${DESIGN_DIR}，跳过（design 页尚未入库）`);
  process.exit(0);
}
const covered = new Set([...names].filter((name) => design.includes(name)));
const missing = [...names].filter((name) => !covered.has(name)).sort();

if (process.argv.includes("--write-baseline")) {
  writeFileSync(
    BASELINE,
    `${JSON.stringify(
      {
        note: "历史缺口：这些 L1 组件尚未在 /design 出现。修复后请从本文件移除；新增组件不得直接登记。",
        components: missing,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  console.log(`[ui-catalog] baseline 已写入 ${BASELINE}，共 ${missing.length} 项`);
  process.exit(0);
}

let baseline = { components: [] };
try {
  baseline = JSON.parse(readFileSync(BASELINE, "utf8"));
} catch {
  console.error(`[ui-catalog] 缺少基线文件 ${BASELINE}，先运行 --write-baseline`);
  process.exit(1);
}

const allowed = new Set(baseline.components ?? []);
const violations = missing.filter((name) => !allowed.has(name));

console.log(
  `[ui-catalog] components=${names.size} covered=${covered.size} baseline=${allowed.size} new-violations=${violations.length}`,
);
for (const name of violations) {
  console.log(`  [FAIL] ${name} 未在 /design 出现，也未登记基线`);
}
if (violations.length > 0) {
  console.error("[ui-catalog] 请在 src/app/(app)/design/page.tsx 补充示例后再提交");
  process.exit(1);
}
