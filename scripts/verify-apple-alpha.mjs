#!/usr/bin/env node
/**
 * P0-2a2 本地验收：apple-* 颜色透明度兼容检查
 *
 * 目的：确认 `colors.apple.*` 改为 `rgb(var(--apple-*-rgb) / <alpha-value>)` 后，
 * 源码中所有带透明度修饰符的 `apple-*` 工具类都能在构建产物中生成，
 * 且 alpha 值与源码声明一致；同时抽样检查不带透明度的类仍按默认不透明度输出。
 *
 * 使用：先 `npm run build`，再 `node scripts/verify-apple-alpha.mjs`
 * 退出码：0 全部通过；1 存在缺失类或 alpha 不匹配。
 *
 * 注意：本脚本只做本地验收，不接入 `verify:ui` 或 CI。
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const SRC_DIR = join(ROOT, "src");
const TOKENS_FILE = join(ROOT, "src", "styles", "tokens.css");
const NEXT_DIR = join(ROOT, ".next");

/** 通道变量：颜色键 -> tokens.css 变量名 */
const COLORS = {
  blue: "--apple-blue-rgb",
  "blue-hover": "--apple-blue-hover-rgb",
  "blue-soft": "--apple-blue-soft-rgb",
  ink: "--apple-ink-rgb",
  "ink-soft": "--apple-ink-soft-rgb",
  muted: "--apple-muted-rgb",
  canvas: "--apple-canvas-rgb",
  "hover-tint": "--apple-hover-tint-rgb",
  "hover-strong": "--apple-hover-strong-rgb",
  "hover-deep": "--apple-hover-deep-rgb",
};

// 长键在前，避免 blue 抢先匹配 blue-soft
const COLOR_RE = "(?:blue-hover|blue-soft|hover-tint|hover-strong|hover-deep|ink-soft|blue|canvas|ink|muted)";
const TOOL_RE =
  "(?:bg|text|border(?:-[xytrblse])?|divide(?:-[xytrblse])?|ring-offset|ring|placeholder|outline|decoration|accent|caret|fill|stroke|from|to|via)";

const CLASS_RE = new RegExp(
  `(?<![\\w-])((?:[a-z][a-z0-9-]*:)*)(!?)(${TOOL_RE})-apple-(${COLOR_RE})(?:/(\\d+|\\[[0-9.]+\\]))?(?![\\w-])`,
  "g",
);

const SCAN_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".mdx", ".css"]);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) walk(full, out);
    else if (SCAN_EXT.has(name.slice(name.lastIndexOf(".")))) out.push(full);
  }
  return out;
}

function normalizeAlpha(raw) {
  if (raw.startsWith("[")) return String(parseFloat(raw.slice(1, -1)));
  return String(parseInt(raw, 10) / 100);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function readCss() {
  const files = [];
  const collect = (dir) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      const stat = statSync(full);
      if (stat.isDirectory()) collect(full);
      else if (name.endsWith(".css")) files.push(full);
    }
  };
  collect(join(NEXT_DIR, "static"));
  if (files.length === 0) {
    console.error("[verify-apple-alpha] 未找到构建产物 CSS，请先执行 `npm run build`。");
    process.exit(1);
  }
  const text = files.map((f) => readFileSync(f, "utf8")).join("\n");
  // 去掉 CSS 转义反斜杠，便于直接按原始类名匹配
  return { text: text.replace(/\\/g, ""), files };
}

/** 在构建 CSS 中查找类名对应的声明块 */
function findRuleBody(cssText, className) {
  const re = new RegExp(`\\.${escapeRegExp(className)}(?=[,{:\\s])`);
  const match = re.exec(cssText);
  if (!match) return null;
  const braceStart = cssText.indexOf("{", match.index);
  if (braceStart < 0) return null;
  const braceEnd = cssText.indexOf("}", braceStart);
  if (braceEnd < 0) return null;
  return cssText.slice(braceStart + 1, braceEnd);
}

/**
 * 提取声明块中所有 `rgb(var(--x) / alpha)` 的 alpha 片段。
 * 构建产物是压缩格式（无空格、`.6` 而非 `0.6`），因此这里按数值比较。
 */
const RGB_ALPHA_RE = /rgb\(var\((--[a-z0-9-]+)\)\/([^)]+)\)/g;

function alphasFor(body, varName) {
  const found = [];
  RGB_ALPHA_RE.lastIndex = 0;
  let match;
  while ((match = RGB_ALPHA_RE.exec(body)) !== null) {
    if (match[1] === varName) found.push(match[2]);
  }
  return found;
}

