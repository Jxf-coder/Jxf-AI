import type { Metadata } from "next";

import {
  badge,
  btnBlue,
  btnDark,
  btnGhost,
  card,
  cardTitle,
  fieldLabel,
  input,
  linkBtn,
  meta,
  pageSubtitle,
  pageTitle,
  pageWrap,
  tabActive,
  tabIdle,
} from "@/components/knowledge/tokens";
import { Select } from "@/components/ui/select";

import { DesignDemos } from "./design-demos";

export const metadata: Metadata = { title: "控件基准" };

/** 行内编辑单元格：与合同 / 报价明细表共用同一串类名 */
const CELL = "ui-control ui-control-sm ui-control-inline h-auto w-full py-1";

const TOKENS: { name: string; value: string; usage: string }[] = [
  { name: "--control-h", value: "2.25rem", usage: "常规控件高度（与 h-9 一致）" },
  { name: "--control-h-touch", value: "2.75rem", usage: "手机端常规控件高度" },
  { name: "--control-radius", value: "0.75rem", usage: "圆角，等同 rounded-xl" },
  { name: "--control-bg", value: "#ffffff", usage: "常规底色" },
  { name: "--control-bg-disabled", value: "#f7f8fa", usage: "禁用底色" },
  { name: "--control-border", value: "#e8e8e8", usage: "静默描边" },
  { name: "--control-border-hover", value: "#d8d8dd", usage: "悬停描边" },
  { name: "--control-border-focus", value: "rgba(0,113,227,0.45)", usage: "聚焦描边" },
  { name: "--control-ring", value: "0 0 0 2px rgba(0,113,227,0.15)", usage: "聚焦软环" },
  { name: "--control-text", value: "#1d1d1f", usage: "文字颜色" },
  { name: "--control-placeholder", value: "#aeaeb2", usage: "占位文字" },
  { name: "--control-px", value: "0.75rem", usage: "左右内边距" },
  { name: "--control-px-icon", value: "2rem", usage: "带图标时左侧留白" },
  { name: "--control-px-select-right", value: "1.875rem", usage: "下拉右侧箭头留白" },
  { name: "--control-font", value: "0.8125rem", usage: "字号" },
  { name: "--control-leading", value: "1.4", usage: "行高" },
  { name: "--control-disabled-opacity", value: "0.6", usage: "禁用透明度" },
  { name: "--control-transition", value: "160ms", usage: "描边 / 底色 / 焦点环过渡" },
];

const STATE_SAMPLES: { name: string; className: string }[] = [
  {
    name: "静默",
    className:
      "border border-[var(--control-border)] bg-[var(--control-bg)] text-[var(--text)]",
  },
  {
    name: "悬停",
    className:
      "border border-[var(--control-border-hover)] bg-[var(--surface-subtle)] text-[var(--text)]",
  },
  {
    name: "聚焦",
    className:
      "border border-[var(--control-border-focus)] bg-[var(--control-bg)] text-[var(--text)] shadow-[var(--control-ring)]",
  },
  {
    name: "禁用",
    className:
      "border border-[var(--control-border)] bg-[var(--control-bg-disabled)] text-[var(--text)] opacity-60",
  },
  {
    name: "错误",
    className:
      "border border-rose-400 bg-rose-50/60 text-[var(--text)] ring-2 ring-rose-300/60",
  },
];

/** 字体阶梯：全部取自 tokens.ts 与现有页面实际用法 */
const TYPE_SCALE: {
  name: string;
  sample: string;
  className: string;
  usage: string;
}[] = [
  {
    name: "页面标题",
    sample: "客户档案",
    className: "text-2xl font-semibold tracking-tight text-zinc-900",
    usage: "pageTitle：每页唯一",
  },
  {
    name: "卡片标题",
    sample: "基本信息",
    className: "text-base font-semibold tracking-tight text-zinc-900",
    usage: "cardTitle：面板 / 卡片",
  },
  {
    name: "分节标题",
    sample: "跟进记录",
    className: "text-[13px] font-semibold text-zinc-900",
    usage: "页内分区、抽屉分组",
  },
  {
    name: "正文",
    sample: "出口公司为华强进出口，付款方式 T/T 30%。",
    className: "text-[13px] leading-relaxed text-zinc-600",
    usage: "说明、摘要、描述",
  },
  {
    name: "表格正文",
    sample: "CT2026110002 · 128,400.00",
    className: "text-[12px] tabular-nums text-zinc-700",
    usage: "表格单元格、金额、编号",
  },
  {
    name: "辅助说明",
    sample: "最后同步于 2 分钟前",
    className: "text-[11px] text-zinc-500",
    usage: "meta / 提示 / 时间戳",
  },
  {
    name: "微标签",
    sample: "状态",
    className:
      "text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-400",
    usage: "表头、字段小标签",
  },
];

