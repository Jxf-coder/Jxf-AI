/**
 * 知识库 UI 设计令牌（FastGPT 风格 · Apple 极简）
 * 仅为 Tailwind 工具类字符串常量，不含任何业务逻辑。
 */

export const pageWrap = "w-full py-2";
export const headerRow = "flex flex-wrap items-start justify-between gap-5";
export const pageTitle = "text-2xl font-semibold tracking-tight text-zinc-900";
export const pageSubtitle = "mt-2 max-w-2xl text-[13px] leading-relaxed text-zinc-500";

/** 390px：两行胶囊；≥640px：单行胶囊并允许横向滚动 */
export const tabBar =
  "mt-5 flex max-w-full flex-wrap items-center gap-1 rounded-2xl bg-apple-canvas p-1 sm:inline-flex sm:flex-nowrap sm:overflow-x-auto sm:rounded-full [scrollbar-width:none]";
export const tabActive =
  "whitespace-nowrap rounded-full bg-apple-blue-soft px-3 py-1.5 text-[13px] font-semibold text-apple-blue sm:px-4";
export const tabIdle =
  "whitespace-nowrap rounded-full px-3 py-1.5 text-[13px] font-medium text-zinc-600 transition-colors hover:text-zinc-900 sm:px-4";

/** 板块级导航（外贸CRM 下的客户 / 产品 / …）：下划线式，与页内控件拉开层级 */
export const sectionNav = "flex flex-wrap items-center gap-x-6 border-b border-black/[0.06]";
export const sectionNavActive =
  "relative flex h-10 items-center text-[14px] font-semibold text-zinc-900";
export const sectionNavIdle =
  "relative flex h-10 items-center text-[14px] font-medium text-zinc-500 transition-colors hover:text-zinc-900";

/** 页内视图切换：分段控件（灰底容器 + 白底高亮），刻意区别于页签 */
export const segmented = "inline-flex items-center gap-1 rounded-xl bg-apple-canvas p-1";
export const segmentedActive =
  "rounded-lg bg-white px-3.5 py-1.5 text-[12px] font-semibold text-zinc-900 shadow-sm";
export const segmentedIdle =
  "rounded-lg px-3.5 py-1.5 text-[12px] font-medium text-zinc-500 transition-colors hover:text-zinc-900";

/** 详情页内页签：小号下划线 + 横向滚动，页签多时只滚动不换行 */
export const subNavScroll = "mt-5 overflow-x-auto [scrollbar-width:none]";
export const subNavTrack = "flex min-w-max items-center gap-5 border-b border-black/[0.06]";
export const subNavActive =
  "-mb-px whitespace-nowrap border-b-2 border-zinc-900 pb-2.5 text-[13px] font-semibold text-zinc-900";
export const subNavIdle =
  "-mb-px whitespace-nowrap border-b-2 border-transparent pb-2.5 text-[13px] font-medium text-zinc-500 transition-colors hover:text-zinc-900";

/** 卡片外壳：白底 + 发丝描边 + 柔和阴影；不含外边距与内边距，由调用方追加 */
export const cardSurface = "rounded-2xl border border-hairline bg-white shadow-card";
export const card = "mb-4 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-6";
/**
 * 可交互卡片的克制悬浮：只过渡描边与柔和阴影，不位移。
 * 纯展示的静态卡片不要引用，避免误导点击预期。
 */
export const cardHover =
  "transition-[border-color,box-shadow,transform] duration-200 hover:border-black/[0.08] hover:shadow-[0_4px_16px_-12px_rgba(0,0,0,0.18)]";
export const cardHead = "mb-3 flex items-baseline justify-between gap-4";
export const cardTitle = "text-base font-semibold tracking-tight text-zinc-900";
export const cardDesc = "mb-4 text-[13px] leading-relaxed text-zinc-500";
export const divider = "my-4 h-px bg-black/[0.04]";

/**
 * 旧 `.card` 页面面板（健康检查 / 权限中心 / 组织架构的整块内容区）：
 * 复用 cardSurface 外壳，保留原有的 1.375rem/1.5rem 内边距与 1.125rem 下边距。
 */
export const cardPanel = `${cardSurface} mb-[1.125rem] px-6 py-[1.375rem]`;
export const cardPanelTitle =
  "mb-3.5 text-base font-semibold tracking-[-0.01em] text-[color:var(--text)]";
export const cardPanelDivider = "my-[1.125rem] h-px bg-[var(--separator)]";

/**
 * 数据表格：统一面板内用发丝线分隔同级行（`divide-y`），悬停只提亮底色。
 * 行不位移、不加边框，避免把"可读表格"变成"碎片卡片墙"。
 */
export const tableRow = "group grid items-center py-2.5 transition-colors hover:bg-apple-hover-tint";
/** 表格右侧固定操作列：跟随行悬停同步底色，并用内阴影压出发丝分隔 */
export const tableStickyCell =
  "sticky right-0 z-10 flex items-center justify-end bg-white pl-2 shadow-[inset_1px_0_0_rgba(0,0,0,0.04)] transition-colors group-hover:bg-apple-hover-tint";
/** <th> 右侧固定操作列：发丝内阴影分隔，背景与表头一致 */
export const tableStickyTh =
  "sticky right-0 z-[2] bg-white shadow-[inset_1px_0_0_rgba(0,0,0,0.05)]";
/** <td> 右侧固定操作列：跟随行悬停同步底色，内边距由各表自行补 */
export const tableStickyTd =
  "sticky right-0 z-[2] bg-white shadow-[inset_1px_0_0_rgba(0,0,0,0.05)] transition-colors group-hover:bg-apple-hover-tint";

