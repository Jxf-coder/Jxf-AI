import { AUDIT_ACTION_LABELS } from "./actions";
import { AUDIT_TARGET_LABELS } from "./targets";

/**
 * 审计展示层翻译：把存储用的英文标识转成中文。
 * 未命中时给通用文案，界面不再直接暴露英文标识；原始值由调用方放进 title 供排查。
 */
export function auditActionLabel(action: string | null | undefined): string {
  if (!action) {
    return "其他操作";
  }
  return AUDIT_ACTION_LABELS[action] ?? "其他操作";
}

export function auditTargetLabel(type: string | null | undefined): string {
  if (!type) {
    return "—";
  }
  return AUDIT_TARGET_LABELS[type] ?? "其他对象";
}

/** 能力值：resource_shares / data_scope_grants 的 capability */
export function auditCapabilityLabel(value: string | null | undefined): string {
  switch (value) {
    case "read":
      return "可读";
    case "write":
      return "可写";
    case "send":
      return "可发信";
    case "assign":
      return "可分配";
    case "manage":
      return "可管理";
    default:
      return "—";
  }
}

/** 授权域：crm / trade / mail / reminder */
export function auditDomainLabel(value: string | null | undefined): string {
  switch (value) {
    case "crm":
      return "客户";
    case "trade":
      return "交易";
    case "mail":
      return "邮件";
    case "reminder":
      return "提醒";
    default:
      return "—";
  }
}

/** 数据范围例外的范围类型 */
export function auditScopeTypeLabel(value: string | null | undefined): string {
  switch (value) {
    case "USERS":
      return "指定成员";
    case "DEPARTMENTS":
      return "指定部门";
    case "ALL":
      return "全部";
    default:
      return "—";
  }
}
