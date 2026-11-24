import type { Config } from "tailwindcss";

/**
 * 设计令牌（FastGPT 风格 · Apple 极简）
 * - 主工作区纯白 / 二级导航冷灰 #f7f8fa
 * - 分割线极细：rgba(0,0,0,0.04)
 * - 激活态：浅蓝胶囊 #eff4ff + 苹果蓝字 #0071e3
 */
const config: Config = {
  content: ["./src/**/*.{ts,tsx,mdx}"],
  // 兼容类由原项目组件直接使用，尚未出现在 src 中，先加入白名单避免被裁剪
  safelist: ["lx-card", "lx-btn", "lx-btn-primary", "lx-btn-ghost", "lx-input"],
  theme: {
    extend: {
      colors: {
        apple: {
          blue: "#0071e3",
          "blue-hover": "#0077ed",
          "blue-soft": "#eff4ff",
          ink: "#1d1d1f",
          "ink-soft": "#3a3a3c",
          muted: "#86868b",
          canvas: "#f7f8fa",
          // 列表行悬停提亮：统一面板内不位移、不描边，只做极轻的底色变化
          "hover-tint": "#fbfbfd",
          // 灰底控件（幽灵按钮 / 文件选择）的悬停与按压底色
          "hover-strong": "#eef0f4",
          "hover-deep": "#e6e9ee",
        },
      },
      borderColor: {
        hairline: "rgba(0, 0, 0, 0.04)",
      },
      boxShadow: {
        card: "0 1px 2px rgba(0, 0, 0, 0.03), 0 16px 40px -24px rgba(0, 0, 0, 0.18)",
        pill: "0 1px 2px rgba(0, 0, 0, 0.06)",
        "focus-blue": "0 0 0 3px rgba(0, 113, 227, 0.18)",
      },
      keyframes: {
        "sheet-in": {
          from: { transform: "translateX(100%)" },
          to: { transform: "translateX(0)" },
        },
      },
      animation: {
        "sheet-in": "sheet-in 0.26s cubic-bezier(0.25, 0.8, 0.3, 1)",
      },
    },
  },
};

export default config;
