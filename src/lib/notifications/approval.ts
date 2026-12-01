/**
 * 审批结果通知：审批通过 / 驳回后推送给提交人。
 *
 * - 邮件：发给提交人本人（复用设置面的 SMTP 账户，只替换收件人为提交人）；
 * - 飞书 / 企微：发到已启用的群机器人（按审批结果通知开关控制）；
 * - 三个渠道都由「工作台设置 → 通知」里的审批结果通知开关控制；
 * - 任何失败只写日志，不影响审批主链路。
 */

import type { PoolClient } from "pg";

import { errorMessage, log } from "@/lib/logger";
import { readRuntimeSettings } from "@/lib/settings/store";

import { resolveChannelTargets } from "./config";
import {
  buildApprovalDecision,
  SUBSCRIPTION_EVENTS,
  type ApprovalDecisionLike,
} from "./content";
import { dispatchNotification } from "./events";

export interface ApprovalDecisionNoticeInput extends ApprovalDecisionLike {
  /** 提交人登录邮箱；为 null 时跳过邮件渠道 */
  submitterEmail: string | null;
}

export async function notifyApprovalDecision(input: ApprovalDecisionNoticeInput): Promise<void> {
  try {
    const runtime = await readRuntimeSettings();
    const wantEmail = runtime.notifyApprovalEmail && Boolean(input.submitterEmail);
    const wantFeishu = runtime.notifyApprovalFeishu;
    const wantWecom = runtime.notifyApprovalWecom;
    if (!wantEmail && !wantFeishu && !wantWecom) {
      return;
    }

    const targets = await resolveChannelTargets();
    const emailConfig =
      wantEmail && input.submitterEmail && targets.email
        ? { ...targets.email, to: [input.submitterEmail] }
        : null;
    const feishu =
      wantFeishu && targets.feishu
        ? { ...targets.feishu, events: [...SUBSCRIPTION_EVENTS] }
        : null;
    const wecom =
      wantWecom && targets.wecom
        ? { ...targets.wecom, events: [...SUBSCRIPTION_EVENTS] }
        : null;
    if (!emailConfig && !feishu && !wecom) {
      return;
    }

    await dispatchNotification(buildApprovalDecision(input), {
      targets: { email: emailConfig, emailReason: null, feishu, wecom },
    });
  } catch (error) {
    log("warn", "approval_notice_failed", {
      doc_type: input.docType,
      code: input.code,
      error: errorMessage(error),
    });
  }
}

/** 读取提交人的通知邮箱；调用方需在有用户上下文的事务内执行 */
export async function loadNotifyEmail(
  client: PoolClient,
  userId: string | null,
): Promise<string | null> {
  if (!userId) {
    return null;
  }
  const { rows } = await client.query<{ email: string | null }>(
    "select email from users where id = $1",
    [userId],
  );
  const email = rows[0]?.email?.trim() ?? "";
  return email.includes("@") ? email : null;
}
