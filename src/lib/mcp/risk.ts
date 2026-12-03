/**
 * MCP 工具风险分级（纯函数）。
 *
 * 目录展示与 worker 出站审批共用同一套判定，避免两处语义漂移：
 * destructiveHint -> destructive；readOnlyHint -> read；其余按 write 保守处理。
 */
import type { ToolRisk } from "@/lib/contracts/tools";

export function riskFromAnnotations(
  annotations: Record<string, unknown> | null | undefined,
): ToolRisk {
  if (annotations?.destructiveHint === true) {
    return "destructive";
  }
  if (annotations?.readOnlyHint === true) {
    return "read";
  }
  return "write";
}
