/**
 * 技能提示词装配（纯函数，无数据库依赖）。
 *
 * 从 `src/lib/skills.ts` 拆出，供执行器复用，避免 skills.ts ↔ executor 的循环引用。
 */

/** 技能提示词与输入总长的旧上限；契约未声明时按此兜底 */
export const MAX_PROMPT_INPUT = 12_000;

/** 把契约输入（可含数字/布尔）转成提示词模板需要的字符串键值 */
export function toPromptInput(input: Record<string, unknown>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined || value === null) {
      result[key] = "";
      continue;
    }
    result[key] = typeof value === "string" ? value : JSON.stringify(value);
  }
  return result;
}

/** 纯函数：把技能输入拼成用户消息，便于测试与复用 */
export function buildSkillPrompt(
  skillKey: string,
  input: Record<string, string>,
): string {
  if (skillKey === "customer-research") {
    const company = (input.companyName ?? "").trim();
    const notes = (input.notes ?? "").trim();
    return [
      `公司全称：${company || "（未填写）"}`,
      notes ? `补充要求：${notes}` : "补充要求：无",
      "请严格按七节结构输出；没有来源的格子留空，价格/信用/纠纷写「未核实」。",
    ].join("\n");
  }
  if (skillKey === "ima-knowledge") {
    return [
      `建库用途：${(input.purpose ?? "").trim() || "（未填写）"}`,
      `资料类型：${(input.materials ?? "").trim() || "（未填写）"}`,
      `权限角色：${(input.roles ?? "").trim() || "（未填写）"}`,
      `主要提问：${(input.question ?? "").trim() || "（未填写）"}`,
      "请输出：建议进哪个库、目录两级怎么放、谁有什么权限、一条可直接用的提问、还没定的缺口。",
    ].join("\n");
  }
  return Object.entries(input)
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n");
}

/** 纯函数：把模型输出收成结构化结果（Markdown 全文 + 摘要） */
export function summarizeSkillOutput(text: string): { text: string; summary: string } {
  const trimmed = text.trim();
  const firstLine = trimmed.split("\n").find((line) => line.trim().length > 0) ?? "";
  return { text: trimmed, summary: firstLine.slice(0, 120) };
}
