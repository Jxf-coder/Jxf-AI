"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import Link from "next/link";

import type { WorkbenchTrendPoint } from "./widgets";

/** 时间范围预设：与服务端按日数据配合，在前端即时聚合 */
type PresetKey = "7d" | "month" | "lastMonth" | "3m" | "6m" | "1y" | "custom";

const PRESETS: { key: PresetKey; label: string }[] = [
  { key: "7d", label: "过去七天" },
  { key: "month", label: "本月" },
  { key: "lastMonth", label: "上个月" },
  { key: "3m", label: "近三个月" },
  { key: "6m", label: "近半年" },
  { key: "1y", label: "近一年" },
];

const DAY_MS = 24 * 3600 * 1000;
/** 超过该跨度自动按月聚合，否则按天 */
const DAY_BUCKET_LIMIT = 45;

function parseDay(key: string): Date {
  const [year, month, day] = key.split("-").map((part) => Number(part));
  return new Date(year, (month || 1) - 1, day || 1);
}

function dayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function addDays(date: Date, amount: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + amount);
  return next;
}

function addMonths(date: Date, amount: number): Date {
  return new Date(date.getFullYear(), date.getMonth() + amount, 1);
}

function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function endOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0);
}

function diffDays(start: Date, end: Date): number {
  return Math.round((end.getTime() - start.getTime()) / DAY_MS);
}

function presetRange(key: PresetKey, today: Date): { start: Date; end: Date } {
  if (key === "7d") {
    return { start: addDays(today, -6), end: today };
  }
  if (key === "lastMonth") {
    const target = addMonths(today, -1);
    return { start: startOfMonth(target), end: endOfMonth(target) };
  }
  if (key === "3m") {
    return { start: startOfMonth(addMonths(today, -2)), end: today };
  }
  if (key === "6m") {
    return { start: startOfMonth(addMonths(today, -5)), end: today };
  }
  if (key === "1y") {
    return { start: startOfMonth(addMonths(today, -11)), end: today };
  }
  return { start: startOfMonth(today), end: today };
}

