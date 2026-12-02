"use server";

import { revalidatePath } from "next/cache";

import { requireSession } from "@/lib/auth/session";
import { resolveUserContext } from "@/lib/db/user-context";
import { errorMessage, log } from "@/lib/logger";
import { PermissionDeniedError, toPermissionMessage } from "@/lib/permissions/guard";
import { notifyPipelineFailure } from "@/lib/notifications/events";
import {
  isPipelineEventType,
  setPipelineEventSubscription,
  type PipelineEventType,
} from "@/lib/pipeline-events";
import { disableWebhook, rotateWebhookToken } from "@/lib/pipelines-webhook";
import { decidePipelineGate } from "@/lib/pipeline-gates";
import {
  createAutomationTask,
  deleteAutomationTask,
  setAutomationTaskEnabled,
  updateAutomationTask,
  type AutomationTaskInput,
} from "@/lib/automation";
import {
  PipelineInputError,
  archivePipeline,
  createPipeline,
  getPipelineRunDetail,
  publishPipeline,
  runPipeline,
  setPipelineArchiveFolder,
  setPipelineEnabled,
  type CreatePipelineInput,
  type PipelineRunDetailView,
} from "@/lib/pipelines";

export interface PipelineActionResult {
  ok: boolean;
  message: string;
}

async function contextOf() {
  const session = await requireSession();
  return resolveUserContext(session.userId);
}

function failure(action: string, error: unknown): PipelineActionResult {
  if (error instanceof PipelineInputError) {
    return { ok: false, message: error.message };
  }
  if (error instanceof PermissionDeniedError) {
    return { ok: false, message: toPermissionMessage(error) };
  }
  log("error", "pipeline_action_failed", { action, error: errorMessage(error) });
  return { ok: false, message: "操作失败，请稍后重试" };
}

export async function createPipelineAction(
  input: CreatePipelineInput,
): Promise<PipelineActionResult> {
  try {
    await createPipeline(await contextOf(), input);
    revalidatePath("/pipelines");
    return { ok: true, message: "产线已创建为草稿；试跑确认后发布，发布后定时 / Webhook / 事件才会触发" };
  } catch (error) {
    return failure("create_pipeline", error);
  }
}

export async function runPipelineAction(
  pipelineId: string,
  options: { params?: Record<string, unknown>; preview?: boolean } = {},
): Promise<PipelineActionResult> {
  try {
    const result = await runPipeline(await contextOf(), pipelineId, {
      params: options.params,
      preview: options.preview,
    });
    revalidatePath("/pipelines");
    revalidatePath("/ai-employees");
    if (result.failedStep) {
      await notifyPipelineFailure({
        pipelineName: result.pipelineName,
        step: result.failedStep,
        error: "首步派发失败（AI 员工未上线或授权已撤销）",
        runId: result.runId,
      });
      return {
        ok: false,
        message: `第一步「${result.failedStep}」派发失败，请检查 AI 员工是否在岗`,
      };
    }
    if (result.blockedStepIndex !== null) {
      revalidatePath("/me/approvals");
      return {
        ok: true,
        message: "首步是人工卡点，已在审批中心等待放行；通过后由 runner 派发",
      };
    }
    return {
      ok: true,
      message: result.preview
        ? "草稿试跑已派出第一步，试跑记录不计入正式历史"
        : "已派出第一步；后续步骤会在上一步完成后由 runner 自动推进",
    };
  } catch (error) {
    return failure("run_pipeline", error);
  }
}

export async function decidePipelineGateAction(
  gateId: string,
  approve: boolean,
  note = "",
): Promise<PipelineActionResult> {
  try {
    await decidePipelineGate(await contextOf(), gateId, approve ? "approve" : "reject", note);
    revalidatePath("/pipelines");
    revalidatePath("/me/approvals");
    return {
      ok: true,
      message: approve ? "已放行，runner 将派发该步骤" : "已驳回，该产线运行已停止",
    };
  } catch (error) {
    return failure("decide_pipeline_gate", error);
  }
}

export interface PipelineRunDetailResult extends PipelineActionResult {
  detail?: PipelineRunDetailView | null;
}

/** 运行详情：参数快照、逐步状态、卡点、重试与产物 */
export async function getPipelineRunDetailAction(
  runId: string,
): Promise<PipelineRunDetailResult> {
  try {
    const detail = await getPipelineRunDetail(await contextOf(), runId);
    if (!detail) {
      return { ok: false, message: "运行记录不存在或无权查看" };
    }
    return { ok: true, message: "", detail };
  } catch (error) {
    return failure("get_pipeline_run_detail", error);
  }
}

