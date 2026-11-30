/**
 * 审批驳回原因规则：客户领用、合并申请、报价、合同四类审批统一「驳回必填」。
 *
 * 空值与纯空格都视为未填写。客户端据此禁用确认按钮并给出内联提示，
 * 服务端在写入前再校验一次，避免绕过界面直接调用。
 * 离职交接（第五类）维持选填，不在此规则内。
 */
export const REJECT_REASON_REQUIRED_MESSAGE = "驳回原因必填：填写后才能确认驳回。";

/** 四类审批共用的驳回原因长度上限（与审批中心输入框 maxLength 一致） */
export const REJECT_REASON_MAX_LENGTH = 200;

export function isRejectReasonFilled(reason: string): boolean {
  return reason.trim().length > 0;
}

/** 统一去空格并截断到上限，服务端写库与审计都用这个结果 */
export function clampRejectReason(reason: string): string {
  return reason.trim().slice(0, REJECT_REASON_MAX_LENGTH);
}
