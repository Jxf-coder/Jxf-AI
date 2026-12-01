"use server";

import { revalidatePath } from "next/cache";

import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import {
  PolicyInputError,
  saveChannelPolicies,
  saveExperiencePolicy,
  type ChannelPolicyInput,
  type ExperiencePolicy,
} from "@/lib/knowledge/experience/policy";
import { errorMessage, log } from "@/lib/logger";
import { OpsTaskError, createOpsTask } from "@/lib/ops/tasks";
import type { OpsTaskKind, OpsTaskView } from "@/lib/ops/types";
import { PermissionDeniedError, toPermissionMessage } from "@/lib/permissions/guard";
import { requireContextPermission } from "@/lib/permissions/server";
import { invalidateNotificationConfigCache, resolveChannelTargets, resolveMailConfig } from "@/lib/notifications/config";
import { buildChannelTest } from "@/lib/notifications/content";
import { dispatchNotification } from "@/lib/notifications/events";
import { sendNotification } from "@/lib/notifications/mailer";
import { testAiConnection, type AiTestResult } from "@/lib/settings/ai";
import { refreshRuntimeSettings } from "@/lib/settings/runtime-server";
import {
  saveAiSettings,
  saveApprovalNoticeSettings,
  saveAuditRetention,
  saveBranding,
  saveChannelSettings,
  saveNotificationSettings,
  SettingsInputError,
  type BrandingSettings,
  type ChannelSettingsInput,
  type ImChannelKey,
  type NotificationSettingsInput,
} from "@/lib/settings/store";

export interface SettingsActionResult {
  ok: boolean;
  message: string;
  keyConfigured?: boolean;
  keyHint?: string | null;
}

export interface SaveAiSettingsInput {
  enabled: "inherit" | "on" | "off";
  baseUrl: string;
  modelPro: string;
  modelFlash: string;
  /** 空字符串 = 保留已保存 Key；与 CLEAR_API_KEY 一致时清除 */
  apiKey: string;
}

async function contextOf() {
  const session = await requireSession();
  return resolveUserContext(session.userId);
}

function failure(action: string, error: unknown): SettingsActionResult {
  if (error instanceof SettingsInputError) {
    return { ok: false, message: error.message };
  }
  if (error instanceof PermissionDeniedError) {
    return { ok: false, message: toPermissionMessage(error) };
  }
  log("error", "settings_action_failed", { action, error: errorMessage(error) });
  return { ok: false, message: "保存失败，请稍后重试" };
}

export async function saveBrandingAction(input: BrandingSettings): Promise<SettingsActionResult> {
  try {
    await saveBranding(await contextOf(), input);
    revalidatePath("/", "layout");
    return { ok: true, message: "品牌已保存：全站主题与站点名称即时生效" };
  } catch (error) {
    return failure("save_branding", error);
  }
}

export async function saveAiSettingsAction(input: SaveAiSettingsInput): Promise<SettingsActionResult> {
  try {
    const saved = await saveAiSettings(await contextOf(), {
      enabled: input.enabled === "inherit" ? null : input.enabled === "on",
      baseUrl: input.baseUrl,
      modelPro: input.modelPro,
      modelFlash: input.modelFlash,
      apiKey: input.apiKey,
    });
    await refreshRuntimeSettings();
    revalidatePath("/settings");

    const keyState = saved.keyConfigured
      ? `已保存 Key ${saved.keyHint ?? ""}`.trim()
      : "未配置 Key";
    return {
      ok: true,
      message: `模型配置已保存并热生效（${keyState}）；Worker 需重启后加载新配置`,
      keyConfigured: saved.keyConfigured,
      keyHint: saved.keyHint,
    };
  } catch (error) {
    return failure("save_ai", error);
  }
}

export async function saveAuditRetentionAction(days: number | null): Promise<SettingsActionResult> {
  try {
    await saveAuditRetention(await contextOf(), days);
    revalidatePath("/settings");
    return {
      ok: true,
      message: days === null ? "已恢复默认留存（365 天）" : `审计留存已设为 ${days} 天`,
    };
  } catch (error) {
    return failure("save_audit_retention", error);
  }
}

export async function saveNotificationAction(
  input: NotificationSettingsInput,
): Promise<SettingsActionResult> {
  try {
    const saved = await saveNotificationSettings(await contextOf(), input);
    invalidateNotificationConfigCache();
    revalidatePath("/settings");
    return {
      ok: true,
      message: saved.passConfigured
        ? `邮件通知已保存（口令 ${saved.passHint ?? "已配置"}）`
        : "邮件通知已保存",
      keyConfigured: saved.passConfigured,
      keyHint: saved.passHint,
    };
  } catch (error) {
    return failure("save_notification", error);
  }
}

export async function testNotificationAction(): Promise<SettingsActionResult> {
  try {
    const context = await contextOf();
    if (context.accessLevel !== "L1") {
      return { ok: false, message: "只有 L1 可以测试通知" };
    }
    await withUserContext(context, (client) =>
      requireContextPermission(client, context, "platform:settings"),
    );
    const resolved = await resolveMailConfig();
    if (!resolved.config) {
      return { ok: false, message: `邮件通知未就绪：${resolved.reason ?? "未配置"}` };
    }
    const result = await sendNotification(
      {
        subject: "[Jxf-AI] 邮件通知测试",
        text: [
          "这是一封测试邮件，说明 SMTP 配置可用。",
          "",
          `收件人数量：${resolved.config.to.length}`,
          `SMTP：${resolved.config.host}:${resolved.config.port}`,
          "",
          "此邮件由系统自动发送，请勿直接回复。",
        ].join("\n"),
      },
      { config: resolved.config },
    );
    if (result.sent) {
      return { ok: true, message: `测试邮件已发送至 ${resolved.config.to.join(", ")}` };
    }
    return { ok: false, message: `发送失败：${result.error ?? "未知错误"}` };
  } catch (error) {
    return failure("test_notification", error);
  }
}

