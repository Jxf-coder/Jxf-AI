"use client";

import { EmptyState } from "@/components/knowledge/EmptyState";
import { StatTile } from "@/components/knowledge/StatTile";
import { TABLE_PRESET_CLASS } from "@/components/ui/table";
import {
  badge,
  card,
  cardHead,
  cardTitle,
  meta,
} from "@/components/knowledge/tokens";
import type { McpToolCatalogEntry, McpToolRisk } from "@/lib/mcp/catalog";

const RISK_LABEL: Record<McpToolRisk, string> = {
  read: "只读",
  write: "写类",
  destructive: "破坏性",
};

const RISK_TONE: Record<McpToolRisk, "ok" | "warn" | "error"> = {
  read: "ok",
  write: "warn",
  destructive: "error",
};

const HEALTH_LABEL: Record<McpToolCatalogEntry["health"], string> = {
  healthy: "健康",
  degraded: "降级",
  down: "熔断",
  unknown: "未体检",
};

const TIME_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function formatTime(value: string | null): string {
  return value ? TIME_FORMAT.format(new Date(value)) : "—";
}

function availability(entry: McpToolCatalogEntry): { label: string; tone: "ok" | "warn" | "error" | "muted" } {
  if (!entry.serverEnabled) {
    return { label: "连接器停用", tone: "muted" };
  }
  if (!entry.allowed) {
    return { label: "未放行", tone: "warn" };
  }
  if (entry.health === "down") {
    return { label: "已熔断", tone: "error" };
  }
  if (entry.health === "degraded") {
    return { label: "降级中", tone: "warn" };
  }
  if (entry.health === "unknown") {
    return { label: "未体检", tone: "muted" };
  }
  return { label: "可调用", tone: "ok" };
}

interface ToolCatalogSectionProps {
  entries: McpToolCatalogEntry[];
  query: string;
}

export function ToolCatalogSection({ entries, query }: ToolCatalogSectionProps) {
  const needle = query.trim().toLowerCase();
  const visible = entries.filter((entry) => {
    if (!needle) {
      return true;
    }
    return [entry.serverName, entry.toolName, entry.title, entry.description, entry.risk]
      .some((value) => value.toLowerCase().includes(needle));
  });

  const callableCount = visible.filter((entry) => availability(entry).tone === "ok").length;
  const totalCalls = visible.reduce((sum, entry) => sum + entry.callCount, 0);
  const totalFailures = visible.reduce((sum, entry) => sum + entry.failureCount, 0);
  const failureRate = totalCalls > 0 ? totalFailures / totalCalls : 0;
  const failureTone = failureRate === 0 ? "ok" : failureRate < 0.2 ? "warn" : "bad";

  return (
    <div className={card}>
      <div className={cardHead}>
        <div>
          <h2 className={cardTitle}>工具目录</h2>
          <p className={`${meta} mt-1`}>
            只读视图。风险来自 MCP 协议 annotations；未声明时按写类保守处理。这里不改变调用权限，也不触发外部连接。
          </p>
        </div>
        <span className={badge("blue")}>{entries.length} 个工具</span>
      </div>

      {entries.length > 0 ? (
        <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <StatTile
            label={needle ? "匹配工具" : "工具总数"}
            value={visible.length}
            hint={needle ? `筛选自 ${entries.length} 个` : "来自工具缓存"}
          />
          <StatTile
            label="当前可调用"
            value={callableCount}
            hint="启用 + 放行 + 未熔断"
            tone={callableCount === 0 ? "warn" : undefined}
          />
          <StatTile label="近 30 天调用" value={totalCalls} hint={`失败 ${totalFailures} 次`} />
          <StatTile
            label="失败率"
            value={`${(failureRate * 100).toFixed(0)}%`}
            hint="按调用次数加权"
            tone={failureTone}
          />
        </div>
      ) : null}

      {entries.length === 0 ? (
        <EmptyState>
          还没有探测到工具。先在「接入」里创建连接器并点「探测工具」。
        </EmptyState>
      ) : (
        <div className="overflow-x-auto">
          <table className={TABLE_PRESET_CLASS}>
            <thead>
              <tr>
                <th>工具</th>
                <th>连接器</th>
                <th>风险</th>
                <th>状态</th>
                <th>近 30 天调用</th>
                <th>最近调用</th>
                <th>最近错误</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((entry) => {
                const state = availability(entry);
                return (
                  <tr key={entry.id}>
                    <td className="min-w-[220px]">
                      <span className="block font-medium text-zinc-900">{entry.title}</span>
                      <span className={`${meta} block break-all font-mono`}>{entry.toolName}</span>
                      {entry.description ? (
                        <span className={`${meta} mt-0.5 block max-w-[420px] truncate`}>
                          {entry.description}
                        </span>
                      ) : null}
                    </td>
                    <td>
                      <span className="block text-[12px] text-zinc-700">{entry.serverName}</span>
                      <span className={meta}>
                        {HEALTH_LABEL[entry.health]}
                        {entry.openWorld ? " · 外部世界" : ""}
                        {entry.idempotent ? " · 幂等" : ""}
                      </span>
                    </td>
                    <td>
                      <span className={badge(RISK_TONE[entry.risk])}>{RISK_LABEL[entry.risk]}</span>
                    </td>
                    <td>
                      <span className={badge(state.tone)}>{state.label}</span>
                    </td>
                    <td>
                      <span className="block text-[12px] text-zinc-700 tabular-nums">
                        {entry.callCount} 次
                      </span>
                      <span className={meta}>
                        失败 {(entry.failureRate * 100).toFixed(0)}%
                        {entry.avgDurationMs !== null
                          ? ` · 均 ${Math.round(entry.avgDurationMs)}ms`
                          : ""}
                        {entry.p95DurationMs !== null
                          ? ` · P95 ${Math.round(entry.p95DurationMs)}ms`
                          : ""}
                      </span>
                    </td>
                    <td className="whitespace-nowrap tabular-nums">{formatTime(entry.lastCalledAt)}</td>
                    <td className="max-w-[220px]">
                      <span className={`${meta} block break-words`}>
                        {entry.lastError ?? "—"}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {entries.length > 0 && visible.length === 0 ? (
        <p className={`${meta} mt-3`}>没有匹配的工具，换个关键词试试。</p>
      ) : null}
    </div>
  );
}