export async function createAutomationTaskAction(
  input: AutomationTaskInput,
): Promise<PipelineActionResult> {
  try {
    await createAutomationTask(await contextOf(), input);
    revalidatePath("/pipelines");
    return { ok: true, message: "定时任务已创建；到点后由 runner 派发" };
  } catch (error) {
    return failure("create_automation_task", error);
  }
}

export async function updateAutomationTaskAction(
  taskId: string,
  input: AutomationTaskInput,
): Promise<PipelineActionResult> {
  try {
    await updateAutomationTask(await contextOf(), taskId, input);
    revalidatePath("/pipelines");
    return { ok: true, message: "定时任务已更新" };
  } catch (error) {
    return failure("update_automation_task", error);
  }
}

export async function toggleAutomationTaskAction(
  taskId: string,
  enabled: boolean,
): Promise<PipelineActionResult> {
  try {
    await setAutomationTaskEnabled(await contextOf(), taskId, enabled);
    revalidatePath("/pipelines");
    return { ok: true, message: enabled ? "定时任务已启用" : "定时任务已停用" };
  } catch (error) {
    return failure("toggle_automation_task", error);
  }
}

export async function deleteAutomationTaskAction(
  taskId: string,
): Promise<PipelineActionResult> {
  try {
    await deleteAutomationTask(await contextOf(), taskId);
    revalidatePath("/pipelines");
    return { ok: true, message: "定时任务已删除，历史工作项保留" };
  } catch (error) {
    return failure("delete_automation_task", error);
  }
}

export async function publishPipelineAction(pipelineId: string): Promise<PipelineActionResult> {
  try {
    const view = await publishPipeline(await contextOf(), pipelineId);
    revalidatePath("/pipelines");
    return { ok: true, message: `产线已发布（定义 v${view.definitionVersion}）` };
  } catch (error) {
    return failure("publish_pipeline", error);
  }
}

export async function archivePipelineAction(pipelineId: string): Promise<PipelineActionResult> {
  try {
    await archivePipeline(await contextOf(), pipelineId);
    revalidatePath("/pipelines");
    return { ok: true, message: "产线已归档，历史运行保留" };
  } catch (error) {
    return failure("archive_pipeline", error);
  }
}

export async function togglePipelineAction(
  pipelineId: string,
  enabled: boolean,
): Promise<PipelineActionResult> {
  try {
    await setPipelineEnabled(await contextOf(), pipelineId, enabled);
    revalidatePath("/pipelines");
    return { ok: true, message: enabled ? "产线已启用" : "产线已停用" };
  } catch (error) {
    return failure("toggle_pipeline", error);
  }
}

/** 声明 / 取消产线收口时的强制归档目录 */
export async function setArchiveFolderAction(
  pipelineId: string,
  folder: string,
): Promise<PipelineActionResult> {
  try {
    await setPipelineArchiveFolder(await contextOf(), pipelineId, folder || null);
    revalidatePath("/pipelines");
    revalidatePath("/knowledge");
    return { ok: true, message: folder ? "已设置收口归档目录" : "已关闭强制归档" };
  } catch (error) {
    return failure("set_archive_folder", error);
  }
}

export interface WebhookActionResult extends PipelineActionResult {
  /** 仅在生成/重置成功时返回一次 */
  token?: string;
  webhookPath?: string;
}

export async function rotateWebhookAction(pipelineId: string): Promise<WebhookActionResult> {
  try {
    const result = await rotateWebhookToken(await contextOf(), pipelineId);
    revalidatePath("/pipelines");
    return {
      ok: true,
      message: `Webhook 已启用（令牌末 4 位 ${result.hint}），请立即保存：关闭后不再显示明文`,
      token: result.token,
      webhookPath: `/api/webhooks/pipelines/${pipelineId}`,
    };
  } catch (error) {
    return failure("rotate_webhook", error);
  }
}

export async function disableWebhookAction(pipelineId: string): Promise<PipelineActionResult> {
  try {
    await disableWebhook(await contextOf(), pipelineId);
    revalidatePath("/pipelines");
    return { ok: true, message: "Webhook 已停用，旧令牌立即失效" };
  } catch (error) {
    return failure("disable_webhook", error);
  }
}

export async function setEventSubscriptionAction(
  pipelineId: string,
  eventType: string,
  enabled: boolean,
): Promise<PipelineActionResult> {
  try {
    if (!isPipelineEventType(eventType)) {
      return { ok: false, message: "不支持的事件类型" };
    }
    await setPipelineEventSubscription(
      await contextOf(),
      pipelineId,
      eventType as PipelineEventType,
      enabled,
    );
    revalidatePath("/pipelines");
    return { ok: true, message: enabled ? "已订阅事件" : "已取消订阅" };
  } catch (error) {
    return failure("set_event_subscription", error);
  }
}