/** 动作语法：形状与使用场景 */
const ACTIONS: {
  name: string;
  className: string;
  shape: string;
  usage: string;
}[] = [
  {
    name: "主操作",
    className: btnBlue,
    shape: "12px 矩形 · h-9",
    usage: "保存、提交、查询（每屏主操作唯一）",
  },
  {
    name: "次操作",
    className: btnGhost,
    shape: "12px 矩形 · h-9",
    usage: "取消、重置、打开设置",
  },
  {
    name: "深色操作",
    className: btnDark,
    shape: "12px 矩形 · h-9",
    usage: "导出、打印等低频但需强调",
  },
  {
    name: "文字链接",
    className: linkBtn,
    shape: "无底 · hover 下划线",
    usage: "查看详情、跳转、行内操作",
  },
  {
    name: "危险操作",
    className: `${linkBtn} text-rose-600`,
    shape: "无底 · 语义红",
    usage: "删除、解绑、作废（需二次确认）",
  },
];

/** 状态矩阵：跨元素的状态约定 */
const STATE_MATRIX: {
  element: string;
  rest: string;
  hover: string;
  focus: string;
  disabled: string;
  error: string;
}[] = [
  {
    element: "控件",
    rest: "白底 + 1px #e8e8e8",
    hover: "描边 #d8d8dd",
    focus: "蓝边 + 2px 软环",
    disabled: "浅灰底 + 0.6 透明度",
    error: "!border-rose-400 + 浅红底（单点覆盖）",
  },
  {
    element: "主按钮",
    rest: "bg-apple-blue",
    hover: "bg-apple-blue-hover",
    focus: "全局 2px outline",
    disabled: "opacity-40 + 禁点",
    error: "不适用",
  },
  {
    element: "次按钮",
    rest: "bg-apple-canvas",
    hover: "bg-apple-hover-tint",
    focus: "全局 2px outline",
    disabled: "opacity-40 + 禁点",
    error: "不适用",
  },
  {
    element: "文字链接",
    rest: "text-apple-blue",
    hover: "下划线",
    focus: "全局 2px outline",
    disabled: "opacity-40 + 不换色",
    error: "改用 text-rose-600",
  },
  {
    element: "行内编辑",
    rest: "透明（无描边）",
    hover: "浅灰底 #f7f8fa",
    focus: "白底 + 蓝边 + 软环",
    disabled: "不适用（只读用文本）",
    error: "!border-rose-400",
  },
];

