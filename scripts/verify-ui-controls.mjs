/**
 * UI 控件守卫：防止输入类控件再次散成「每个页面写一套颜色」。
 *
 * 规则：
 * 1. 业务代码不得直接写原生 <select>，下拉统一走 @/components/ui/select。
 * 2. 带 ui-control 的类名不得再叠加背景 / 描边 / 焦点环颜色类——颜色只由 --control-* 决定。
 *    带 `!` 前缀的显式状态覆盖（如表格错误态）允许，因为它是有意为之的单点覆盖。
 *
 * 只检查「本身包含 ui-control 的那一段类名」，不做跨变量追踪，避免正则猜测导致误报。
 *
 * 运行：npm run verify:ui
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const SRC = resolve(process.cwd(), "src");

/**
 * 允许出现原生 <select> 的文件。
 * reason 必须说明为什么不是「业务表单控件」，避免白名单变永久豁免区。
 */
const NATIVE_SELECT_ALLOW = new Map([
  ["src/components/ui/select.tsx", "全局唯一下拉实现，内部必须是原生 select"],
  [
    "src/components/mail/UnifiedEmailEditor.tsx",
    "邮件编辑器工具条：插入关键词/模板/签名的动作型下拉，不是表单字段",
  ],
]);

/** 控件上禁止叠加的配色类：尺寸、内边距、对齐等布局类不在此列 */
const FORBIDDEN_COLOR =
  /(?<![!\w-])(?:bg|border|ring)-(?:white|black|zinc|apple|slate|gray|neutral|rose|emerald|amber|sky|blue|indigo|purple|\[)/g;

/** 只在 .tsx / .ts 里找，跳过 CSS 与生成物 */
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

/** 取出包含 ui-control 的字符串字面量（含模板串的静态部分） */
function controlLiterals(source) {
  const literals = [];
  const pattern = /(["'`])([^"'`]*ui-control[^"'`]*)\1/g;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    literals.push(match[2]);
  }
  return literals;
}

const problems = [];
const files = walk(SRC);

for (const file of files) {
  const key = relative(process.cwd(), file).split("\\").join("/");
  const source = readFileSync(file, "utf8");

  if (/<select\b/.test(source) && !NATIVE_SELECT_ALLOW.has(key)) {
    const line = source.slice(0, source.search(/<select\b/)).split("\n").length;
    problems.push(`${key}:${line} 使用了原生 <select>，请改用 @/components/ui/select`);
  }

  for (const literal of controlLiterals(source)) {
    const hits = [...new Set(literal.match(FORBIDDEN_COLOR) ?? [])];
    if (hits.length > 0) {
      problems.push(
        `${key} 控件类名叠加了配色：${hits.join(", ")} —— 颜色请只通过 --control-* 变量控制`,
      );
    }
  }
}

for (const [key, reason] of NATIVE_SELECT_ALLOW) {
  console.log(`[SKIP] ${key} :: ${reason}`);
}

if (problems.length > 0) {
  for (const problem of [...new Set(problems)]) {
    console.error(`[FAIL] ${problem}`);
  }
  console.error(`\n[ui-controls] files=${files.length} problems=${problems.length}`);
  process.exitCode = 1;
} else {
  console.log(`\n[ui-controls] files=${files.length} problems=0`);
}