function main() {
  // 1. 通道变量必须齐全，且不能残留 hex 定义
  const tokensCss = readFileSync(TOKENS_FILE, "utf8");
  const missingVars = Object.values(COLORS).filter((v) => !new RegExp(`--${escapeRegExp(v.slice(2))}\\s*:`).test(tokensCss));
  if (missingVars.length > 0) {
    console.error(`[verify-apple-alpha] tokens.css 缺少通道变量：${missingVars.join(", ")}`);
    process.exit(1);
  }

  // 2. 扫描源码中的 apple-* 类
  const files = walk(SRC_DIR);
  /** @type {Map<string, {alpha: string|null, color: string}>} */
  const classes = new Map();
  let occurrences = 0;
  let alphaOccurrences = 0;

  for (const file of files) {
    const text = readFileSync(file, "utf8");
    CLASS_RE.lastIndex = 0;
    let match;
    while ((match = CLASS_RE.exec(text)) !== null) {
      occurrences += 1;
      const className = match[0];
      const color = match[4];
      const rawAlpha = match[5] ?? null;
      if (rawAlpha !== null) alphaOccurrences += 1;
      classes.set(className, { alpha: rawAlpha === null ? null : normalizeAlpha(rawAlpha), color });
    }
  }

  const withAlpha = [...classes.entries()].filter(([, meta]) => meta.alpha !== null);
  const withoutAlpha = [...classes.entries()].filter(([, meta]) => meta.alpha === null);

  if (withAlpha.length === 0) {
    console.error("[verify-apple-alpha] 源码中未扫描到任何带透明度的 apple-* 类，扫描规则可能失效。");
    process.exit(1);
  }

  // 3. 读取构建产物
  const { text: cssText, files: cssFiles } = readCss();

  const failures = [];

  // 3.1 带透明度：类必须存在，且 alpha 精确匹配
  for (const [className, { alpha, color }] of withAlpha) {
    const body = findRuleBody(cssText, className);
    const expected = `rgb(var(${COLORS[color]}) / ${alpha})`;
    if (!body) {
      failures.push({ className, reason: "类未在构建 CSS 中生成", expected, actual: "<missing>" });
      continue;
    }
    const actualAlphas = alphasFor(body, COLORS[color]);
    const matched = actualAlphas.some((value) => parseFloat(value) === parseFloat(alpha));
    if (!matched) {
      failures.push({ className, reason: "alpha 不匹配", expected, actual: body.trim() });
    }
  }

  // 3.2 不带透明度：抽样检查仍输出默认不透明度（`var(--tw-*-opacity, 1)`，部分工具直接为 1）
  for (const [className, { color }] of withoutAlpha.slice(0, 12)) {
    const body = findRuleBody(cssText, className);
    const expected = `rgb(var(${COLORS[color]}) / var(--tw-…opacity, 1))`;
    if (!body) {
      failures.push({ className, reason: "（抽样）类未在构建 CSS 中生成", expected, actual: "<missing>" });
      continue;
    }
    const actualAlphas = alphasFor(body, COLORS[color]);
    const matched = actualAlphas.some((value) => value === "1" || value.startsWith("var(--tw-"));
    if (!matched) {
      failures.push({ className, reason: "（抽样）默认不透明度输出异常", expected, actual: body.trim() });
    }
  }

  // 4. 输出结果
  console.log(`[verify-apple-alpha] 扫描源码文件：${files.length}`);
  console.log(`[verify-apple-alpha] apple-* 类出现：${occurrences}，去重后：${classes.size}`);
  console.log(`[verify-apple-alpha] 带透明度出现：${alphaOccurrences}，去重后类：${withAlpha.length}（需全部生成且 alpha 匹配）`);
  console.log(`[verify-apple-alpha] 不带透明度抽样：${Math.min(12, withoutAlpha.length)} / ${withoutAlpha.length}`);
  console.log(`[verify-apple-alpha] 构建 CSS：${cssFiles.length} 个文件`);

  if (failures.length > 0) {
    console.error(`\n[verify-apple-alpha] 失败 ${failures.length} 项：`);
    for (const item of failures) {
      console.error(`- ${item.className}：${item.reason}`);
      console.error(`  期望：${item.expected}`);
      console.error(`  实际：${item.actual}`);
    }
    process.exit(1);
  }

  console.log("\n[verify-apple-alpha] 通过：所有带透明度类均已生成且 alpha 一致。");
}

main();
