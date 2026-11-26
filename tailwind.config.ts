import type { Config } from "tailwindcss";

/**
 * 设计令牌映射（P0-2a）
 *
 * - 原始值统一放在 src/styles/tokens.css；
 * - 这里只做映射，不覆盖 Tailwind 既有 borderRadius / fontSize / zIndex 键，
 *   因此现有 rounded-xl 等计算值保持不变；
 * - apple-* 颜色暂保留字面量：Tailwind 3 无法对纯 var() 颜色应用透明度修饰符，
 *   而现有代码有 96 处 apple-* 带透明度，Phase 1 不允许视觉变化。
 *   颜色通道化（rgb(var(--…) / <alpha-value>)）作为 P0-2a2 单独验证。
 */
const config: Config = {
  content: ["./src/**/*.{ts,tsx,mdx}"],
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
      },
      animation: {
        "sheet-in": "sheet-in 0.26s cubic-bezier(0.25, 0.8, 0.3, 1)",
      },
    },
  },
};

export default config;