function formatMoney(value: number): string {
  return value.toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** 坐标轴与提示里用的紧凑金额：1.2 万 / 3,400 */
function compactMoney(value: number): string {
  if (value >= 100000000) {
    return `${(value / 100000000).toFixed(1)} 亿`;
  }
  if (value >= 10000) {
    return `${(value / 10000).toFixed(1)} 万`;
  }
  return Math.round(value).toLocaleString("zh-CN");
}

interface Bucket {
  key: string;
  label: string;
  amount: number;
  orders: number;
}

function buildTrend(points: WorkbenchTrendPoint[], start: Date, end: Date) {
  const startKey = dayKey(start);
  const endKey = dayKey(end);
  const span = diffDays(start, end) + 1;
  const bucket: "day" | "month" = span <= DAY_BUCKET_LIMIT ? "day" : "month";

  const daily = new Map<string, { amount: number; orders: number }>();
  for (const point of points) {
    if (point.day < startKey || point.day > endKey) {
      continue;
    }
    daily.set(point.day, { amount: Number(point.amountCny || 0), orders: point.orders });
  }

  const items: Bucket[] = [];

  if (bucket === "day") {
    for (let cursor = new Date(start); cursor <= end; cursor = addDays(cursor, 1)) {
      const key = dayKey(cursor);
      const value = daily.get(key);
      items.push({
        key,
        label: `${cursor.getMonth() + 1}/${cursor.getDate()}`,
        amount: value?.amount ?? 0,
        orders: value?.orders ?? 0,
      });
    }
  } else {
    const lastMonth = startOfMonth(end);
    for (let cursor = startOfMonth(start); cursor <= lastMonth; cursor = addMonths(cursor, 1)) {
      const monthStart = cursor < start ? start : cursor;
      const monthEnd = endOfMonth(cursor) > end ? end : endOfMonth(cursor);
      let amount = 0;
      let orders = 0;
      for (let day = new Date(monthStart); day <= monthEnd; day = addDays(day, 1)) {
        const value = daily.get(dayKey(day));
        if (value) {
          amount += value.amount;
          orders += value.orders;
        }
      }
      items.push({
        key: `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}`,
        label: `${String(cursor.getFullYear()).slice(2)}/${String(cursor.getMonth() + 1).padStart(2, "0")}`,
        amount,
        orders,
      });
    }
  }

  const totalAmount = items.reduce((sum, item) => sum + item.amount, 0);
  const totalOrders = items.reduce((sum, item) => sum + item.orders, 0);
  const maxAmount = items.reduce((max, item) => Math.max(max, item.amount), 0);

  return { bucket, items, totalAmount, totalOrders, maxAmount };
}

const CHART_WIDTH = 720;
const CHART_HEIGHT = 240;
const PAD = { left: 56, right: 16, top: 18, bottom: 30 };

const dateInputClass =
  "h-8 rounded-lg bg-apple-canvas px-2 text-[11px] tabular-nums text-zinc-700 outline-none transition-colors focus:bg-white focus:ring-2 focus:ring-apple-blue/20";

/**
 * 成交趋势：近一年按日数据由服务端一次读出，前端按预设/自定义时间即时聚合；
 * 跨度 ≤45 天按天展示，否则按月展示。纯 SVG 绘制，不引入图表库。
 */
export function WorkbenchTrend({
  points,
  todayKey,
}: {
  points: WorkbenchTrendPoint[];
  todayKey: string;
}) {
  const today = useMemo(() => parseDay(todayKey), [todayKey]);
  const earliest = useMemo(() => addDays(today, -365), [today]);
  const earliestKey = dayKey(earliest);

  const [preset, setPreset] = useState<PresetKey>("month");
  const [range, setRange] = useState(() => presetRange("month", parseDay(todayKey)));
  const [hover, setHover] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [chartWidth, setChartWidth] = useState(CHART_WIDTH);

  // viewBox 宽度跟随容器实际像素，避免 meet 缩放导致悬浮提示位置偏移
  useEffect(() => {
    const element = containerRef.current;
    if (!element) {
      return;
    }
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      if (width > 0) {
        setChartWidth(Math.round(width));
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const trend = useMemo(() => buildTrend(points, range.start, range.end), [points, range]);

  function choosePreset(key: PresetKey) {
    setPreset(key);
    setRange(presetRange(key, today));
    setHover(null);
  }

  function updateBound(which: "start" | "end", value: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return;
    }
    let start = which === "start" ? parseDay(value) : range.start;
    let end = which === "end" ? parseDay(value) : range.end;
    if (start < earliest) {
      start = earliest;
    }
    if (end > today) {
      end = today;
    }
    if (start > end) {
      if (which === "start") {
        end = start;
      } else {
        start = end;
      }
    }
    setRange({ start, end });
    setPreset("custom");
    setHover(null);
  }

  const innerWidth = chartWidth - PAD.left - PAD.right;
  const innerHeight = CHART_HEIGHT - PAD.top - PAD.bottom;
  const count = trend.items.length;
  const baseline = PAD.top + innerHeight;
  const scaleMax = trend.maxAmount > 0 ? trend.maxAmount : 1;

  function xAt(index: number): number {
    if (count <= 1) {
      return PAD.left + innerWidth / 2;
    }
    return PAD.left + (innerWidth * index) / (count - 1);
  }

  function yAt(value: number): number {
    return PAD.top + innerHeight * (1 - value / scaleMax);
  }

  const linePath = trend.items
    .map((item, index) => `${index === 0 ? "M" : "L"}${xAt(index).toFixed(1)},${yAt(item.amount).toFixed(1)}`)
    .join(" ");
  const areaPath =
    count > 0
      ? `${linePath} L${xAt(count - 1).toFixed(1)},${baseline} L${xAt(0).toFixed(1)},${baseline} Z`
      : "";

  const xLabelIndexes =
    count <= 1
      ? [0]
      : chartWidth < 480
        ? Array.from(new Set([0, count - 1]))
        : Array.from(
            new Set([0, Math.floor((count - 1) / 3), Math.floor(((count - 1) * 2) / 3), count - 1]),
          );

  const activeIndex = hover !== null && hover >= 0 && hover < count ? hover : null;
  const active = activeIndex !== null ? trend.items[activeIndex] : null;

  return (
    <section className="rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-base font-semibold tracking-tight text-zinc-900">成交趋势</h2>
          <p className="mt-0.5 text-[11px] text-zinc-500">
            合同人民币快照 · 审批通过及之后 · {trend.bucket === "day" ? "按天聚合" : "按月聚合"}
          </p>
          <p className="mt-2 text-[22px] font-semibold tabular-nums tracking-tight text-zinc-900">
            {formatMoney(trend.totalAmount)}
          </p>
          <p className="mt-0.5 text-[11px] tabular-nums text-zinc-500">
            {trend.totalOrders} 份合同 · {trend.bucket === "day" ? `${count} 天` : `${count} 个月`}
          </p>
          <Link
            href="/crm/contracts"
            className="mt-1 inline-block text-[11px] text-apple-blue hover:underline"
          >
            查看合同列表
          </Link>
        </div>

        <div className="flex min-w-0 flex-col items-end gap-2">
          <div className="flex flex-wrap justify-end gap-1">
            {PRESETS.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => choosePreset(item.key)}
                className={`rounded-full px-2.5 py-1 text-[11px] transition-colors ${
                  preset === item.key
                    ? "bg-apple-blue-soft font-semibold text-apple-blue"
                    : "text-zinc-500 hover:bg-apple-canvas hover:text-zinc-900"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-1.5 text-[11px] text-zinc-400">
            <input
              type="date"
              className={dateInputClass}
              value={dayKey(range.start)}
              min={earliestKey}
              max={todayKey}
              onChange={(event) => updateBound("start", event.target.value)}
              aria-label="趋势开始日期"
            />
            <span>至</span>
            <input
              type="date"
              className={dateInputClass}
              value={dayKey(range.end)}
              min={earliestKey}
              max={todayKey}
              onChange={(event) => updateBound("end", event.target.value)}
              aria-label="趋势结束日期"
            />
          </div>
        </div>
      </div>

      <div ref={containerRef} className="relative mt-4 h-[240px] w-full">
        <svg
          viewBox={`0 0 ${chartWidth} ${CHART_HEIGHT}`}
          className="h-full w-full"
          role="img"
          aria-label="成交金额趋势图"
        >
          <defs>
            <linearGradient id="workbenchTrendFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#0071e3" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#0071e3" stopOpacity="0" />
            </linearGradient>
          </defs>

          {[0, 0.5, 1].map((ratio) => {
            const y = PAD.top + innerHeight * ratio;
            return (
              <g key={ratio}>
                <line
                  x1={PAD.left}
                  x2={chartWidth - PAD.right}
                  y1={y}
                  y2={y}
                  stroke="rgba(0,0,0,0.05)"
                  strokeDasharray={ratio === 1 ? undefined : "3 4"}
                />
                <text
                  x={PAD.left - 8}
                  y={y + 3}
                  textAnchor="end"
                  className="tabular-nums"
                  fill="rgba(0,0,0,0.35)"
                  fontSize="10"
                >
                  {trend.maxAmount > 0 ? compactMoney(trend.maxAmount * (1 - ratio)) : "—"}
                </text>
              </g>
            );
          })}

          {areaPath ? <path d={areaPath} fill="url(#workbenchTrendFill)" /> : null}
          {linePath ? (
            <path
              d={linePath}
              fill="none"
              stroke="#0071e3"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : null}

          {activeIndex !== null ? (
            <line
              x1={xAt(activeIndex)}
              x2={xAt(activeIndex)}
              y1={PAD.top}
              y2={baseline}
              stroke="rgba(0,0,0,0.12)"
              strokeDasharray="3 3"
            />
          ) : null}

          {trend.items.map((item, index) => (
            <g key={item.key}>
              <circle
                cx={xAt(index)}
                cy={yAt(item.amount)}
                r={activeIndex === index ? 4 : 2.5}
                fill="#fff"
                stroke="#0071e3"
                strokeWidth="1.5"
              />
              <circle
                cx={xAt(index)}
                cy={yAt(item.amount)}
                r={10}
                fill="transparent"
                aria-label={`${item.key} · ¥${formatMoney(item.amount)} · ${item.orders} 份合同`}
                onMouseEnter={() => setHover(index)}
                onMouseLeave={() => setHover(null)}
                onTouchStart={() => setHover(index)}
              />
            </g>
          ))}

          {xLabelIndexes.map((index) => {
            const item = trend.items[index];
            if (!item) {
              return null;
            }
            return (
              <text
                key={`x-${item.key}`}
                x={xAt(index)}
                y={CHART_HEIGHT - 8}
                textAnchor={index === 0 ? "start" : index === count - 1 ? "end" : "middle"}
                className="tabular-nums"
                fill="rgba(0,0,0,0.35)"
                fontSize="10"
              >
                {item.label}
              </text>
            );
          })}
        </svg>

        {active ? (
          <div
            className="pointer-events-none absolute z-10 min-w-[128px] rounded-xl border border-black/[0.06] bg-white px-2.5 py-2 text-[11px] shadow-card"
            style={{
              left: `${(xAt(activeIndex ?? 0) / chartWidth) * 100}%`,
              top: `${(yAt(active.amount) / CHART_HEIGHT) * 100}%`,
              transform:
                yAt(active.amount) < 70
                  ? "translate(-50%, 14px)"
                  : "translate(-50%, calc(-100% - 12px))",
            }}
          >
            <p className="tabular-nums text-zinc-500">{active.key}</p>
            <p className="mt-0.5 font-semibold tabular-nums text-zinc-900">
              ¥ {formatMoney(active.amount)}
            </p>
            <p className="mt-0.5 tabular-nums text-zinc-500">{active.orders} 份合同</p>
          </div>
        ) : null}

        {trend.totalOrders === 0 ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <span className="rounded-full bg-white/80 px-3 py-1 text-[11px] text-zinc-400">
              所选时间范围暂无成交数据
            </span>
          </div>
        ) : null}
      </div>
    </section>
  );
}
