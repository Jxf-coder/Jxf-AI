/**
 * M3 结果预算纯函数自检（不连数据库、不发网络请求）。
 *
 * 验证：阈值解析与收敛、未超限不截断、超限保留头部并写明省略量、总长不超预算、emoji 不被切半。
 * 运行：npm run test:mcp-budget
 */
import { textBudgetChars, truncateToolText } from "../src/lib/mcp/result-budget.ts";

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

// 阈值解析
check("未设置时使用默认 50000", textBudgetChars(undefined) === 50_000);
check("空串使用默认 50000", textBudgetChars("") === 50_000);
check("非法值使用默认 50000", textBudgetChars("abc") === 50_000);
check("低于下限收敛到 1000", textBudgetChars("10") === 1_000);
check("高于上限收敛到 1000000", textBudgetChars("99999999") === 1_000_000);
check("合法值原样采用", textBudgetChars("30000") === 30_000);

// 未超限
const untouched = truncateToolText("hello 世界", 1_000);
check("未超限不标记截断", untouched.truncated === false);
check("未超限文本完全一致", untouched.text === "hello 世界");
check("未超限省略数为 0", untouched.omittedChars === 0);
check("未超限记录原始长度", untouched.originalChars === 8, `len=${untouched.originalChars}`);

const exact = truncateToolText("a".repeat(1_000), 1_000);
check("恰好等于预算不截断", exact.truncated === false && exact.text.length === 1_000);

// 超限
const source = "b".repeat(2_000);
const budgeted = truncateToolText(source, 1_000);
check("超限标记截断", budgeted.truncated === true);
check("截断后总长不超过预算", budgeted.text.length <= 1_000, `len=${budgeted.text.length}`);
check("记录原始长度", budgeted.originalChars === 2_000);
check("保留头部内容", budgeted.text.startsWith("b".repeat(100)));
check("附有截断说明", budgeted.text.includes("结果已截断"));
check("说明包含省略字符数", budgeted.text.includes(`省略 ${budgeted.omittedChars} 字符`));
const kept = budgeted.text.slice(0, budgeted.text.indexOf("\n\n[结果已截断"));
check("省略数等于被裁掉的正文长度", budgeted.omittedChars === 2_000 - kept.length);
check("保留数 + 省略数 = 原始长度", kept.length + budgeted.omittedChars === 2_000);

// emoji 边界：按 UTF-16 截断时不能留下孤立代理项
const emojiText = "🙂".repeat(600);
const emojiBudget = truncateToolText(emojiText, 1_001);
const emojiKept = emojiBudget.text.slice(0, emojiBudget.text.indexOf("\n\n[结果已截断"));
check("emoji 未被切成半个字符", emojiKept.length % 2 === 0 && /^🙂+$/u.test(emojiKept), `keptLen=${emojiKept.length}`);
check("emoji 截断后仍不超预算", emojiBudget.text.length <= 1_001, `len=${emojiBudget.text.length}`);

// 极小预算：仍保证有说明且不超预算
const tiny = truncateToolText("x".repeat(5_000), 1_000);
check("最小合法预算仍不超限", tiny.text.length <= 1_000 && tiny.truncated === true, `len=${tiny.text.length}`);

if (failed > 0) {
  console.error(`\n${failed} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\nall passed (${passed})`);
