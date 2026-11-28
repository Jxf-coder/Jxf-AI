import type { Config } from "tailwindcss";

/**
 * 设计令牌映射（P0-2a / P0-2a2）
 *
 * - 原始值统一放在 src/styles/tokens.css；
 * - 这里只做映射，不覆盖 Tailwind 既有 borderRadius / fontSize / zIndex 键，
 *   因此现有 `rounded-xl` 等计算值保持不变；
 * - `apple-*` 使用 RGB 通道变量 + `<alpha-value>`：纯 var() 无法被 Tailwind
 *   解析出 alpha，带透明度修饰符的工具类会整类丢失；通道值见 tokens.css。
 */
const config: Config = {
  content: ["./src/**/*.{ts,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        apple: {
          blue: "rgb(var(--apple-blue-rgb) / <alpha-value>)",
          "blue-hover": "rgb(var(--apple-blue-hover-rgb) / <alpha-value>)",
          "blue-soft": "rgb(var(--apple-blue-soft-rgb) / <alpha-value>)",
          ink: "rgb(var(--apple-ink-rgb) / <alpha-value>)",
          "ink-soft": "rgb(var(--apple-ink-soft-rgb) / <alpha-value>)",
          muted: "rgb(var(--apple-muted-rgb) / <alpha-value>)",
          canvas: "rgb(var(--apple-canvas-rgb) / <alpha-value>)",
          // 列表行悬停提亮：统一面板内不位移、不描边，只做极轻的底色变化
          "hover-tint": "rgb(var(--apple-hover-tint-rgb) / <alpha-value>)",
          // 灰底控件（幽灵按钮 / 文件选择）的悬停与按压底色
          "hover-strong": "rgb(var(--apple-hover-strong-rgb) / <alpha-value>)",
          "hover-deep": "rgb(var(--apple-hover-deep-rgb) / <alpha-value>)",
        },
      },
      borderColor: {
        hairline: "var(--separator)",
      },
      // 仅新增语义键，不改写 xl/lg/md/sm 的既有计算
      borderRadius: {
        hero: "var(--radius-hero)",
        panel: "var(--radius-panel)",
        control: "var(--radius-control)",
        chip: "var(--radius-chip)",
        pill: "var(--radius-pill)",
      },
      // 仅新增语义键，业务仍可继续使用 text-[…]
      fontSize: {
        micro: "var(--font-size-micro)",
        caption: "var(--font-size-caption)",
        table: "var(--font-size-table)",
        body: "var(--font-size-body)",
        title: "var(--font-size-title)",
        card: "var(--font-size-card)",
        page: "var(--font-size-page)",
      },
      // 仅新增语义键，现有 z-30 / z-[80] 不受影响
      zIndex: {
        sticky: "var(--z-sticky)",
        shell: "var(--z-shell)",
        drawer: "var(--z-drawer)",
        dialog: "var(--z-dialog)",
        editor: "var(--z-editor)",
        toast: "var(--z-toast)",
        popover: "var(--z-popover)",
      },
      boxShadow: {
        card: "var(--shadow-card)",
        pill: "var(--shadow-pill)",
        "focus-blue": "var(--shadow-focus-blue)",
      },
      keyframes: {
        "sheet-in": {
          from: { transform: "translateX(100%)" },
          to: { transform: "translateX(0)" },
        },
        // 顶部导航进度条：高延迟链路下点击后立即给出“正在跳转”的反馈
        "nav-progress": {
          "0%": { transform: "translateX(-100%)" },
          "100%": { transform: "translateX(300%)" },
        },
      },
      animation: {
        "sheet-in": "sheet-in 0.26s cubic-bezier(0.25, 0.8, 0.3, 1)",
        "nav-progress": "nav-progress 1.1s ease-in-out infinite",
      },
    },
  },
};

export default config;
