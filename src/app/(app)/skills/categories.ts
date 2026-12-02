/** 技能分类的前端展示文案；后端允许的分类见 src/lib/skills/package.ts */
export const SKILL_CATEGORY_LABEL: Record<string, string> = {
  creation: "创作",
  production: "共用制作能力",
  expert: "专家",
  video: "视频 / 播客",
  knowledge: "知识库",
  music: "音乐",
  tool: "工具",
  learning: "学习提炼",
  teaching: "教学管理",
  finance: "财务",
  admin: "行政",
};

export const SKILL_CATEGORY_OPTIONS = Object.entries(SKILL_CATEGORY_LABEL).map(
  ([value, label]) => ({ value, label }),
);

export function skillCategoryLabel(value: string): string {
  return SKILL_CATEGORY_LABEL[value] ?? value;
}