export async function saveChannelAction(input: ChannelSettingsInput): Promise<SettingsActionResult> {
  try {
    const saved = await saveChannelSettings(await contextOf(), input);
    invalidateNotificationConfigCache();
    revalidatePath("/settings");
    const label = input.channel === "feishu" ? "飞书" : "企业微信";
    return {
      ok: true,
      message: saved.webhookConfigured
        ? `${label}通知已保存（${saved.webhookHint ?? "已配置"}）`
        : `${label}通知已保存（未配置 Webhook）`,
      keyConfigured: saved.webhookConfigured,
      keyHint: saved.webhookHint,
    };
  } catch (error) {
    return failure("save_notification_channel", error);
  }
}

export async function testChannelAction(channel: ImChannelKey): Promise<SettingsActionResult> {
  try {
    const context = await contextOf();
    if (context.accessLevel !== "L1") {
      return { ok: false, message: "只有 L1 可以测试通知" };
    }
    await withUserContext(context, (client) =>
      requireContextPermission(client, context, "platform:settings"),
    );
    const targets = await resolveChannelTargets();
    const target = channel === "feishu" ? targets.feishu : targets.wecom;
    const label = channel === "feishu" ? "飞书" : "企业微信";
    if (!target) {
      return { ok: false, message: `${label}通知未就绪：未启用，或 Webhook 未配置/无法解密` };
    }
    const results = await dispatchNotification(buildChannelTest(label), {
      targets: {
        email: null,
        emailReason: null,
        feishu: channel === "feishu" ? target : null,
        wecom: channel === "wecom" ? target : null,
      },
      audit: false,
    });
    const result = results[0];
    if (result?.ok) {
      return { ok: true, message: `${label}测试消息已发送，请查看群消息` };
    }
    return { ok: false, message: `${label}发送失败：${result?.error ?? "未知错误"}` };
  } catch (error) {
    return failure("test_notification_channel", error);
  }
}

export async function saveApprovalNoticeAction(input: {
  email: boolean;
  feishu: boolean;
  wecom: boolean;
  inapp: boolean;
}): Promise<SettingsActionResult> {
  try {
    await saveApprovalNoticeSettings(await contextOf(), {
      email: input.email === true,
      feishu: input.feishu === true,
      wecom: input.wecom === true,
      inapp: input.inapp === true,
    });
    invalidateNotificationConfigCache();
    revalidatePath("/settings");
    return { ok: true, message: "审批结果通知偏好已保存" };
  } catch (error) {
    return failure("save_approval_notice", error);
  }
}

export async function saveExperiencePolicyAction(
  input: ExperiencePolicy,
): Promise<SettingsActionResult> {
  try {
    const context = await contextOf();
    if (context.accessLevel !== "L1") {
      return { ok: false, message: "只有 L1 可以修改经验沉淀策略" };
    }
    const saved = await saveExperiencePolicy(context, input);
    revalidatePath("/settings");
    return {
      ok: true,
      message: `经验沉淀策略已保存：最短 ${saved.minSourceChars} 字 · 每小时 ${saved.hourlyJobLimit} 条 · 每日 ${saved.dailyCardLimit} 张 · 每 job ${saved.maxCandidates} 个候选`,
    };
  } catch (error) {
    if (error instanceof PolicyInputError) {
      return { ok: false, message: error.message };
    }
    return failure("save_experience_policy", error);
  }
}

export async function saveExperienceChannelsAction(
  inputs: ChannelPolicyInput[],
): Promise<SettingsActionResult> {
  try {
    const context = await contextOf();
    if (context.accessLevel !== "L1") {
      return { ok: false, message: "只有 L1 可以修改经验采集开关" };
    }
    const saved = await saveChannelPolicies(context, inputs);
    revalidatePath("/settings");
    return { ok: true, message: `已保存 ${saved} 个部门/通道开关` };
  } catch (error) {
    if (error instanceof PolicyInputError) {
      return { ok: false, message: error.message };
    }
    return failure("save_experience_channels", error);
  }
}

export async function testAiConnectionAction(): Promise<AiTestResult> {
  try {
    return await testAiConnection(await contextOf());
  } catch (error) {
    if (error instanceof PermissionDeniedError) {
      return { ok: false, message: toPermissionMessage(error) };
    }
    log("error", "settings_ai_test_failed", { error: errorMessage(error) });
    return { ok: false, message: "测试失败，请稍后重试" };
  }
}

export interface OpsTaskActionResult {
  ok: boolean;
  message: string;
  task?: OpsTaskView;
}

const OPS_TASK_MESSAGES: Record<OpsTaskKind, string> = {
  backup: "备份任务已排队：宿主机 runner 执行后状态会自动刷新",
  restore_verify: "恢复演练任务已排队：将使用最近一次备份，不会覆盖生产库",
};

export async function createOpsTaskAction(
  kind: OpsTaskKind,
  cold = false,
): Promise<OpsTaskActionResult> {
  try {
    const task = await createOpsTask(await contextOf(), { kind, cold });
    revalidatePath("/settings");
    return { ok: true, message: OPS_TASK_MESSAGES[task.kind], task };
  } catch (error) {
    if (error instanceof OpsTaskError) {
      return { ok: false, message: error.message };
    }
    if (error instanceof PermissionDeniedError) {
      return { ok: false, message: toPermissionMessage(error) };
    }
    log("error", "settings_ops_task_failed", { kind, error: errorMessage(error) });
    return { ok: false, message: "任务创建失败，请稍后重试" };
  }
}