export const formGrid = "grid gap-3.5 sm:grid-cols-2";
/** 单列堆叠表单：与旧 .form-grid 同栅格（grid + 0.75rem 行距），字段与控件用 formLabel / input */
export const formStack = "grid gap-3";
/** 堆叠表单里的字段标签：文字在上、控件在下 */
export const formLabel =
  "grid gap-1.5 text-[0.75rem] font-medium text-[color:var(--text-secondary)]";
export const fieldLabel = "mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-zinc-500";
/**
 * 全站控件统一规格（v2）：统一由 globals.css 的 `.ui-control` 提供，
 * 36px 高、白底、极浅描边 #e8e8e8、12px 圆角、13px/1.4 文字。
 * 业务层只追加宽度 / 外边距等布局类，不再复写背景、描边、高度。
 * input 统一带 w-full；固定宽度场景改用 inputInline。
 */
export const input = "ui-control w-full";
export const inputInline = "ui-control";
/** 确认弹窗内的补充输入（如驳回原因）：小号次要文字标签 + 控件纵向排列 */
export const confirmField =
  "mt-3.5 grid gap-1.5 text-[0.75rem] text-[color:var(--text-secondary)]";

/** 页面级提示条：错误（块级说明）与信息（左侧文案 + 右侧操作） */
export const alertError =
  "mb-[1.125rem] rounded-control bg-[rgba(255,59,48,0.1)] px-4 py-3 text-[0.8125rem] text-[var(--error)]";
export const alertInfo =
  "mb-4 flex items-center justify-between gap-3 rounded-control bg-[rgba(0,113,227,0.1)] px-4 py-3 text-[0.8125rem] text-[rgb(10,99,196)]";
/** 查重硬拦截命中时：字段描边转红，错误原因统一显示在弹窗底部按钮左侧 */
export const inputInvalid = "border-rose-400 ring-2 ring-rose-100";
export const fileInput =
  "w-full rounded-2xl bg-apple-canvas px-3 py-2 text-[13px] text-zinc-600 file:mr-3 file:rounded-xl file:border-0 file:bg-apple-hover-strong file:px-3.5 file:py-1.5 file:text-[12px] file:font-medium file:text-zinc-900 hover:file:bg-apple-hover-deep";

export const actions = "mt-4 flex flex-wrap items-center gap-2.5";
/** 按钮与控件同高：h-9 = 2.25rem，和 .ui-control 的高度变量完全一致 */
const btn =
  "inline-flex h-9 items-center gap-1.5 rounded-xl px-4 text-[13px] font-medium transition-all duration-200 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100";
export const btnDark = `${btn} bg-zinc-900 text-white hover:bg-black`;
export const btnBlue = `${btn} bg-apple-blue text-white hover:bg-apple-blue-hover`;
export const btnGhost = `${btn} bg-apple-canvas text-zinc-800 hover:bg-apple-hover-strong`;
export const linkBtn =
  "rounded-lg px-1 py-1 text-[13px] text-apple-blue transition-opacity hover:underline hover:opacity-75 disabled:cursor-default disabled:text-zinc-500 disabled:no-underline";

export type Tone = "ok" | "warn" | "error" | "blue" | "muted";
const badgeBase =
  "inline-flex items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-medium";
const badgeTones: Record<Tone, string> = {
  ok: "border-emerald-100 bg-emerald-50 text-emerald-600",
  warn: "border-amber-100 bg-amber-50 text-amber-600",
  error: "border-rose-100 bg-rose-50 text-rose-600",
  blue: "border-apple-blue/15 bg-apple-blue-soft text-apple-blue",
  muted: "border-black/[0.04] bg-apple-canvas text-zinc-500",
};
export function badge(tone: Tone = "muted"): string {
  return `${badgeBase} ${badgeTones[tone]}`;
}

/** 客户等级色阶：A 紫 / B 蓝 / C 灰 / D 常规黑，与 L1/L2/L3 的视觉约定一致 */
export function gradeBadge(grade: string): string {
  const tone =
    grade === "A"
      ? "border-purple-100 bg-purple-50 text-purple-600"
      : grade === "B"
        ? "border-blue-100 bg-blue-50 text-blue-600"
        : grade === "C"
          ? "border-slate-200 bg-slate-100 text-slate-600"
          : "border-black/[0.04] bg-apple-canvas text-zinc-900";
  return `${badgeBase} ${tone}`;
}
export const badgeActive =
  "inline-flex items-center whitespace-nowrap rounded-full border border-apple-blue/15 bg-apple-blue-soft px-2.5 py-0.5 text-[11px] font-semibold text-apple-blue";
export const badgeRow = "mb-3 flex flex-wrap items-center gap-1.5";

export const emptyState =
  "rounded-2xl bg-apple-canvas px-4 py-8 text-center text-[13px] leading-relaxed text-zinc-500";
const alertBase = "mb-4 rounded-2xl border px-4 py-3 text-[13px] leading-relaxed";
export function alert(tone: "info" | "error" = "info"): string {
  return `${alertBase} ${
    tone === "error"
      ? "border-rose-100 bg-rose-50 text-rose-600"
      : "border-apple-blue/10 bg-apple-blue-soft text-[#0a63c4]"
  }`;
}

export const bodyText = "whitespace-pre-wrap break-words text-sm leading-relaxed text-zinc-600";
export const evidenceList = "mt-2 flex list-none flex-col gap-2 p-0";
export const evidenceItem = "flex flex-col gap-1 rounded-xl bg-apple-canvas px-3.5 py-3";
export const quote = "break-words text-[13px] leading-relaxed text-zinc-900";
export const meta = "text-[11px] text-zinc-500";
export const inline = "inline-flex flex-wrap items-center gap-2";
