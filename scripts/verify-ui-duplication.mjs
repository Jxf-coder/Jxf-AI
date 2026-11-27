#!/usr/bin/env node
/**
 * B 级重复实现守卫（阶段 6）
 *
 * 只做“基于基线、仅新增阻断”：把当前重复实现登记为基线，之后新增同类写法会使 CI 失败；
 * 报告模式（--report）输出按类型聚合的清单，供 PR 告警与月度/季度趋势使用。
 *
 * 用法：
 *   node scripts/verify-ui-duplication.mjs             # 校验（新增即失败）
 *   node scripts/verify-ui-duplication.mjs --report    # 只打印报告，不阻断
 *   node scripts/verify-ui-duplication.mjs --write-baseline
 */
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const SRC = "src";
const BASELINE = "scripts/ui-duplication-baseline.json";

const RULES = [
  {
    id: "handwritten-dialog",
    label: "手写弹层（未使用 Modal / Drawer / ConfirmDialog）",
    pattern: /role="dialog"/g,
  },
  {
    id: "handwritten-confirm-layer",
    label: "手写确认弹层（confirm-layer）",
    pattern: /className="[^"]*confirm-layer/g,
  },
  {
    id: "handwritten-pager",
    label: "手写分页（上一页 / 下一页）",
    pattern: /(上一页|下一页)/g,
  },
  {
    id: "inline-pulse",
    label: "内联骨架动画（animate-pulse）",
    pattern: /animate-pulse/g,
  },
];

/** 共享组件自身与打印页等既有例外 */
const SKIP_DIRS = new Set([join(SRC, "components", "ui")]);
const SKIP_FILE_SUFFIXES = [".test.tsx", ".test.ts"];

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (!SKIP_DIRS.has(full)) walk(full, out);
    } else if (/\.(tsx|ts)$/.test(entry) && !SKIP_FILE_SUFFIXES.some((suffix) => entry.endsWith(suffix))) {
      out.push(full);
    }
  }
  return out;
}

const files = walk(SRC);
const findings = [];

for (const file of files) {
  const source = readFileSync(file, "utf8");
  const lines = source.split("\n");
  for (const rule of RULES) {
    lines.forEach((line, index) => {
      if (rule.pattern.test(line)) {
        findings.push({
          rule: rule.id,
          file: relative(".", file).split(sep).join("/"),
          line: index + 1,
        });
      }
      rule.pattern.lastIndex = 0;
    });
  }
}

// 固定排序：报告不依赖文件系统遍历顺序，Windows / Linux 生成结果一致
findings.sort(
  (a, b) =>
    a.rule.localeCompare(b.rule) ||
    a.file.localeCompare(b.file) ||
    a.line - b.line,
);

const summary = RULES.map((rule) => ({
  id: rule.id,
  label: rule.label,
  count: findings.filter((item) => item.rule === rule.id).length,
}));

const REPORT_DIR = "docs/ui-infrastructure/reports";

function renderReport() {
  const lines = [
    "# UI 重复实现扫描",
    "",
    `> 生成时间：${new Date().toISOString().slice(0, 10)}（季度/月度归档用）`,
    "",
    "| 规则 | 说明 | 当前处数 |",
    "| --- | --- | --- |",
    ...summary.map((item) => `| ${item.id} | ${item.label} | ${item.count} |`),
    "",
    "## 明细",
    "",
    ...findings.map((item) => `- ${item.rule} · ${item.file}:${item.line}`),
    "",
  ];
  return lines.join("\n");
}

if (process.argv.includes("--report") || process.argv.includes("--write-report")) {
  const report = renderReport();
  console.log(report);
  if (process.argv.includes("--write-report")) {
    mkdirSync(REPORT_DIR, { recursive: true });
    const stamp = new Date().toISOString().slice(0, 7);
    const target = join(REPORT_DIR, `ui-duplication-${stamp}.md`);
    writeFileSync(target, report, "utf8");
    console.log(`[ui-duplication] 报告已写入 ${target}`);
  }
  process.exit(0);
}

if (process.argv.includes("--write-baseline")) {
  writeFileSync(
    BASELINE,
    `${JSON.stringify(
      {
        note: "基线：这些重复实现已存在。只允许减少；新增同类写法会在 CI 失败。修复后请同步下调计数。",
        rules: Object.fromEntries(summary.map((item) => [item.id, item.count])),
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  console.log(`[ui-duplication] baseline 已写入 ${BASELINE}`);
  process.exit(0);
}

let baseline = null;
try {
  baseline = JSON.parse(readFileSync(BASELINE, "utf8"));
} catch {
  console.error(`[ui-duplication] 缺少基线 ${BASELINE}，先运行 --write-baseline`);
  process.exit(1);
}

let failed = false;
for (const item of summary) {
  const allowed = baseline.rules?.[item.id] ?? 0;
  const status = item.count > allowed ? "FAIL" : "OK";
  if (item.count > allowed) failed = true;
  console.log(`[${status}] ${item.id} current=${item.count} baseline=${allowed}`);
}
if (failed) {
  console.error("[ui-duplication] 检测到新增重复实现：请改用共享组件，或说明理由后更新基线");
  process.exit(1);
}