export default function DesignPage() {
  return (
    <div className={pageWrap}>
      <header>
        <h1 className={pageTitle}>控件基准</h1>
        <p className={pageSubtitle}>
          全站输入 / 搜索 / 下拉的唯一视觉基准。改外观只改 <code>globals.css</code> 的{" "}
          <code>--control-*</code>；业务代码只允许追加尺寸、间距与对齐类。
        </p>
      </header>

      {/* 1. 字体阶梯 */}
      <section className={`${card} mt-4`}>
        <h2 className={cardTitle}>字体阶梯</h2>
        <p className={`${meta} mt-1`}>
          只用整像素档：10 / 11 / 12 / 13 / 16 / 24（rem 由根字号缩放）。新增 10.5 / 11.5 /
          12.5 / 13.5 这类半像素档一律不接受。
        </p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b border-hairline text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-400">
                <th className="py-2 pr-4 font-semibold">角色</th>
                <th className="py-2 pr-4 font-semibold">样张</th>
                <th className="py-2 pr-4 font-semibold">类名</th>
                <th className="py-2 font-semibold">使用场景</th>
              </tr>
            </thead>
            <tbody>
              {TYPE_SCALE.map((row) => (
                <tr key={row.name} className="border-b border-hairline last:border-0">
                  <td className="py-2.5 pr-4 whitespace-nowrap text-[11px] text-zinc-500">
                    {row.name}
                  </td>
                  <td className="py-2.5 pr-4 whitespace-nowrap">
                    <span className={row.className}>{row.sample}</span>
                  </td>
                  <td className="py-2.5 pr-4 font-mono text-[11px] text-zinc-600">
                    {row.className}
                  </td>
                  <td className="py-2.5 text-[11px] text-zinc-500">{row.usage}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className={`${meta} mt-3`}>
          金额、编号、时间、计数一律加 <code>tabular-nums</code>，同列对齐。
        </p>
      </section>

      {/* 2. 尺寸档位 */}
      <section className={`${card} mt-4`}>
        <h2 className={cardTitle}>尺寸档位</h2>
        <p className={`${meta} mt-1`}>
          常规控件用于表单与筛选栏；紧凑档只用于表格单元格、编辑器工具条、浮层内搜索与数字小框。
        </p>
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          <label>
            <span className={fieldLabel}>默认 · --control-h</span>
            <input className={input} defaultValue="常规控件" />
          </label>
          <label>
            <span className={fieldLabel}>紧凑 sm · 2rem</span>
            <input className={`${input} ui-control-sm`} defaultValue="表格 / 浮层搜索" />
          </label>
          <label>
            <span className={fieldLabel}>紧凑 xs · 1.75rem</span>
            <input className={`${input} ui-control-xs`} defaultValue="工具条 / 数字小框" />
          </label>
        </div>
      </section>

      {/* 3. 控件家族 */}
      <section className={`${card} mt-4`}>
        <h2 className={cardTitle}>控件家族</h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label>
            <span className={fieldLabel}>单行输入</span>
            <input className={input} placeholder="客户名称" />
          </label>
          <label>
            <span className={fieldLabel}>多行输入</span>
            <textarea className={`${input} min-h-[84px] resize-y`} placeholder="备注" />
          </label>
          <label>
            <span className={fieldLabel}>搜索框（左侧放大镜）</span>
            <input className={`${input} ui-search`} placeholder="搜索编号 / 名称" />
            </label>
          <label>
            <span className={fieldLabel}>原生下拉</span>
            <Select
              field
              defaultValue="all"
              options={[
                { value: "all", label: "全部状态" },
                { value: "open", label: "进行中" },
              ]}
            />
          </label>
        </div>
      </section>

      {/* 3b. 共享组件样张：弹层 / 骨架 / 表格 / 分页 / 空态 / 提示条 */}
      <section className={`${card} mt-4`}>
        <h2 className={cardTitle}>共享组件</h2>
        <p className={`${meta} mt-1`}>
          L1 与 L2 组件的默认态与交互入口。新增共享组件必须在本节出现，否则 <code>verify:ui:catalog</code> 会在 CI 阻断。
        </p>
        <div className="mt-4">
          <DesignDemos />
        </div>
      </section>

      {/* 4. 动作语法 */}
      <section className={`${card} mt-4`}>
        <h2 className={cardTitle}>动作语法</h2>
        <p className={`${meta} mt-1`}>
          动作按钮一律 12px 矩形（与控件同高 h-9）；胶囊只给徽标、页签、筛选片与状态点，不用于动作。
        </p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b border-hairline text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-400">
                <th className="py-2 pr-4 font-semibold">角色</th>
                <th className="py-2 pr-4 font-semibold">样张</th>
                <th className="py-2 pr-4 font-semibold">形状</th>
                <th className="py-2 font-semibold">使用场景</th>
              </tr>
            </thead>
            <tbody>
              {ACTIONS.map((row) => (
                <tr key={row.name} className="border-b border-hairline last:border-0">
                  <td className="py-2.5 pr-4 whitespace-nowrap text-[11px] text-zinc-500">
                    {row.name}
                  </td>
                  <td className="py-2.5 pr-4 whitespace-nowrap">
                    <button type="button" className={row.className}>
                      {row.name}
                    </button>
                  </td>
                  <td className="py-2.5 pr-4 whitespace-nowrap text-[11px] text-zinc-600">
                    {row.shape}
                  </td>
                  <td className="py-2.5 text-[11px] text-zinc-500">{row.usage}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="mt-5 border-t border-hairline pt-4">
          <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-400">
            胶囊的合法用途（非动作）
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <span className={badge("ok")}>已完成</span>
            <span className={badge("blue")}>进行中</span>
            <span className={badge("muted")}>草稿</span>
            <span className="inline-flex items-center gap-1 rounded-full bg-apple-canvas p-1">
              <span className={tabActive}>列表</span>
              <span className={tabIdle}>缩略图</span>
            </span>
            <span className="inline-flex items-center gap-1.5 text-[12px] text-zinc-500">
              <span className="inline-flex h-1.5 w-1.5 rounded-full bg-apple-blue" />
              同步中
            </span>
          </div>
          <p className={`${meta} mt-3`}>
            按钮不做位移、不做悬浮提升阴影；按压反馈只用 <code>active:scale-[0.98]</code>
            （已在 token 内）。
          </p>
        </div>
      </section>

      {/* 5. 表面与层次 */}
      <section className={`${card} mt-4`}>
        <h2 className={cardTitle}>表面与层次</h2>
        <p className={`${meta} mt-1`}>
          三层：L0 页底（光晕）/ L1 页级面板（白 + hairline + shadow-card）/ L2 控件（无阴影）。
          浮层（菜单、抽屉、气泡）用 shadow-pop 一档，不叠加。
        </p>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-hairline p-3">
            <p className="text-[11px] font-semibold text-zinc-700">shadow-card 适用范围</p>
            <ul className="mt-1.5 list-disc pl-4 text-[12px] leading-relaxed text-zinc-500">
              <li>页级 L1 面板，每屏一档；</li>
              <li>抽屉内 section、面板里的子卡一律改 hairline；</li>
              <li>loading 骨架屏保留（不作为层级依据）。</li>
            </ul>
          </div>
          <div className="rounded-xl border border-hairline p-3">
            <p className="text-[11px] font-semibold text-zinc-700">浮层阴影</p>
            <ul className="mt-1.5 list-disc pl-4 text-[12px] leading-relaxed text-zinc-500">
              <li>菜单 / 气泡：shadow-pop；</li>
              <li>抽屉：单侧方向投影，只加一次；</li>
              <li>表格 sticky 列：1px 内阴影提示，不算层级；</li>
              <li>按钮与卡片 hover 不改阴影。</li>
            </ul>
          </div>
        </div>
      </section>

      {/* 5b. 层次样张：直接落在页底上，避免样张自身再套一层卡片阴影 */}
      <div className="mt-4 rounded-2xl border border-dashed border-black/[0.08] bg-[var(--surface-page)] p-5">
        <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-400">
          L0 页底 · --surface-page（光晕由 .app-shell::before 提供，样张内不复现）
        </p>
        <div className="mt-3 rounded-2xl border border-hairline bg-white p-4 shadow-card">
          <p className="text-[11px] font-semibold text-zinc-500">
            L1 页级面板 · border-hairline + shadow-card
          </p>
          <input className={`${input} mt-2`} placeholder="L2 控件：无阴影" />
          <div className="mt-3 rounded-xl border border-hairline p-3">
            <p className="text-[11px] text-zinc-500">
              嵌套容器：只用 hairline，不再叠 shadow-card
            </p>
          </div>
        </div>
      </div>

      {/* 6. 状态矩阵 */}
      <section className={`${card} mt-4`}>
        <h2 className={cardTitle}>状态矩阵</h2>
        <p className={`${meta} mt-1`}>
          控件与按钮必须同时具备静默 / 悬停 / 聚焦 / 禁用；错误态只做单点覆盖，并加 <code>!</code> 前缀。
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b border-hairline text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-400">
                <th className="py-2 pr-4 font-semibold">元素</th>
                <th className="py-2 pr-4 font-semibold">静默</th>
                <th className="py-2 pr-4 font-semibold">悬停</th>
                <th className="py-2 pr-4 font-semibold">聚焦</th>
                <th className="py-2 pr-4 font-semibold">禁用</th>
                <th className="py-2 font-semibold">错误</th>
              </tr>
            </thead>
            <tbody>
              {STATE_MATRIX.map((row) => (
                <tr key={row.element} className="border-b border-hairline last:border-0">
                  <td className="py-2.5 pr-4 whitespace-nowrap text-[11px] font-medium text-zinc-700">
                    {row.element}
                  </td>
                  <td className="py-2.5 pr-4 text-[11px] text-zinc-500">{row.rest}</td>
                  <td className="py-2.5 pr-4 text-[11px] text-zinc-500">{row.hover}</td>
                  <td className="py-2.5 pr-4 text-[11px] text-zinc-500">{row.focus}</td>
                  <td className="py-2.5 pr-4 text-[11px] text-zinc-500">{row.disabled}</td>
                  <td className="py-2.5 text-[11px] text-zinc-500">{row.error}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {STATE_SAMPLES.map((state) => (
            <div key={state.name}>
              <span className={fieldLabel}>{state.name}</span>
              <div
                className={`flex h-9 items-center rounded-xl px-3 text-[13px] ${state.className}`}
              >
                示例内容
              </div>
            </div>
          ))}
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          <label>
            <span className={fieldLabel}>禁用（真实控件）</span>
            <input className={input} defaultValue="不可编辑" disabled />
          </label>
          <label>
            <span className={fieldLabel}>错误态（只覆盖描边与底色）</span>
            <input
              className={`${input} !border-rose-400 `}
              defaultValue="必填项缺失"
              aria-invalid
            />
          </label>
          <div>
            <span className={fieldLabel}>禁用按钮</span>
            <button type="button" className={btnBlue} disabled>
              提交
            </button>
          </div>
        </div>

        <p className={`${meta} mt-3`}>
          键盘焦点：<code>.ui-control</code> 用「蓝边 + 2px 软环」表达，不再叠加全局 outline；
          其余元素沿用全局 <code>:focus-visible</code> 的 2px outline。
        </p>
      </section>

      {/* 7. 行内编辑 */}
      <section className={`${card} mt-4`}>
        <h2 className={cardTitle}>行内编辑</h2>
        <p className={`${meta} mt-1`}>
          表格单元格默认透明，悬停浮现浅灰底，聚焦才出现描边与焦点环；行高不随控件放大。
        </p>
        <div className="mt-4 overflow-hidden rounded-xl border border-hairline">
          <table className="w-full text-left text-[12px]">
            <thead className="bg-apple-canvas/60 text-[11px] text-zinc-500">
              <tr>
                <th className="px-2 py-2 font-medium">产品代码</th>
                <th className="px-2 py-2 font-medium">中文品名</th>
                <th className="px-2 py-2 font-medium">数量</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-t border-hairline">
                <td className="px-2 py-1">
                  <input className={CELL} defaultValue="P-1001" />
                </td>
                <td className="px-2 py-1">
                  <input className={CELL} defaultValue="水性墙漆" />
                </td>
                <td className="px-2 py-1">
                  <input className={CELL} defaultValue="120" />
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* 8. 变量表 */}
      <section className={`${card} mt-4`}>
        <h2 className={cardTitle}>变量表</h2>
        <p className={`${meta} mt-1`}>
          值为名义值（根字号 16px）；实际渲染随根字号流式缩放，控件之间始终等比一致。
        </p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-[12px]">
            <thead className="text-[11px] text-zinc-500">
              <tr className="border-b border-hairline">
                <th className="py-2 pr-4 font-medium">变量</th>
                <th className="py-2 pr-4 font-medium">值</th>
                <th className="py-2 font-medium">用途</th>
              </tr>
            </thead>
            <tbody className="text-zinc-700">
              {TOKENS.map((token) => (
                <tr key={token.name} className="border-b border-hairline last:border-0">
                  <td className="py-2 pr-4 font-mono text-[12px] text-zinc-900">
                    {token.name}
                  </td>
                  <td className="py-2 pr-4 font-mono text-[12px]">{token.value}</td>
                  <td className="py-2 text-zinc-500">{token.usage}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 9. 使用约定 */}
      <section className={`${card} mt-4`}>
        <h2 className={cardTitle}>使用约定</h2>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-[13px] leading-relaxed text-zinc-600">
          <li>
            控件类名只写{" "}
            <code className="whitespace-nowrap font-mono text-[12px] text-zinc-800">ui-control</code>
            （可叠加{" "}
            <code className="whitespace-nowrap font-mono text-[12px] text-zinc-800">ui-control-sm</code>{" "}
            /{" "}
            <code className="whitespace-nowrap font-mono text-[12px] text-zinc-800">ui-control-xs</code>{" "}
            /{" "}
            <code className="whitespace-nowrap font-mono text-[12px] text-zinc-800">ui-control-inline</code>{" "}
            /{" "}
            <code className="whitespace-nowrap font-mono text-[12px] text-zinc-800">ui-search</code>
            ），不要再写 bg / border / ring 系列类。
          </li>
          <li>
            下拉统一用{" "}
            <code className="whitespace-nowrap font-mono text-[12px] text-zinc-800">@/components/ui/select</code>{" "}
            或{" "}
            <code className="whitespace-nowrap font-mono text-[12px] text-zinc-800">SearchableSelect</code>
            ，业务代码不写原生 select。
          </li>
          <li>
            字号只用整像素档（10 / 11 / 12 / 13 / 16 / 24）；不新增 10.5 / 11.5 / 12.5 /
            13.5 等半像素档。
          </li>
          <li>
            动作按钮一律 12px 矩形并与控件同高；胶囊只给徽标、页签、筛选片与状态点。
          </li>
          <li>
            <code className="whitespace-nowrap font-mono text-[12px] text-zinc-800">shadow-card</code>{" "}
            只用于页级 L1 面板；抽屉内 section、嵌套容器改 hairline，loading 骨架例外。
          </li>
          <li>错误、禁用等状态用变量与既有语义类表达；需要单点覆盖时用 ! 前缀并注明原因。</li>
          <li>
            提交前运行{" "}
            <code className="whitespace-nowrap font-mono text-[12px] text-zinc-800">npm run verify:ui</code>
            ，会扫描全仓违规写法并列出文件。
          </li>
        </ol>
      </section>
    </div>
  );
}
